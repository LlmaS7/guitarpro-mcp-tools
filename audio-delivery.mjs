// One instance per stdio connection. Keep only exact PCM16 snapshots in
// memory. A replay is independent of subsequent edits or cache eviction on disk.
import {createHash,randomUUID} from 'node:crypto'
import {makePreview} from './preview-audio.mjs'

const audioTools=new Set(['gp_listen','gp_ab_compare','gp_audition','gp_variation_test'])
const size64=n=>4*Math.ceil(n/3)
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')

export function deliveryPlan(name,args){
  if(!audioTools.has(name)&&!(name==='gp_reference'&&args.action==='listen')){
    if(name==='gp_reference'&&(args.audioProfile!==undefined||args.forceAudio))
      throw Error('Audio delivery options require action: listen')
    return
  }
  const analysis=args.audio===false||args.audioProfile==='analysis'
  if(analysis&&args.forceAudio) throw Error('forceAudio requires audio. Remove audio:false or choose an audible profile.')
  // Explicit audio:true with no profile is the 2.0 contract: always send all takes.
  return {profile:analysis?'analysis':args.audioProfile??'original',
    force:args.forceAudio===true||(args.audio===true&&!args.audioProfile)}
}

function copies(buffers,profile){
  if(profile==='original') return {audio:buffers,profile}
  const results=[]
  for(const bytes of buffers){
    const next=makePreview(bytes,profile)
    // Never compare different preview formats or drop only one half of A/B.
    if(next.reason) return {audio:buffers,profile:'original',reason:next.reason}
    if(results.length&&results[0].readUInt32LE(24)!==next.bytes.readUInt32LE(24))
      return {audio:buffers,profile:'original',reason:'sample-rate-mismatch'}
    results.push(next.bytes)
  }
  return {audio:results,profile}
}

export function audioSession({maxBytes=48*1024**2,maxClips=128,maxWorkspaces=8}={}){
  const pool=new Map(),workspaces=new Map()
  let allocated=0
  function remove(clip){
    pool.delete(clip.id)
    allocated-=clip.bytes.length
    clip.owner.entries.delete(clip.key)
  }
  function scope(base){
    let owner=workspaces.get(base)
    if(!owner){
      if(workspaces.size>=maxWorkspaces){
        const [old,state]=workspaces.entries().next().value
        for(const clip of state.entries.values()) remove(clip)
        workspaces.delete(old)
      }
      owner={entries:new Map(),stats:{analysisRequests:0,requestedClips:0,sentClips:0,
        duplicateClipsSkipped:0,replays:0,fallbackBatches:0,originalBase64Bytes:0,sentBase64Bytes:0}}
    }
    workspaces.delete(base)
    workspaces.set(base,owner)
    return owner
  }
  function remember(owner,bytes){
    const key=digest(bytes)
    let clip=owner.entries.get(key)
    if(!clip){
      clip={owner,key,id:randomUUID(),bytes,delivered:new Set()}
      owner.entries.set(key,clip)
      allocated+=bytes.length
    }
    pool.delete(clip.id)
    pool.set(clip.id,clip)
    while(allocated>maxBytes||pool.size>maxClips) remove(pool.values().next().value)
    return clip
  }
  function send(owner,buffers,plan){
    const {stats}=owner
    const {audio,profile,reason}=copies(buffers,plan.profile)
    const entries=buffers.map(bytes=>remember(owner,bytes))
    const known=entries.map(clip=>clip.delivered.has(profile))
    const sent=plan.force||!known.every(Boolean)
    const originalBase64Bytes=buffers.reduce((n,b)=>n+size64(b.length),0)
    const payload=sent?audio.map(b=>b.toString('base64')):[]
    const base64Bytes=payload.reduce((n,b)=>n+b.length,0)
    const clips=entries.map((clip,i)=>{
      if(sent) clip.delivered.add(profile)
      return {clipId:clip.id,alreadySent:known[i],sampleRate:audio[i].readUInt32LE(24),
        channels:audio[i].readUInt16LE(22),audioIndex:sent?i+1:null}
    })
    stats.originalBase64Bytes+=originalBase64Bytes
    stats.sentBase64Bytes+=base64Bytes
    stats.requestedClips+=clips.length
    if(reason) stats.fallbackBatches++
    if(sent) stats.sentClips+=clips.length
    else stats.duplicateClipsSkipped+=clips.length
    return {audio:sent?payload:undefined,audioDelivery:{requestedProfile:plan.profile,profile,reason,sent,
      clips,originalBase64Bytes,base64Bytes,
      hint:sent?undefined:'Already delivered. Use gp_replay with clipId for the PCM16 snapshot or repeat with forceAudio:true.'}}
  }
  return {
    finish(base,result,plan){
      if(!plan||result.dryRun) return result
      const owner=scope(base)
      if(plan.profile==='analysis'){
        owner.stats.analysisRequests++
        return {...result,audio:undefined,audioDelivery:{profile:'analysis',sent:false,base64Bytes:0}}
      }
      const encoded=Array.isArray(result.audio)?result.audio:[result.audio]
      const buffers=encoded.map(value=>Buffer.from(value,'base64'))
      return {...result,...send(owner,buffers,plan)}
    },
    replay(base,{clipId,audioProfile='original'}){
      const clip=pool.get(clipId)
      if(!clip||workspaces.get(base)!==clip.owner)
        throw Error('Unknown or expired clipId in this workspace. Repeat the source request with forceAudio:true.')
      const result=send(clip.owner,[clip.bytes],{profile:audioProfile,force:true})
      clip.owner.stats.replays++
      return {snapshot:true,sourcePcmSha256:clip.key,...result}
    },
    status(base){
      const {entries,stats}=scope(base)
      const savedBase64Bytes=stats.originalBase64Bytes-stats.sentBase64Bytes
      return {scope:'stdio-session/workspace',...stats,savedBase64Bytes,
        replayClips:entries.size,replayBytes:[...entries.values()].reduce((n,c)=>n+c.bytes.length,0),
        sessionLimitBytes:maxBytes,sessionLimitClips:maxClips,
        note:'Base64 payload only. Excludes analysis-only requests, JSON, disk caches and host session copies.'}
    }
  }
}
