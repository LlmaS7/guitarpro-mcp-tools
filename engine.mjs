import {sweep,policy} from './cleanup.mjs'
import {compareFiles} from './audio-compare.mjs'
import {review,compareArchive} from './review.mjs'
import {differences} from './techniques.mjs'
import {patchScore,variants} from './patch.mjs'
import {hash,renderScore,recoverScore,wavPath} from './render.mjs'
import {audition,compareAudio,timeline} from './audition.mjs'
import pkg from './package.json' with {type:'json'}
import {analyzeFile} from './wav.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {isDeepStrictEqual} from 'node:util'
import {compile,detail,summary,load,docSchema} from './score.mjs'
import {writtenTicks} from './timing.mjs'
import {quarter} from './mixed-grid.mjs'
import {gridClock,quantize} from './grid.mjs'
import {model} from '@coderline/alphatab'
import {render} from './svg.mjs'
import {findExecutable,openDesktop,desktopProbe} from './desktop.mjs'
import {storage,safeDir,confined} from './workspace.mjs'
import {listJobs,inspectJob,modePolicy} from './jobs.mjs'

const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
const {base,workspace,origin}=storage()
const inbox=path.join(base,'inbox'), output=path.join(base,'output')
const io={base,inbox,output,read,source,python,gpif,loadGp}
const limit=16*1024**2
function read(root,name,max=limit){
  const f=confined(root,name)
  const st=fs.statSync(f)
  if(!st.isFile()||st.size>max) throw Error('Expected a regular file up to '+max/1024**2+' MiB')
  return fs.readFileSync(f)
}
function gpif(bytes,changes={}){
  const result=spawnSync(python,['-I','-B','-c',
    'import sys,runpy;sys.path.insert(0,sys.argv[1]);runpy.run_module("gpif",run_name="__main__")',import.meta.dirname],{
    input:Buffer.concat([Buffer.from(JSON.stringify(changes)+'\n'),bytes]),windowsHide:true,timeout:8000,maxBuffer:limit})
  if(result.error) throw result.error
  if(result.status!==0) throw Error('GPIF: '+result.stderr.toString().slice(0,240))
  return result.stdout
}
function loadGp(bytes){
  const view=gpif(bytes,{importView:true})
  return load(view.length===2?bytes:view)
}
export function source(ref){
  const internal=/^[0-9a-f-]{36}$/.test(ref)
  const file=internal?ref+'.gp':ref
  const root=internal?output:inbox
  if(!/\.(gp[345x]?|musicxml|xml|atex|alphatex)$/i.test(file)) throw Error('Unsupported score extension')
  const bytes=read(root,file)
  const native=/\.gp$/i.test(file)
  if(!native&&bytes[0]===80 && bytes[1]===75) throw Error('ZIP imports require .gp')
  if(internal && JSON.parse(read(root,ref+'.json')).sha256!==hash(bytes))
    throw Error('GP changed outside MCP. Place the edited file in inbox under a new name.')
  return {bytes,score:native?loadGp(bytes):load(bytes),path:path.join(root,file)}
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
  }catch(e){
    for(const f of created) try{fs.unlinkSync(f)}catch{}
    throw e
  }
  return {...response,id,files,desktop:args.open?await openDesktop(files.gp):undefined}
}

