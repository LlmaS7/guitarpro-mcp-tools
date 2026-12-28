import {z} from 'zod'
import {spawnSync} from 'node:child_process'
import {confined} from './workspace.mjs'
import {analyzeFile} from './wav.mjs'
import {hash} from './render.mjs'
import {listenSettings,listenWav} from './listen.mjs'
import {visit,coordinate,locate,interpolate,mappedPoint,playbackRange} from './timing.mjs'

const location={
  bar:z.int().positive().optional(),
  occurrence:z.int().positive().optional(),
  playbackBar:z.int().positive().optional(),
  position:z.number().min(0).max(1).optional()
}
export const referenceSettings={
  ...listenSettings,
  action:z.enum(['query','bind','shift','rebuild','detach','listen']).default('query'),
  file:z.string().min(1).max(180).regex(/\.wav$/i).optional().describe('Existing inbox WAV, kept in place.'),
  points:z.array(z.strictObject({...location,timeMs:z.number()})).min(1).max(10000).optional(),
  offsetMs:z.number().optional().describe('Absolute recording time of the first score beat. May be negative.'),
  ...location,timeMs:z.number().optional(),scoreMs:z.number().nonnegative().optional(),
  count:z.int().min(1).max(128).default(1),offset:z.int().nonnegative().default(0),
  limit:z.int().min(1).max(128).default(16),durationMs:z.int().min(50).max(10000).optional()
}

export function excerpt(scores,params,io){
  const request=Buffer.from(JSON.stringify({...params,sizes:scores.map(x=>x.length)})+'\n')
  const p=spawnSync(io.python,['-I','-B','-c',
    'import sys,runpy;sys.path.insert(0,sys.argv[1]);runpy.run_module("excerpt",run_name="__main__")',import.meta.dirname],
    {input:Buffer.concat([request,...scores]),windowsHide:true,timeout:12000,maxBuffer:16*1024**2})
  if(p.error) throw p.error
  if(p.status!==0) throw Error('Audition: '+p.stderr.toString().slice(-550))
  return p.stdout
}

const inspect=(bytes,io,probe='timeline')=>JSON.parse(excerpt([bytes],{probe},io))
const digest=value=>hash(JSON.stringify(value))
const gridId=rows=>digest(rows.map(r=>[r.bar,r.occurrence,r.span,r.bpm]))
const mappingId=b=>digest([b.version,b.gridSha256,b.sha256,
  b.points.map(p=>[p.playbackBar,p.position,p.timeMs,p.source])])
const lastMs=rows=>rows.at(-1).scoreMs+rows.at(-1).durationMs
const round=n=>Number(n.toFixed(6))

// Read metadata and stream the digest without loading the recording or using
// any GPIF-supplied OriginalFilePath. The user's WAV stays at its inbox path.
function recording(file,io){
  if(typeof file!=='string'||!/\.wav$/i.test(file)) throw Error('An inbox WAV filename is required')
  const data=analyzeFile(confined(io.inbox,file),{durationMs:1})
  return {file,sha256:data.sha256,durationMs:data.totalMs,sampleRate:data.sampleRate,channels:data.channels}
}

function normalize(rows,points,source,durationMs=Infinity){
  if(!Array.isArray(points)||points.length>10001) throw Error('Invalid reference points')
  let last
  return points.map((p,i)=>{
    if(p.bar===undefined&&p.playbackBar===undefined) throw Error('Provide bar or playbackBar at point '+(i+1))
    const row=visit(rows,p)
    const location=coordinate(rows,row,p.position)
    const timeMs=p.timeMs
    if(!Number.isFinite(timeMs)||!Number.isSafeInteger(Math.round(timeMs))||
       timeMs>durationMs+1e-6||i===0&&timeMs>=durationMs)
      throw Error('Reference point '+(i+1)+' outside recording')
    if(last&&(last.beat>=location.beat||last.timeMs>=timeMs))
      throw Error('Reference points must increase strictly in both beat and recording time at point '+(i+1))
    const origin=source??p.source
    if(!['manual','score','embedded'].includes(origin)) throw Error('Invalid reference point source')
    last={...location,timeMs,source:origin}
    return last
  })
}

function projected(rows,offsetMs){
  if(!Number.isFinite(offsetMs)) throw Error('Set offsetMs explicitly to project from score tempo')
  const result=rows.map(r=>({playbackBar:r.playbackBar,timeMs:round(offsetMs+r.scoreMs)}))
  result.push({playbackBar:rows.length,position:1,timeMs:round(offsetMs+lastMs(rows))})
  return result
}

