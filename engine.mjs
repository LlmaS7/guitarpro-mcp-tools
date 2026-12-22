import {preview} from './preview.mjs'
import {analyzeWav} from './wav.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {isDeepStrictEqual} from 'node:util'
import {compile,detail,summary,load,docSchema} from './score.mjs'
import {quantize} from './grid.mjs'
import {render} from './svg.mjs'
import {findExecutable,openDesktop} from './desktop.mjs'

const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
const base=path.resolve(process.env.GP8_HOME||import.meta.dirname)
const inbox=path.join(base,'inbox'), output=path.join(base,'output')
const hash=b=>createHash('sha256').update(b).digest('hex')
const limit=16*1024**2
function read(root,name,max=limit){
  if(path.basename(name)!==name || /[:\\/\x00-\x1f]/.test(name)) throw Error('Use a filename only')
  const f=path.join(root,name)
  const rel=path.relative(fs.realpathSync(root),fs.realpathSync(f))
  if(rel.startsWith('..')||path.isAbsolute(rel)) throw Error('File outside allowed directory')
  const st=fs.statSync(f)
  if(!st.isFile()||st.size>max) throw Error('Expected a regular file up to '+max/1024**2+' MiB')
  return fs.readFileSync(f)
}
function gpif(bytes,changes={}){
  const result=spawnSync(python,['-I',path.join(import.meta.dirname,'gpif.py')],{
    input:Buffer.concat([Buffer.from(JSON.stringify(changes)+'\n'),bytes]),windowsHide:true,timeout:8000,maxBuffer:limit})
  if(result.error) throw result.error
  if(result.status!==0) throw Error('GPIF: '+result.stderr.toString().slice(0,240))
  return result.stdout
}
function source(ref){
  const internal=/^[0-9a-f-]{36}$/.test(ref)
  const file=internal?ref+'.gp':ref
  const root=internal?output:inbox
  if(!/\.(gp[345x]?|musicxml|xml|atex|alphatex)$/i.test(file)) throw Error('Unsupported score extension')
  const bytes=read(root,file)
  if(/\.gp$/i.test(file)) gpif(bytes)
  else if(bytes[0]===80 && bytes[1]===75) throw Error('ZIP imports require .gp')
  if(internal && JSON.parse(read(root,ref+'.json')).sha256!==hash(bytes))
    throw Error('GP changed outside MCP. Place the edited file in inbox under a new name.')
  return {bytes,score:load(bytes),path:path.join(root,file)}
}
async function save(result,args,meta){
  const {score,bytes,doc,tex,warnings=[]}=result
  const response={...summary(score),sha256:hash(bytes),warnings,qa:meta.qa}
  if(args.dryRun) return {...response,preview:doc?.tracks.map(t=>t.bars.slice(0,4))}
  const id=randomUUID(),stem=path.join(output,id)
  const files={gp:stem+'.gp',manifest:stem+'.json'}
  const manifest={id,...meta,summary:summary(score),sha256:response.sha256,doc}
  const data=JSON.stringify(manifest,null,2)
  if(Buffer.byteLength(data)>limit || bytes.length>limit) throw Error('Result exceeds 16 MiB')
  const batch=[[files.gp,bytes],[files.manifest,data]]
  if(tex) batch.push([files.alphaTex=stem+'.atex',tex])
  if(args.svg){
    try{
      if(score.masterBars.length*score.tracks.length>512) throw Error('preview limited to 512 track-bars')
      batch.push([files.svg=stem+'.svg',render(score)])
    }catch(e){warnings.push('SVG skipped: '+e.message)}
  }
  const created=[]
  try{
    for(const [f,content] of batch){
      const fd=fs.openSync(f,'wx')
      created.push(f)
      try{fs.writeFileSync(fd,content)}finally{fs.closeSync(fd)}
    }
  }catch(e){for(const f of created) fs.rmSync(f,{force:true}); throw e}
  return {...response,id,files,desktop:args.open?await openDesktop(files.gp):undefined}
}

