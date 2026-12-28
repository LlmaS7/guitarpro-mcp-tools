import fs from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {referenceContext} from './reference.mjs'
import {confined} from './workspace.mjs'
import {hash} from './render.mjs'
import {detail,summary} from './score.mjs'

const limit=16*1024**2
export function backing(src,a,io){
  if(!/\.gp$/i.test(src.path)) throw Error('Native backing requires .gp')
  const inspect=bytes=>JSON.parse(io.gpif(bytes,{backing:{action:'inspect',scoreSize:bytes.length}}))
  const originalSha256=hash(src.bytes)
  const before=inspect(src.bytes)
  if(a.action==='inspect') return {result:{backing:before,sha256:originalSha256}}
  if(originalSha256!==a.expectedSha256) throw Error('Matching expectedSha256 required for a backing change')
  const req={action:a.action,scoreSize:src.bytes.length}
  let input=src.bytes,expected
  if(a.action==='embed'){
    if(before.present||before.syncPoints) throw Error('Detach existing backing and sync points first')
    const {binding,points,rows,summary:link}=referenceContext(src,io)
    if(!binding) throw Error(link.reason??'Link an inbox WAV with gp_reference before embedding')
    if(points[0]?.beat!==0) throw Error('Provide an anchor at the start of the score')
    const estimatedBytes=fs.statSync(confined(io.inbox,binding.file)).size+src.bytes.length
    if(estimatedBytes>limit) throw Error('Estimated '+estimatedBytes+' bytes exceeds 16 MiB. Keep the external reference.')
    const media=io.read(io.inbox,binding.file)
    expected=hash(media)
    if(expected!==binding.sha256) throw Error('Recording changed during embedding')
    input=Buffer.concat([src.bytes,media])
    Object.assign(req,{file:binding.file,points,bpm:rows[0].bpm})
  }
  const bytes=io.gpif(input,{backing:req})
  const score=io.loadGp(bytes),after=inspect(bytes)
  if(a.action==='embed'){
    if(after.sha256!==expected||after.syncPoints!==req.points.length) throw Error('Backing asset mismatch')
    const {points}=referenceContext({score,bytes},io)
    if(points.length!==req.points.length||points.some((p,i)=>{
      const t=req.points[i]
      return p.bar!==t.bar||p.occurrence!==t.occurrence||p.playbackBar!==t.playbackBar||
        Math.abs(p.beat-t.beat)>1e-6||Math.abs(p.timeMs-t.timeMs)>.024
    })) throw Error('Native synchronization changed on readback')
  }else if(after.present||after.syncPoints) throw Error('Incomplete detach')
  const music=s=>[summary(s),detail(s,1,s.masterBars.length,undefined,true)]
  if(!isDeepStrictEqual(music(src.score),music(score))) throw Error('Backing change altered notation')
  return {bytes,score,result:{originalSha256,before,backing:after,estimatedBytes:bytes.length}}
}
