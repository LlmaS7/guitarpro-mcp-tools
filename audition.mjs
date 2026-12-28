import path from 'node:path'
import {analyzeWav,analyzeFile} from './wav.mjs'
import {renderer,hash,wavPath,prepareNative,auditionKeys} from './render.mjs'
import {preview} from './preview.mjs'
import {load} from './score.mjs'
import {modePolicy} from './jobs.mjs'
import {desktopProbe} from './desktop.mjs'

import {timeline,playbackRange} from './timing.mjs'
import {referenceContext,excerpt} from './reference.mjs'
export {timeline,excerpt}

// null = no reference. An empty map still requires a score-only cache, even
// for a disabled track or a recording without usable synchronization data.
export function referenceAnchors(bytes,io){
  const meta=JSON.parse(excerpt([bytes],{probe:true},io))
  return meta.points??(meta.repeated?[]:null)
}

function windowInfo(row){
  const {ref,rangeIndex,from,to,startMs:scoreStartMs,durationMs:scoreDurationMs,ctx,bounds}=row
  const {start,end}=bounds
  const left=start.timeMs,right=end.timeMs
  const known=left!==null&&right!==null&&right>left
  const status=ctx.summary.status==='none'?'none':!known?'unknown':
    [start.source,end.source].includes('interpolated')?'interpolated':
    [start.source,end.source].includes('score')?'projected':'exact'
  const reference={status,startMs:known?left:null,endMs:known?right:null,
    durationMs:known?Number((right-left).toFixed(6)):null,
    aligned:false,mixed:false}
  return {ref,rangeIndex,startBar:start.bar,occurrence:start.occurrence,playbackBar:start.playbackBar,
    count:to-from,timeBasis:'score',scoreStartMs,scoreDurationMs,reference,
    ...(row.src.reference?{referenceBinding:ctx.summary}:{})}
}

// Matches are descriptive only. Do not time-stretch or normalize away mix changes.
function compare(left,right){
  const delta=(a,b)=>a===null||b===null?null:Number((b-a).toFixed(2))
  const a=left.candidates.map(x=>x.ms-left.startMs)
  const b=right.candidates.map(x=>x.ms-right.startMs)
  const lags=[]
  let j=0
  for(const ms of a){
    while(j<b.length&&b[j]<ms-80) j++
    if(j===b.length||b[j]>ms+80) continue
    if(j+1<b.length&&Math.abs(b[j+1]-ms)<Math.abs(b[j]-ms)) j++
    lags.push(b[j++]-ms)
  }
  const sorted=lags.toSorted((a,b)=>a-b)
  return {rmsDeltaDb:delta(left.rmsDbFS,right.rmsDbFS),peakDeltaDb:delta(left.peakDbFS,right.peakDbFS),
    matchedRises:lags.length,medianRiseLagMs:lags.length?sorted[Math.floor(sorted.length/2)]:null,
    riseLagMs:lags.slice(0,32)}
}

function response(clips,includeAudio,width=clips.length){
  const audio=includeAudio?clips.map(c=>c.audio):undefined
  const versusFirst=[]
  for(let i=0;i<clips.length;i+=width){
    for(const c of clips.slice(i+1,i+width)){
      const diff=compare(clips[i],c)
      if(width!==clips.length) Object.assign(diff,{rangeIndex:i/width,ref:c.ref,baseline:clips[i].ref})
      versusFirst.push(diff)
    }
  }
  for(const clip of clips){
    delete clip.audio
    delete clip.note
    clip.candidates=clip.candidates.slice(0,32)
  }
  return {clips,versusFirst,audio,
    note:'Original levels, no time alignment. Deltas are B minus A. Energy rises within 80 ms, 10 ms resolution; not inferred beats.'}
}

export function compareAudio(a,io){
  const signal=a.audioProfile==='analysis'?'review':false
  const clips=[a.left,a.right].map(item=>{
    const measured=analyzeFile(wavPath(item,io),{startMs:item.startMs,durationMs:a.durationMs},a.audio,{signal})
    return {...item,...(signal?io.reviewWindow(measured):measured)}
  })
  return response(clips,a.audio)
}