export async function run(name,a){
  for(const d of [output,inbox]) fs.mkdirSync(d,{recursive:true})
  if(name==='gp_status') return {version:'1.2.0',exe:findExecutable()??null,inbox,output,transport:'stdio',node:process.version,
    python:spawnSync(python,['-I','--version'],{windowsHide:true,timeout:3000}).stdout?.toString().trim()||null}
  if(name==='gp_history'){
    const files=fs.readdirSync(output).filter(f=>/^[0-9a-f-]{36}\.json$/.test(f))
      .map(f=>({f,ms:fs.lstatSync(path.join(output,f)).mtimeMs})).sort((a,b)=>b.ms-a.ms)
    const recent=files.slice(a.offset,a.offset+a.limit).map(({f,ms})=>{
      try{
        const {id,summary,parent,doc}=JSON.parse(read(output,f))
        return {id,title:summary.title,bars:summary.bars,trackCount:summary.tracks.length,parent,editable:!!doc,modified:new Date(ms).toISOString()}
      }catch{return {file:f,unreadable:true}}
    })
    return {total:files.length,recent}
  }
  if(name==='gp_audio_cues') return analyzeWav(read(inbox,a.file,128*1024**2),a)
  if(name==='gp_transcribe'){
    const {doc,qa}=quantize(a.input)
    const r=compile(doc)
    // Compare sounding pitches and quantized event boundaries with the original timestamps.
    const step=qa.stepMs,units=3840/(a.input.grid??16)
    for(const [i,t] of r.score.tracks.entries()){
      const found=[]
      for(const b of t.staves[0].bars) for(const d of b.voices[0].beats){
        if(!d.notes.length) continue
        const start=(b.masterBar.start+d.playbackStart)/units
        const end=start+d.playbackDuration/units
        const pitches=d.notes.map(n=>n.realValue).sort((x,y)=>x-y)
        if(d.notes.every(n=>n.isTieDestination)){
          const prev=found.at(-1)
          if(!prev||prev.end!==start||!isDeepStrictEqual(pitches,prev.pitches)) throw Error('Broken tie in track '+(i+1))
          prev.end=end
        }else found.push({start,end,pitches})
      }
      const snap=x=>Math.round((x-(a.input.originMs??0))/step)
      const expected=a.input.tracks[i].events.map(e=>({start:snap(e.startMs),end:snap(e.endMs),pitches:[...e.pitches].sort((x,y)=>x-y)}))
      if(!isDeepStrictEqual(found,expected)) throw Error('Transcription mismatch after GP export on track '+(i+1))
    }
    return save(r,a,{qa,timestamps:a.input})
  }
  if(name==='gp_build') return save(compile(a.score),a,{})
  if(name==='gp_revise'){
    const parent=JSON.parse(read(output,a.id+'.json'))
    if(!parent.doc) throw Error('Only build/transcribe revisions support bar editing')
    if(hash(read(output,a.id+'.gp'))!==parent.sha256) throw Error('GP changed outside MCP. Place the edited file in inbox under a new name.')
    const doc=docSchema.parse(parent.doc)
    const seen=new Set()
    for(const c of a.edits){
      const track=doc.tracks[c.track-1]
      if(!track || c.start+c.bars.length-1>track.bars.length) throw Error('Edit outside score')
      c.bars.forEach((b,i)=>{
        const key=c.track+'/'+(c.start+i)
        if(seen.has(key)) throw Error('Overlapping edits at '+key)
        seen.add(key)
        track.bars[c.start+i-1]=b
      })
    }
    if(a.bpm) doc.bpm=a.bpm
    if(a.title) doc.title=a.title
    if(!seen.size && !a.bpm && !a.title) throw Error('No changes requested')
    return save(compile(doc),a,{parent:a.id,edited:[...seen]})
  }
  if(name==='gp_listen'){
    if(a.folder==='output'&&!/^[0-9a-f-]{36}\.(preview|gp8)\.wav$/i.test(a.file)) throw Error('Expected render basename')
    const bytes=read(a.folder==='inbox'?inbox:output,a.file,128*1024**2)
    return {file:a.file,sha256:hash(bytes),clipBits:16,...analyzeWav(bytes,a,true)}
  }
  const src=source(a.ref)
  if(name==='gp_render'){
    if(a.mode==='gp8'){
      if(a.track||!src.path.toLowerCase().endsWith('.gp')) throw Error('Desktop export requires a whole .gp score')
      const exe=findExecutable()
      if(!exe) throw Error('Windows Guitar Pro 8 is required')
      const meta={mode:'gp8',source:'Guitar Pro 8 desktop',nativeRse:null,scoreSha256:hash(src.bytes)}
      if(a.dryRun) return {...meta,dryRun:true,exe}
      const stem=path.join(output,randomUUID()),copy=stem+'.gp',file=stem+'.gp8.wav'
      fs.writeFileSync(copy,src.bytes,{flag:'wx'})
      try{
        const r=spawnSync(process.env.GP8_PWSH||'pwsh.exe',['-NoProfile','-NonInteractive','-File',
          path.join(import.meta.dirname,'gp8.ps1'),exe,copy,file],{timeout:105000,windowsHide:true,encoding:'utf8'})
        if(r.error?.code==='ENOENT') throw Error('Install PowerShell 7 or set GP8_PWSH to pwsh.exe')
        if(r.error) throw r.error
        if(r.status!==0) throw Error('GP8 desktop export failed: '+r.stderr.slice(0,650))
        const bytes=read(output,path.basename(file),128*1024**2)
        if(bytes.readUInt32LE(4)+8!==bytes.length) throw Error('Incomplete desktop WAV')
        const t=analyzeWav(bytes,{durationMs:1000000})
        return {...meta,file,sha256:hash(bytes),durationMs:t.totalMs,sampleRate:t.sampleRate,channels:t.channels,
          peakDbFS:t.peakDbFS,silent:t.peakDbFS===null,nearClipSamples:t.nearClipSamples}
      }finally{fs.rmSync(copy,{force:true})}
    }
    const {bytes,...info}=preview(src.score,a.track)
    const result={...info,scoreSha256:hash(src.bytes),sha256:hash(bytes)}
    if(!a.dryRun){
      const file=path.join(output,randomUUID()+'.preview.wav')
      const fd=fs.openSync(file,'wx')
      try{
        try{fs.writeFileSync(fd,bytes)}finally{fs.closeSync(fd)}
        if(fs.statSync(file).size!==bytes.length) throw Error('Incomplete preview')
      }catch(e){fs.rmSync(file,{force:true});throw e}
      result.file=file
    }
    return result
  }
  if(name==='gp_mix'){
    if(!src.path.toLowerCase().endsWith('.gp')) throw Error('Mix requires .gp')
    const readMix=bytes=>JSON.parse(gpif(bytes,{readMix:true}).toString())
    if(!a.edits.length) return {mix:readMix(src.bytes),sha256:hash(src.bytes)}
    const bytes=gpif(src.bytes,{mix:a.edits})
    const score=load(bytes)
    for(const {track,pan,volume} of a.edits){
      const info=score.tracks[track-1]?.playbackInfo
      if(!info || (pan!==undefined && info.balance!==pan) || (volume!==undefined && info.volume!==volume))
        throw Error('Mix did not survive round trip on track '+track)
    }
    if(!isDeepStrictEqual(summary(src.score),summary(score)) ||
       !isDeepStrictEqual(detail(src.score,1,src.score.masterBars.length),detail(score,1,score.masterBars.length)))
      throw Error('Unexpected notation changes')
    const mix=readMix(bytes)
    return {...await save({score,bytes},a,{parent:a.ref,originalSha256:hash(src.bytes),mixEdits:a.edits}),mix}
  }
  if(name==='gp_open') return {file:src.path,desktop:await openDesktop(src.path)}
  if(name==='gp_inspect'){
    const out={...summary(src.score),sha256:hash(src.bytes)}
    if(a.count) out.detail=detail(src.score,a.start,a.count,a.track)
    if(JSON.stringify(out).length>48000) throw Error('Select fewer bars or one track')
    return out
  }
  if(name==='gp_compare'){
    const other=source(a.other).score
    const rows=s=>detail(s,1,s.masterBars.length,a.track)
    const left=rows(src.score),right=rows(other),changed=[]
    for(let i=0;i<Math.max(left.length,right.length);i++) if(!isDeepStrictEqual(left[i],right[i])) changed.push(i+1)
    return {before:summary(src.score),after:summary(other),changedBars:changed.slice(0,512),changedCount:changed.length}
  }
  if(name==='gp_tags'){
    if(!src.path.toLowerCase().endsWith('.gp')) throw Error('Tags require .gp')
    const changes={...a.fields}
    if(!Object.keys(changes).length) throw Error('No fields to change')
    const bytes=gpif(src.bytes,changes)
    const score=load(bytes)
    for(const [k,v] of Object.entries(changes)){
      const value=k.startsWith('track')?score.tracks[Number(k.slice(5))-1]?.name:score[k]
      if(value!==v) throw Error(k+' did not survive round trip')
    }
    if(!isDeepStrictEqual(detail(src.score,1,src.score.masterBars.length),detail(score,1,score.masterBars.length))) throw Error('Unexpected note changes')
    return save({score,bytes},a,{parent:a.ref,originalSha256:hash(src.bytes),changes})
  }
  throw Error('Unknown operation')
}