function bindingFor(record,bytes,rows,points){
  if(!points.length) throw Error('Provide at least one anchor')
  const b={...record,version:1,scoreSha256:hash(bytes),gridSha256:gridId(rows),points}
  return {...b,mappingVersion:mappingId(b)}
}

function summary(b){
  const {file,sha256,durationMs,sampleRate,channels,mappingVersion,scoreSha256,version}=b
  return {status:'linked',file,sha256,durationMs,sampleRate,channels,version,mappingVersion,scoreSha256,
    totalPoints:b.points.length,source:[...new Set(b.points.map(p=>p.source))]}
}

function verify(binding,io){
  if(binding?.version!==1||!binding.points?.length||binding.mappingVersion!==mappingId(binding))
    throw Error('Invalid reference manifest or mapping version')
  const data=recording(binding.file,io)
  if(Object.keys(data).some(k=>data[k]!==binding[k])) throw Error('Reference recording changed')
}

export function referenceContext(src,io,probe='timeline'){
  const meta=inspect(src.bytes,io,probe)
  const {rows}=meta
  const ctx={rows,repeated:meta.repeated,isolated:meta.points!==null||meta.repeated,
    points:normalize(rows,meta.points??[],'embedded'),
    summary:{status:meta.points===null?'none':'embedded',totalPoints:meta.points?.length??0}}
  const b=src.reference
  if(!b) return ctx
  try{
    if(b.scoreSha256!==hash(src.bytes)||b.gridSha256!==gridId(rows)) throw Error('Reference score or playback order changed')
    verify(b,io)
    ctx.points=normalize(rows,b.points,null,b.durationMs)
    ctx.summary=summary(b)
    ctx.binding={...b,points:ctx.points}
  }catch(e){
    // A broken association never prevents pure notation playback or editing.
    ctx.points=[]
    ctx.summary={status:'unavailable',reason:e.code==='ENOENT'?'Reference recording missing':e.message}
  }
  return ctx
}

export function inheritReference(binding,score,bytes,io,policy='reject'){
  if(!binding||policy==='detach') return null
  const {rows}=inspect(bytes,io)
  const same=binding.gridSha256===gridId(rows)
  if(!same&&!['preserve','rebuild'].includes(policy))
    throw Error('Playback timeline changed. Review '+binding.points.length+' reference points and choose preserve, rebuild or detach.')
  if(policy==='rebuild'){
    verify(binding,io)
    if(binding.points[0].beat!==0) throw Error('Cannot rebuild without an anchor at score start')
    const points=normalize(rows,projected(rows,binding.points[0].timeMs),'score',binding.durationMs)
    return bindingFor(binding,bytes,rows,points)
  }
  if(same) return {...binding,scoreSha256:hash(bytes)}
  verify(binding,io)
  return bindingFor(binding,bytes,rows,normalize(rows,binding.points,null,binding.durationMs))
}

function positions(ctx,a){
  const {rows,points}=ctx
  const coordinateGiven=['bar','occurrence','playbackBar','position'].some(k=>a[k]!==undefined)
  if([coordinateGiven,a.scoreMs!==undefined,a.timeMs!==undefined].filter(Boolean).length>1)
    throw Error('Choose either a score position, scoreMs, or timeMs')
  if(a.timeMs!==undefined){
    const marker=interpolate(points,'timeMs',a.timeMs)
    return marker?[mappedPoint(ctx,locate(rows,'beat',marker.value))]:[]
  }
  if(a.scoreMs!==undefined) return [mappedPoint(ctx,locate(rows,'scoreMs',a.scoreMs))]
  if(!coordinateGiven) return null
  const selected=a.playbackBar===undefined&&a.occurrence===undefined
    ?rows.filter(r=>r.bar===(a.bar??1)):[visit(rows,a)]
  if(!selected.length) throw Error('Bar outside score')
  return selected.map(r=>mappedPoint(ctx,coordinate(rows,r,a.position)))
}

function answer(ctx,a){
  const matches=positions(ctx,a)
  const {offset=0,limit=16,count=1}=a
  const spans=matches?.map(m=>[m.playbackBar,m.playbackBar+count])
  const selected=r=>!spans||spans.some(([lo,hi])=>r.playbackBar>=lo&&r.playbackBar<hi)
  const points=ctx.points.filter(selected)
  const rows=ctx.rows.filter(selected)
  const page=data=>data.slice(offset,offset+limit)
  return {reference:ctx.summary,playbackBars:ctx.rows.length,scoreDurationMs:round(lastMs(ctx.rows)),
    rows:page(rows),totalRows:rows.length,points:page(points),totalPoints:points.length,offset,
    ...(matches?{matches:page(matches),totalMatches:matches.length,covered:matches.some(m=>m.timeMs!==null)}:{})}
}

