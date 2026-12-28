import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {desktopSession,hash,fault,modePolicy} from './jobs.mjs'
import {timeline} from './timing.mjs'
import {preview} from './preview.mjs'
import {markExcerpt,retirePrevious} from './cleanup.mjs'
import {confined} from './workspace.mjs'
import {analyzeWav} from './wav.mjs'
import {findExecutable,desktopProbe} from './desktop.mjs'

export {hash}
// Only the recording-free input is reusable across differing sync maps.
// Whole-score and legacy cache records do not attest to this policy.
export function auditionKeys(r,sha,track,isolated){
  const group=r.key(isolated?'ranges-score-v2':'ranges-v1',sha,track)
  const kind=isolated?'excerpt-score-v2':'excerpt-v1'
  return {group,key:(part,skip,count)=>r.key([kind,skip,count],hash(part),track)}
}
const wavLimit=128*1024**2
export const renderName=/^[0-9a-f-]{36}\.(preview|gp8|listen)\.wav$/i
export function wavPath({file,folder='output'},io){
  if(folder==='output'&&!renderName.test(file)) throw Error('Expected render basename')
  return confined(folder==='inbox'?io.inbox:io.output,file)
}

export function wavInput({file,folder='output'},io){
  if(folder==='output'&&!renderName.test(file)) throw Error('Expected render basename')
  return io.read(folder==='inbox'?io.inbox:io.output,file,wavLimit)
}

function stamp(file){
  if(!file) return null
  const st=fs.statSync(file)
  return [file,st.size,st.mtimeMs]
}
// Exclusive temp creation prevents cleanup from touching a pre-existing
// path. A failed cleanup must not obscure the original publication error.
function publishMetadata(target,value){
  const temp=path.join(path.dirname(target),randomUUID()+'.tmp')
  const fd=fs.openSync(temp,'wx',0o600)
  try{
    try{fs.writeFileSync(fd,JSON.stringify(value))}finally{fs.closeSync(fd)}
    fs.renameSync(temp,target)
  }catch(e){
    try{fs.unlinkSync(temp)}catch{}
    throw e
  }
}

export function renderer(mode,io){
  const desktop=mode==='gp8'
  const exe=desktop?findExecutable():null
  // v1 could omit MIDI tracks from any mixed batch, including a cached solo cut.
  const backend=desktop?['auto-rse-v2',stamp(exe),process.env.GP8_CACHE_EPOCH||'']:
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
    const list=[entry,...ranges(group).filter(x=>x.key!==entry.key)].slice(0,64)
    try{publishMetadata(path.join(io.output,index(group)),list)}
    catch{ /* The verified audio remains available without this range hint. */ }
  }
  function publish(k,bytes,meta){
    const file=randomUUID()+'.'+mode+'.wav'
    const info={...meta,key:k,file,mode,sha256:hash(bytes)}
    const dest=path.join(io.output,file)
    const fd=fs.openSync(dest,'wx')
    try{
      try{fs.writeFileSync(fd,bytes)}finally{fs.closeSync(fd)}
      if(fs.statSync(dest).size!==bytes.length) throw Error('Incomplete render')
      if(hash(fs.readFileSync(dest))!==info.sha256) throw Error('Render changed during publication')
      const record=path.join(io.output,pointer(k))
      if(meta.batched!==undefined){
        Object.assign(info,markExcerpt(dest))
        retirePrevious(record)
      }
      publishMetadata(record,info)
    }catch(e){
      try{fs.unlinkSync(dest)}catch{}
      throw e
    }
    return {...info,file:dest,cacheHit:false}
  }
  function native(bytes,options,kind,consume,recover,originHash){
    const value=desktopSession({exe,base:io.base,bytes,options,kind,consume,recover,originHash})
    if(options.retainedJob) value.retainedJob=options.retainedJob
    return value
  }
  const source=desktop?'Guitar Pro 8 desktop':'alphaTab / Sonivox SF2'
  return {key,lookup,publish,ranges,remember,native,exe,source,nativeRse:desktop?null:false}
}

// GP8 can omit MIDI tracks from mixed exports or disable the Audio menu on
// all-MIDI scores. Switch only the disposable rendering copy. A successful WAV
// is not proof that a particular instrument or effect chain was loaded.
export function prepareNative(original,io){
  const bytes=io.gpif(original,{rseCopy:true})
  return {bytes,info:{renderInputSha256:hash(bytes),rseCopy:!bytes.equals(original)}}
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
    const prepared=prepareNative(src.bytes,io)
    const meta={mode,source:r.source,nativeRse:r.nativeRse,scoreSha256,...prepared.info}
    const offline=modePolicy()==='offline'||a.desktopMode==='offline'
    if(dryRun) return {...meta,dryRun:true,exe:r.exe,cacheHit:!!hit,offline,
      wouldLaunch:!offline&&!hit&&cache!=='only',cacheOnlyMiss:!hit&&cache==='only',
      desktop:!offline&&!hit&&cache!=='only'?desktopProbe(r.exe):undefined}
    return r.native(prepared.bytes,a,'full',bytes=>publishFull(r,bytes,scoreSha256,src.score,prepared.info),undefined,scoreSha256)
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
function publishFull(r,bytes,scoreSha256,score,info){
  let t
  try{t=analyzeWav(bytes,{durationMs:1000000})}
  catch(e){throw fault('WAV_INVALID',e.message)}
  let expectedMs
  try{expectedMs=Math.round(timeline(score).at(-1))}catch{ /* repeats and free time need playback review */ }
  if(expectedMs&&t.totalMs<expectedMs-50)
    throw fault('WAV_TOO_SHORT','WAV ended before the final notated bar',{expectedMs,durationMs:t.totalMs})
  return r.publish(r.key('full',scoreSha256),bytes,{...info,expectedMs,scoreSha256,source:r.source,nativeRse:r.nativeRse,
    durationMs:t.totalMs,sampleRate:t.sampleRate,channels:t.channels,
    peakDbFS:t.peakDbFS,silent:t.peakDbFS===null,nearClipSamples:t.nearClipSamples})
}

export function recoverScore(options,io,proof){
  const r=renderer('gp8',io)
  return r.native(null,options,proof.kind,(bytes,score)=>publishFull(r,bytes,proof.originHash||hash(score),io.loadGp(score),
    {rseCopy:!!proof.originHash&&proof.originHash!==hash(score),renderInputSha256:hash(score)}),{...options,proof})
}
