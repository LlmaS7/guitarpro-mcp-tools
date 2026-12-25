import fs from 'node:fs'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {preview} from './preview.mjs'
import {analyzeWav} from './wav.mjs'
import {findExecutable,desktopProbe} from './desktop.mjs'

export const hash=b=>createHash('sha256').update(b).digest('hex')
const wavLimit=128*1024**2
export const renderName=/^[0-9a-f-]{36}\.(preview|gp8)\.wav$/i
export function wavInput({file,folder='output'},io){
  if(folder==='output'&&!renderName.test(file)) throw Error('Expected render basename')
  return io.read(folder==='inbox'?io.inbox:io.output,file,wavLimit)
}

function shell(){
  if(process.env.GP8_PWSH) return process.env.GP8_PWSH
  const installed=path.join(process.env.ProgramFiles||'C:\\Program Files','PowerShell','7','pwsh.exe')
  if(fs.existsSync(installed)) return installed
  const pwsh=(process.env.PATH||'').split(path.delimiter).find(dir=>path.isAbsolute(dir)&&fs.existsSync(path.join(dir,'pwsh.exe')))
  return pwsh?path.join(pwsh,'pwsh.exe'):'powershell.exe'
}
function stamp(file){
  if(!file) return null
  const st=fs.statSync(file)
  return [file,st.size,st.mtimeMs]
}
export function renderer(mode,io){
  const desktop=mode==='gp8'
  const exe=desktop?findExecutable():null
  const backend=desktop?[stamp(exe),process.env.GP8_CACHE_EPOCH||'']:
    ['alphaTab 1.8.4',stamp(new URL('./node_modules/@coderline/alphatab/dist/soundfont/sonivox.sf2',import.meta.url))]
  const key=(kind,sha,track)=>hash(JSON.stringify(['render-v1',mode,backend,kind,sha,track??null]))
  const pointer=k=>'.gp-render-'+k+'.json'
  function lookup(k){
    try{
      const record=JSON.parse(io.read(io.output,pointer(k),8192))
      if(record.key!==k || record.mode!==mode || !renderName.test(record.file) || !record.file.endsWith('.'+mode+'.wav')) return
      const bytes=wavInput({file:record.file},io)
      if(hash(bytes)!==record.sha256) return
      return {bytes,info:{...record,file:path.join(io.output,record.file),cacheHit:true}}
    }catch{ /* Deleted, incomplete and changed WAVs are cache misses. */ }
  }
  // This bounded index is a hint. A hit also has to pass the render's WAV hash.
  const index=group=>'.gp-ranges-'+group+'.json'
  function ranges(group){
    try{
      const list=JSON.parse(io.read(io.output,index(group),32768))
      return list.filter(x=>/^[0-9a-f]{64}$/.test(x.key)&&[x.from,x.to,x.start,x.end].every(Number.isSafeInteger))
    }catch{return []}
  }
  function remember(group,entry){
    const temp=path.join(io.output,randomUUID()+'.tmp')
    const list=[entry,...ranges(group).filter(x=>x.key!==entry.key)].slice(0,64)
    try{
      fs.writeFileSync(temp,JSON.stringify(list),{flag:'wx'})
      fs.renameSync(temp,path.join(io.output,index(group)))
    }catch{fs.rmSync(temp,{force:true})}
  }
  function publish(k,bytes,meta){
    const file=randomUUID()+'.'+mode+'.wav'
    const info={...meta,key:k,file,mode,sha256:hash(bytes)}
    const dest=path.join(io.output,file)
    const temp=dest+'.tmp'
    const fd=fs.openSync(dest,'wx')
    try{
      try{fs.writeFileSync(fd,bytes)}finally{fs.closeSync(fd)}
      if(fs.statSync(dest).size!==bytes.length) throw Error('Incomplete render')
      fs.writeFileSync(temp,JSON.stringify(info),{flag:'wx'})
      fs.renameSync(temp,path.join(io.output,pointer(k)))
    }catch(e){
      fs.rmSync(temp,{force:true})
      fs.rmSync(dest,{force:true})
      throw e
    }
    return {...info,file:dest,cacheHit:false}
  }
  function native(bytes){
    if(!exe) throw Error('Windows Guitar Pro 8 is required')
    const stem=path.join(io.output,randomUUID()),copy=stem+'.gp',file=stem+'.gp8.wav'
    fs.writeFileSync(copy,bytes,{flag:'wx'})
    try{
      const r=spawnSync(shell(),['-NoProfile','-NonInteractive','-File',path.join(import.meta.dirname,'gp8.ps1'),exe,copy,file],
        {timeout:105000,windowsHide:true,encoding:'utf8',env:{...process.env,NO_COLOR:'1'}})
      if(r.error?.code==='ENOENT') throw Error('Install PowerShell 7 or set GP8_PWSH to pwsh.exe')
      if(r.error) throw r.error
      if(r.status!==0) throw Error('GP8 desktop export failed: '+r.stderr.slice(0,780))
      if(!io.read(io.output,path.basename(copy)).equals(bytes))
        throw Error('Temporary score changed during GP8 export. Discarding the WAV.')
      const data=io.read(io.output,path.basename(file),wavLimit)
      if(data.readUInt32LE(4)+8!==data.length) throw Error('Incomplete desktop WAV')
      return data
    }finally{
      fs.rmSync(copy,{force:true})
      fs.rmSync(file,{force:true})
    }
  }
  const source=desktop?'Guitar Pro 8 desktop':'alphaTab / Sonivox SF2'
  return {key,lookup,publish,ranges,remember,native,exe,source,nativeRse:desktop?null:false}
}

export function renderScore(src,a,io){
  const {mode,track,dryRun,cache='reuse'}=a
  const scoreSha256=hash(src.bytes)
  const r=renderer(mode,io)
  if(mode==='gp8' && (track||!src.path.toLowerCase().endsWith('.gp')))
    throw Error('Desktop export requires a whole .gp score. Use gp_audition for a part.')
  const k=r.key('full',scoreSha256,track)
  const hit=cache!=='refresh'&&r.lookup(k)
  if(hit && !dryRun) return hit.info
  if(!hit && cache==='only' && !dryRun) throw Error('No verified cached WAV. No render started.')
  if(mode==='gp8'){
    const meta={mode,source:r.source,nativeRse:r.nativeRse,scoreSha256}
    if(dryRun) return {...meta,dryRun:true,exe:r.exe,cacheHit:!!hit,
      wouldLaunch:!hit&&cache!=='only',cacheOnlyMiss:!hit&&cache==='only',
      desktop:!hit&&cache!=='only'?desktopProbe(r.exe):undefined}
    const bytes=r.native(src.bytes)
    const t=analyzeWav(bytes,{durationMs:1000000})
    return r.publish(k,bytes,{...meta,durationMs:t.totalMs,sampleRate:t.sampleRate,channels:t.channels,
      peakDbFS:t.peakDbFS,silent:t.peakDbFS===null,nearClipSamples:t.nearClipSamples})
  }
  if(hit){
    const {file,...info}=hit.info
    return {...info,dryRun:true}
  }
  if(cache==='only') throw Error('No verified cached WAV. No render started.')
  const {bytes,...info}=preview(src.score,track)
  if(dryRun) return {...info,scoreSha256,sha256:hash(bytes),cacheHit:false}
  return r.publish(k,bytes,{...info,scoreSha256})
}
