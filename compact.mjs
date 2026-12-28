import {isDeepStrictEqual} from 'node:util'
import {summary,detail} from './score.mjs'
import {hash} from './render.mjs'

export function compact(src,edit,a,io){
  if(!/\.gp$/i.test(src.path)) throw Error('GPIF analysis requires a native .gp')
  if((a.expectedSha256||!a.dryRun)&&hash(src.bytes)!==a.expectedSha256)
    throw Error('Matching expectedSha256 required for compaction')
  const trusted=src.manifest?.origin==='compiled-v1'
  let parent=edit?src.bytes:null
  const current=edit??src
  const {patch,parent:ref,originalSha256}=src.manifest??{}
  if(!edit&&trusted&&patch&&/^[a-f0-9-]{36}$/.test(ref)){
    const before=io.source(ref,true)
    if(before.manifest?.origin!=='compiled-v1'||hash(before.bytes)!==originalSha256)
      throw Error('Unverified edit baseline')
    parent=before.bytes
  }
  const buffer=io.gpif(parent?Buffer.concat([parent,current.bytes]):current.bytes,
    {compaction:{trusted,parentSize:parent?.length??0}})
  const end=buffer.indexOf(10)
  if(end<=0||end>256*1024) throw Error('Invalid compaction report')
  const compaction=JSON.parse(buffer.subarray(0,end))
  if(!compaction.eligible){
    if(edit&&compaction.reasons.some(x=>/dangling|duplicate|ambiguous|overlapping|invalid definition/.test(x)))
      throw Error('Cannot verify edit: '+compaction.reasons.join(', '))
    return {candidate:edit,compaction}
  }
  const bytes=buffer.subarray(end+1)
  const score=io.loadGp(bytes)
  const music=s=>[summary(s),detail(s,1,s.masterBars.length,undefined,true)]
  if(!isDeepStrictEqual(music(current.score??io.loadGp(current.bytes)),music(score)))
    throw Error('Compaction changed the score')
  return {candidate:{score,bytes},compaction}
}