export function audition(a,io){
  if(a.timeBasis!==undefined&&a.timeBasis!=='score')
    throw Error('Only score time is supported. Reference playback and time stretching are unavailable.')
  const {mode,track,cache,dryRun}=a
  const r=renderer(mode,io)
  const decode=io.loadGp||load
  const ranges=a.ranges||[a]
  if(ranges.length*a.refs.length>16) throw Error('At most 16 range/score pairs')
  const sources=new Map()
  const plans=[]
  const rows=ranges.flatMap((range,rangeIndex)=>{
    const {count=1,preRollBars=a.preRollBars??1}=range
    const group=a.refs.map(ref=>{
      if(!sources.has(ref)){
        const src=io.source(ref)
        if(!/\.gp$/i.test(src.path)) throw Error('Auditions require .gp files or output IDs')
        const ctx=referenceContext(src,io,true)
        const grid=ctx.rows.map(row=>row.scoreMs)
        grid.push(grid.at(-1)+ctx.rows.at(-1).durationMs)
        const scoreSha256=hash(src.bytes)
        const keys=auditionKeys(r,scoreSha256,track,ctx.isolated)
        sources.set(ref,{src,grid,scoreSha256,ctx,keys})
      }
      const data=sources.get(ref)
      const {src,grid}=data
      const bounds=playbackRange(data.ctx,range)
      const {from,to,durationMs}=bounds
      const start=Math.max(0,from-preRollBars)
      if(to>=grid.length||track>src.score.tracks.length) throw Error('Bar or track outside score')
      if(durationMs<50||durationMs>10000) throw Error('Select 50 ms to 10 seconds per take. Adjust count.')
      return {ref,...data,rangeIndex,from,to,start,bounds,startMs:Math.round(grid[from]),durationMs}
    })
    const postRollBars=group.every(row=>row.to+1<row.grid.length)?1:0
    plans.push({startBar:group[0].bounds.start.bar,count,preRollBars:group[0].from-group[0].start,postRollBars})
    return group.map(row=>({...row,end:row.to+postRollBars}))
  })
  if(a.audio&&rows.reduce((s,row)=>s+row.durationMs,0)>40000)
    throw Error('Limit embedded audio to 40 seconds or set audio:false')
  const pending=new Map()
  const fullHits=new Map()
  const lookup=k=>cache!=='refresh'&&r.lookup(k)
  for(const row of rows){
    const {src,scoreSha256,grid,startMs,durationMs,from,to,start,end,ctx,keys}=row
    const params={start,end,track}
    const count=to-from
    if(!ctx.isolated&&!fullHits.has(scoreSha256)) fullHits.set(scoreSha256,lookup(r.key('full',scoreSha256,track)))
    const full=fullHits.get(scoreSha256)
    if(full && Math.abs(full.info.durationMs-grid.at(-1))<=50){
      row.result={...full,offset:startMs,origin:'full'}
      continue
    }
    row.group=keys.group
    if(cache!=='refresh'){
      for(const x of r.ranges(row.group)){
        if(x.from<0||x.from>from||x.to<to||x.to>=grid.length||x.start>start||x.end<end||
           x.start<0||x.start>x.from||x.end<x.to||x.end>=grid.length) continue
        const span=r.lookup(x.key)
        if(!span||Math.abs(span.info.durationMs-(grid[x.to]-grid[x.from]))>1) continue
        if(ctx.isolated){
          // An index is only a hint. Verify even a valid full WAV cannot be
          // substituted for a larger score-only span via a stale index.
          const part=excerpt([src.bytes],{start:x.start,end:x.end,track},io)
          if(keys.key(part,x.from-x.start,x.to-x.from)!==x.key) continue
        }
        row.result={...span,offset:Math.round(grid[from]-grid[x.from]),origin:'excerpt'}
        break
      }
      if(row.result) continue
    }
    const part=excerpt([src.bytes],params,io)
    const key=keys.key(part,from-start,count)
    const hit=lookup(key)
    if(hit){
      row.key=key
      row.result={...hit,offset:0,origin:'excerpt'}
      continue
    }
    row.key=key
    if(!pending.has(key)){
      pending.set(key,{key,part,bars:end-start,tracks:track?1:src.score.tracks.length,durationMs,skip:grid[from]-grid[start],span:grid[end]-grid[start]})
    }
  }
  const jobs=[...pending.values()]
  const meta={mode,source:r.source,nativeRse:r.nativeRse,track,...(a.ranges?{ranges:plans}:plans[0]),
    cacheHits:rows.filter(x=>x.result).length,uniqueMisses:jobs.length}
  if(jobs.length&&cache==='only'&&!dryRun) throw Error('Audition cache miss. No render started.')
  let batch
  if(mode==='gp8'&&jobs.length){
    batch=jobs.length===1?jobs[0].part:excerpt(jobs.map(job=>job.part),{start:0,ends:jobs.map(j=>j.bars)},io)
    const prepared=prepareNative(batch,io)
    batch=prepared.bytes
    Object.assign(meta,prepared.info)
    const score=decode(batch)
    const expectedBars=jobs.reduce((n,j)=>n+j.bars,0)+jobs.length-1
    if(score.masterBars.length!==expectedBars || score.tracks.length!==jobs.reduce((n,j)=>n+j.tracks,0))
      throw Error('Invalid native batch layout')
    const planned=jobs.reduce((n,j)=>n+j.span,0)+2000*(jobs.length-1)
    if(Math.abs(timeline(score).at(-1)-planned)>2) throw Error('Unexpected batch tempo or duration')
    if(planned>180000) throw Error('Batch over 180 seconds. Reduce the pre-roll or number of takes.')
  }
  const offline=modePolicy()==='offline'||a.desktopMode==='offline'
  if(dryRun) return {...meta,dryRun:true,windows:rows.map(windowInfo),
    wouldLaunch:!offline&&!!batch&&cache!=='only',cacheOnlyMiss:!!jobs.length&&cache==='only',
    desktop:!offline&&batch&&cache!=='only'?desktopProbe(r.exe):undefined}
  function cut(native){
    let offset=0
    const total=jobs.reduce((n,j)=>n+j.span,0)+2000*(jobs.length-1)
    // Validate all cuts before committing any. Keep batch WAVs private and transient.
    for(const job of jobs){
      const bytes=native||preview(decode(job.part)).bytes
      const t=analyzeWav(bytes,{startMs:Math.round(offset+job.skip),durationMs:job.durationMs},true)
      if(Math.abs(t.totalMs-(native?total:job.span))>50 || t.endMs-t.startMs<job.durationMs-15)
        throw Error('Rendered duration differs from the score. Use gp_render + gp_listen.')
      job.bytes=Buffer.from(t.audio,'base64')
      if(native) offset+=job.span+2000
    }
    for(const job of jobs){
      const info=r.publish(job.key,job.bytes,{durationMs:job.durationMs,batched:!!native&&jobs.length>1})
      job.result={bytes:job.bytes,info,offset:0,origin:'excerpt'}
    }
    return {}
  }
  const details=batch?r.native(batch,a,'audition',cut):jobs.length?cut(null):{}
  for(const row of rows){
    const {from,to,start,end}=row
    // Even cache-only hits must register a new owner, or manual cleanup
    // of the original score could remove another version's shared clip.
    if(row.key) r.remember(row.group,{from,to,start,end,key:row.key})
  }
  const signal=a.audioProfile==='analysis'?'review':false
  const clips=rows.map(row=>{
    const {bytes,info,offset,origin}=row.result||pending.get(row.key).result
    const measured=analyzeWav(bytes,{startMs:offset,durationMs:row.durationMs},a.audio,signal)
    return {...windowInfo(row),scoreSha256:row.scoreSha256,cacheHit:info.cacheHit,
      origin,file:path.basename(info.file),batched:!!info.batched,
      ...(signal?io.reviewWindow(measured):measured)}
  })
  return {...meta,nativeExports:batch?1:0,...details,...response(clips,a.audio,a.refs.length),
    scope:'Quick review. Excerpts have limited effect history; use gp_render on the final full score for sign-off.'}
}