export function reference(src,a,io){
  if(!/\.gp$/i.test(src.path)) throw Error('Reference tracks require a .gp score')
  if(a.expectedSha256&&a.expectedSha256!==hash(src.bytes)) throw Error('Source SHA-256 does not match expectedSha256')
  const action=a.action??'query'
  if(!['query','bind','shift','rebuild','detach','listen'].includes(action))
    throw Error('Unknown reference action')
  if(action!=='bind'&&(a.file!==undefined||a.points!==undefined))
    throw Error('Use bind to replace the recording or provide new anchors')
  if(a.offsetMs!==undefined&&!['bind','shift','rebuild'].includes(action))
    throw Error('offsetMs is only for bind, shift and rebuild. Use timeMs for recording position.')
  if(action!=='listen'&&(a.durationMs!==undefined||a.saveClip||a.sampleRate!==undefined||
     a.speed!==undefined&&a.speed!==1||a.channel!==undefined&&a.channel!=='original'))
    throw Error('Audio window and clip options require the listen action')
  if(!['listen','query'].includes(action)&&(['bar','occurrence','position','playbackBar','timeMs','scoreMs']
    .some(k=>a[k]!==undefined)||a.count>1))
    throw Error('Position selectors are for query and listen. Reference changes affect the whole version.')
  if(a.action==='detach'){
    if(!src.reference) throw Error('No external reference to detach. Use gp_backing for embedded audio.')
    return {result:{reference:{status:'detached'}},update:null}
  }
  const ctx=referenceContext(src,io)
  const {binding,rows}=ctx
  if(!a.action||a.action==='query') return {result:answer(ctx,a)}
  if(a.action!=='bind'&&!binding) throw Error(ctx.summary.reason??'Bind an inbox WAV first')
  if(a.action==='listen'){
    const matches=positions(ctx,a)
    if(matches&&matches.length!==1) throw Error('Choose occurrence or playbackBar inside the mapped region')
    const start=matches?.[0]??mappedPoint(ctx,coordinate(rows,visit(rows)))
    if(start.timeMs===null||start.timeMs<0) throw Error('Start is uncovered or before the recording')
    const startMs=Math.round(start.timeMs)
    const end=playbackRange(ctx,{playbackBar:start.playbackBar,count:a.count}).end
    const durationMs=a.durationMs??(end.timeMs===null?NaN:Math.round(end.timeMs)-startMs)
    if(!(durationMs>=50&&durationMs<=10000&&startMs+durationMs<=binding.durationMs))
      throw Error('Choose a covered recording window of 50–10000 ms or specify durationMs')
    const cacheContext=digest([binding.mappingVersion,start.playbackBar,start.position,startMs,durationMs])
    const result={reference:ctx.summary,start,startMs,durationMs,cacheContext}
    if(a.dryRun) return {result:{...result,dryRun:true}}
    const clip=listenWav(confined(io.inbox,binding.file),{...a,startMs,durationMs,cacheContext},io,binding.sha256)
    if(clip.sha256!==binding.sha256) throw Error('Reference recording changed during playback')
    return {result:{...result,...clip}}
  }
  const record=a.action==='bind'?recording(a.file,io):binding
  let points
  if(a.action==='shift'){
    if(!Number.isFinite(a.offsetMs)||binding.points[0].beat!==0)
      throw Error('Shift requires offsetMs and an anchor at score start')
    const delta=a.offsetMs-binding.points[0].timeMs
    points=normalize(rows,binding.points.map(p=>({...p,timeMs:round(p.timeMs+delta)})),null,record.durationMs)
  }else if(a.action==='bind'&&a.points){
    if(a.offsetMs!==undefined) throw Error('Use either explicit points or offsetMs to bind')
    points=normalize(rows,a.points,'manual',record.durationMs)
  }else{
    const offset=a.offsetMs??(a.action==='rebuild'&&binding?.points[0].beat===0?binding.points[0].timeMs:undefined)
    points=normalize(rows,projected(rows,offset),'score',record.durationMs)
  }
  const update=bindingFor(record,src.bytes,rows,points)
  return {result:answer({...ctx,points,summary:summary(update)},a),update}
}