export async function run(name,a,proof){
  if(!a.dryRun) for(const d of [output,inbox]) safeDir(d,true)
  else for(const d of [output,inbox]) if(fs.existsSync(d)) safeDir(d)
  if(!a.dryRun&&a.cache!=='only'&&['gp_render','gp_variation_test','gp_audition','gp_patch','gp_build','gp_transcribe','gp_revise'].includes(name))
    sweep(output)
  if(name==='gp_recover'){
    const job=inspectJob(base,a.jobId,a.action==='collect_diagnostics')
    if(a.action==='inspect'||a.action==='collect_diagnostics'||a.dryRun) return {job,authorizedSession:!!proof,dryRun:!!a.dryRun}
    if(!proof) throw Error('Only an active, verifiable session of this server may be recovered')
    return recoverScore(a,io,proof)
  }
  if(name==='gp_status'){
    const jobs=listJobs(base)
    return {version:pkg.version,workspace,dataRoot:base,workspaceOrigin:origin,
    cleanup:policy,jobs,desktop:{...desktopProbe(findExecutable(),jobs),policy:modePolicy()},audition:{maxTakes:4,maxRanges:8,maxPairs:16,maxClipMs:10000,cache:'reuse',nativeBatch:true},exe:findExecutable()??null,inbox,output,transport:'stdio',node:process.version,
    python:spawnSync(python,['-I','-B','--version'],{windowsHide:true,timeout:3000}).stdout?.toString().trim()||null}
  }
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
  if(name==='gp_audio_cues') return analyzeFile(confined(inbox,a.file),a,false,{digest:false})
  if(name==='gp_transcribe'){
    const {doc,qa,positions}=quantize(a.input)
    const r=compile(doc)
    // Rebuild timing from the exported GP, including the tempo at each bar change.
    const grid=positions?quarter*4:a.input.grid??16,units=3840/grid
    const tempoMap=r.score.masterBars.slice(1).flatMap((bar,i)=>bar.tempoAutomations.map(t=>({bar:i+2,bpm:t.value})))
    const {snap}=gridClock({bpm:r.score.tempo,tempoMap,meter:doc.meter,grid,originMs:a.input.originMs??0})
    for(const [i,t] of r.score.tracks.entries()){
      const found=[]
      let written=0
      for(const b of t.staves[0].bars) for(const d of b.voices[0].beats){
        const start=positions?Math.round(written/units):(b.masterBar.start+d.playbackStart)/units
        written+=writtenTicks(d)
        const end=positions?Math.round(written/units):start+d.playbackDuration/units
        if(!d.notes.length) continue
        const pitches=d.notes.map(n=>n.realValue).sort((x,y)=>x-y)
        if(d.notes.every(n=>n.isTieDestination)){
          const prev=found.at(-1)
          if(!prev||d.brushType||prev.end!==start||!isDeepStrictEqual(pitches,prev.pitches)) throw Error('Broken tie in track '+(i+1))
          prev.end=end
        }else{
          const direction=d.brushType===model.BrushType.BrushDown?'down':'up'
          found.push({start,end,pitches,brush:d.brushType?{direction,ticks:d.brushDuration}:undefined})
        }
      }
      const expected=a.input.tracks[i].events.map((e,index)=>({start:positions?positions[i][index][0]:snap(e.startMs).unit,
        end:positions?positions[i][index][1]:snap(e.endMs).unit,
        pitches:[...e.pitches].sort((x,y)=>x-y),brush:e.brush}))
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
    if(a.tempoMap!==undefined) doc.tempoMap=a.tempoMap
    if(a.title) doc.title=a.title
    if(!seen.size && !a.bpm && !a.title && a.tempoMap===undefined) throw Error('No changes requested')
    return save(compile(doc),a,{parent:a.id,edited:[...seen]})
  }
  if(name==='gp_listen'){
    return {file:a.file,clipBits:16,...analyzeFile(wavPath(a,io),a,true)}
  }
  if(name==='gp_audio_compare') return compareFiles(a,io,a.ref?source(a.ref).score:null)
  if(name==='gp_ab_compare') return compareAudio(a,io)
  if(name==='gp_audition') return audition(a,io)
  const src=source(a.ref)
  if(name==='gp_audit'||name==='gp_playability') return review(src,a,io,name==='gp_playability')
  if(name==='gp_render') return renderScore(src,a,io)
  if(name==='gp_patch'){
    const {score,bytes,changes}=patchScore(src,a,io)
    return {...await save({score,bytes},a,{parent:a.ref,originalSha256:changes.originalSha256,patch:a.edits}),...changes}
  }
  if(name==='gp_variation_test') return variants(src,a,io)
  if(name==='gp_mix'){
    if(!src.path.toLowerCase().endsWith('.gp')) throw Error('Mix requires .gp')
    const readMix=bytes=>JSON.parse(gpif(bytes,{readMix:true}).toString())
    if(!a.edits.length) return {mix:readMix(src.bytes),sha256:hash(src.bytes)}
    const bytes=gpif(src.bytes,{mix:a.edits})
    const score=loadGp(bytes)
    // alphaTab truncates strip values and omits native effects. Verify the GPIF directly.
    const mix=readMix(bytes)
    for(const {track,pan,volume,effects=[]} of a.edits){
      const info=mix[track-1]
      if(!info || (pan!==undefined && info.pan!==pan) || (volume!==undefined && info.volume!==volume))
        throw Error('Mix did not survive round trip on track '+track)
      for(const edit of effects){
        const actual=info.sounds[edit.sound-1]?.effects[edit.effect-1]
        if(actual?.id!==edit.id || !isDeepStrictEqual(actual.parameters,edit.parameters))
          throw Error('Effect did not survive round trip on track '+track)
      }
    }
    if(!isDeepStrictEqual(summary(src.score),summary(score)) ||
       !isDeepStrictEqual(detail(src.score,1,src.score.masterBars.length),detail(score,1,score.masterBars.length)))
      throw Error('Unexpected notation changes')
    return {...await save({score,bytes},a,{parent:a.ref,originalSha256:hash(src.bytes),mixEdits:a.edits}),mix}
  }
  if(name==='gp_open') return {file:src.path,desktop:await openDesktop(src.path)}
  if(name==='gp_inspect'){
    const out={...summary(src.score),sha256:hash(src.bytes)}
    if(a.count) out.detail=detail(src.score,a.start,a.count,a.track,true)
    if(a.timing){
      const ms=timeline(src.score)
      out.durationMs=Math.round(ms.at(-1))
      for(const row of out.detail??[]){
        const start=ms[row.bar-1],end=ms[row.bar]
        row.startMs=Math.round(start)
        row.endMs=Math.round(end)
        const perTick=(end-start)/src.score.masterBars[row.bar-1].calculateDuration()
        for(const {beats} of row.voices) for(const beat of beats){
          beat.startMs=Math.round(start+beat.tick*perTick)
          if(beat.brush) beat.brushDurationMs=Number((beat.brush.ticks*perTick).toFixed(2))
          if(beat.tremolo) beat.tremolo.intervalMs=Number((beat.tremolo.intervalTicks*perTick).toFixed(2))
          beat.endMs=Math.round(start+(beat.tick+beat.ticks)*perTick)
        }
      }
    }
    if(JSON.stringify(out).length>160000) throw Error('Select fewer bars or one track')
    return out
  }
  if(name==='gp_compare'){
    const next=source(a.other),other=next.score
    const rows=s=>detail(s,1,s.masterBars.length,a.track,true)
    const left=rows(src.score),right=rows(other),changed=[]
    for(let i=0;i<Math.max(left.length,right.length);i++) if(!isDeepStrictEqual(left[i],right[i])) changed.push(i+1)
    return {before:summary(src.score),after:summary(other),changedBars:changed.slice(0,512),changedCount:changed.length,unchanged:compareArchive(src,next,io),...differences(left,right)}
  }
  if(name==='gp_tags'){
    if(!src.path.toLowerCase().endsWith('.gp')) throw Error('Tags require .gp')
    const readTags=bytes=>JSON.parse(gpif(bytes,{readTags:true}).toString())
    if(a.fields===undefined && a.header===undefined) return {...readTags(src.bytes),sha256:hash(src.bytes)}
    const changes={...a.fields}
    if(a.header && Object.keys(a.header).length) changes.header=a.header
    if(!Object.keys(changes).length) throw Error('No fields to change')
    const bytes=gpif(src.bytes,changes)
    const score=loadGp(bytes)
    const tags=readTags(bytes)
    for(const [k,v] of Object.entries(a.fields??{}))
      if(tags.fields[k]!==v) throw Error(k+' did not survive round trip')
    for(const [key,line] of Object.entries(a.header??{})) for(const [k,v] of Object.entries(line))
      if(tags.header?.[key]?.[k]!==v) throw Error('Header '+key+' did not survive round trip')
    if(!isDeepStrictEqual(detail(src.score,1,src.score.masterBars.length),detail(score,1,score.masterBars.length))) throw Error('Unexpected note changes')
    return {...await save({score,bytes},a,{parent:a.ref,originalSha256:hash(src.bytes),changes}),tags}
  }
  throw Error('Unknown operation')
}
