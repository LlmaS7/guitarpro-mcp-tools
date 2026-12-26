import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {analyzeWav,analyzeFile} from './wav.mjs'
import {renderer,hash,wavPath,prepareNative} from './render.mjs'
import {preview} from './preview.mjs'
import {load} from './score.mjs'
import {modePolicy} from './jobs.mjs'
import {desktopProbe} from './desktop.mjs'

import {timeline} from './timing.mjs'
export {timeline}

export function excerpt(scores,params,io){
  const request=Buffer.from(JSON.stringify({...params,sizes:scores.map(x=>x.length)})+'\n')
  const p=spawnSync(io.python,['-I','-B','-c',
    'import sys,runpy;sys.path.insert(0,sys.argv[1]);runpy.run_module("excerpt",run_name="__main__")',import.meta.dirname],
    {input:Buffer.concat([request,...scores]),windowsHide:true,timeout:12000,maxBuffer:16*1024**2})
  if(p.error) throw p.error
  if(p.status!==0) throw Error('Audition: '+p.stderr.toString().slice(-550))
  return p.stdout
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
  const clips=[a.left,a.right].map(item=>{
    return {...item,...analyzeFile(wavPath(item,io),{startMs:item.startMs,durationMs:a.durationMs},a.audio)}
  })
  return response(clips,a.audio)
}

export function audition(a,io){
  const {mode,track,cache,dryRun}=a
  const r=renderer(mode,io)
  const decode=io.loadGp||load
  const ranges=a.ranges||[a]
  if(ranges.length*a.refs.length>16) throw Error('At most 16 range/score pairs')
  const sources=new Map()
  const plans=[]
  const rows=ranges.flatMap(({startBar,count=1,preRollBars=a.preRollBars??1},rangeIndex)=>{
    const from=startBar-1,to=from+count
    const start=Math.max(0,from-preRollBars)
    const group=a.refs.map(ref=>{
      if(!sources.has(ref)){
        const src=io.source(ref)
        if(!/\.gp$/i.test(src.path)) throw Error('Auditions require .gp files or output IDs')
        sources.set(ref,{src,grid:timeline(src.score),scoreSha256:hash(src.bytes)})
      }
      const data=sources.get(ref)
      const {src,grid}=data
      if(to>=grid.length||track>src.score.tracks.length) throw Error('Bar or track outside score')
      const durationMs=Math.round(grid[to]-grid[from])
      if(durationMs<50||durationMs>10000) throw Error('Select 50 ms to 10 seconds per take. Adjust count.')
      return {ref,...data,rangeIndex,from,to,start,startMs:Math.round(grid[from]),durationMs}
    })
    const end=Math.min(to+1,...group.map(row=>row.grid.length-1))
    plans.push({startBar,count,preRollBars:from-start,postRollBars:end-to})
    return group.map(row=>({...row,end}))
  })
  if(a.audio&&rows.reduce((s,row)=>s+row.durationMs,0)>40000)
    throw Error('Limit embedded audio to 40 seconds or set audio:false')
  const pending=new Map()
  const fullHits=new Map()
  const lookup=k=>cache!=='refresh'&&r.lookup(k)
  for(const row of rows){
    const {src,scoreSha256,grid,startMs,durationMs,from,to,start,end}=row
    const params={start,end,track}
    const count=to-from
    if(!fullHits.has(scoreSha256)) fullHits.set(scoreSha256,lookup(r.key('full',scoreSha256,track)))
    const full=fullHits.get(scoreSha256)
    if(full && Math.abs(full.info.durationMs-grid.at(-1))<=50){
      row.result={...full,offset:startMs,origin:'full'}
      continue
    }
    row.group=r.key('ranges-v1',scoreSha256,track)
    if(cache!=='refresh'){
      for(const x of r.ranges(row.group)){
        if(x.from<0||x.from>from||x.to<to||x.to>=grid.length||x.start>start||x.end<end) continue
        const span=r.lookup(x.key)
        if(!span||Math.abs(span.info.durationMs-(grid[x.to]-grid[x.from]))>1) continue
        row.result={...span,offset:Math.round(grid[from]-grid[x.from]),origin:'excerpt'}
        break
      }
      if(row.result) continue
    }
    const part=excerpt([src.bytes],params,io)
    const key=r.key(['excerpt-v1',from-start,count],hash(part),track)
    const hit=lookup(key)
    if(hit){
      row.key=key
      row.result={...hit,offset:0,origin:'excerpt'}
      continue
    }
    row.key=key
    if(!pending.has(key)){
      pending.set(key,{key,part,bars:end-start,durationMs,skip:grid[from]-grid[start],span:grid[end]-grid[start]})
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
    if(score.masterBars.length!==expectedBars || score.tracks.length!==jobs.reduce((n,j)=>n+load(j.part).tracks.length,0))
      throw Error('Invalid native batch layout')
    const planned=jobs.reduce((n,j)=>n+j.span,0)+2000*(jobs.length-1)
    if(Math.abs(timeline(score).at(-1)-planned)>2) throw Error('Unexpected batch tempo or duration')
    if(planned>180000) throw Error('Batch over 180 seconds. Reduce the pre-roll or number of takes.')
  }
  const offline=modePolicy()==='offline'||a.desktopMode==='offline'
  if(dryRun) return {...meta,dryRun:true,wouldLaunch:!offline&&!!batch&&cache!=='only',cacheOnlyMiss:!!jobs.length&&cache==='only',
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
  const clips=rows.map(row=>{
    const {bytes,info,offset,origin}=row.result||pending.get(row.key).result
    return {ref:row.ref,rangeIndex:row.rangeIndex,startBar:row.from+1,count:row.to-row.from,scoreSha256:row.scoreSha256,scoreStartMs:row.startMs,cacheHit:info.cacheHit,
      origin,file:path.basename(info.file),batched:!!info.batched,
      ...analyzeWav(bytes,{startMs:offset,durationMs:row.durationMs},a.audio)}
  })
  return {...meta,nativeExports:batch?1:0,...details,...response(clips,a.audio,a.refs.length),
    scope:'Quick review. Excerpts have limited effect history; use gp_render on the final full score for sign-off.'}
}
