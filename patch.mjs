import {isDeepStrictEqual} from 'node:util'
import {detail,summary} from './score.mjs'
import {differences,verifyNamedEdits} from './techniques.mjs'
import {collisionChanges} from './collisions.mjs'
import {hash,wavPath} from './render.mjs'
import {pitchRanking} from './audio-compare.mjs'
import {analyzeFile} from './wav.mjs'
import {playbackRange,mappedPoint,coordinate} from './timing.mjs'
import {referenceContext} from './reference.mjs'
import {audition} from './audition.mjs'

function rows(score){
  return detail(score,1,score.masterBars.length,undefined,true)
}

function validateSource(src,expected){
  if(!src.path.toLowerCase().endsWith('.gp')) throw Error('Patch requires a .gp file')
  if(expected&&expected!==hash(src.bytes)) throw Error('Source SHA-256 does not match expectedSha256')
}

export function patchScore(src,a,io){
  validateSource(src,a.expectedSha256)
  const bytes=io.gpif(src.bytes,{patch:a.edits})
  const score=io.loadGp(bytes)
  verifyNamedEdits(score,a.edits)
  const before=rows(src.score),after=rows(score)
  const key=(bar,{track,voice,staff})=>[bar,track,staff??1,voice??1].join('/')
  const allowed=new Set(a.edits.filter(e=>e.op!=='setAutomation').map(e=>key(e.bar,e)))
  const tempo=new Set(a.edits.filter(e=>e.op==='setAutomation'&&e.type==='Tempo').map(e=>e.bar))
  const info=summary(src.score),next=summary(score)
  if(tempo.size) info.bpm=next.bpm
  if(!isDeepStrictEqual(info,next)) throw Error('Unexpected change to track settings or score structure')
  const changedBars=[]
  for(const [i,left] of before.entries()){
    const right=after[i]
    if(!isDeepStrictEqual(left,right)) changedBars.push(i+1)
    const untouched=bar=>bar.voices.filter(v=>!allowed.has(key(i+1,v)))
    if(!isDeepStrictEqual(left.meter,right.meter)||
       (!tempo.has(i+1)&&!isDeepStrictEqual(left.tempo,right.tempo))||
       !isDeepStrictEqual(untouched(left),untouched(right)))
      throw Error('Patch affected another bar or voice at bar '+(i+1)+'. Check linked notes.')
    for(const voice of right.voices){
      if(!allowed.has(key(i+1,voice))) continue
      for(const beat of voice.beats){
        const used=new Set()
        for(const n of beat.notes){
          if(n.midi<0||n.midi>127||n.string&&used.has(n.string)) throw Error('Invalid pitch or doubled string')
          used.add(n.string)
        }
      }
    }
  }
  const automations=a.edits.filter(e=>e.op==='setAutomation')
  if(!changedBars.length&&!automations.length) throw Error('No visible notation changes after GPIF readback')
  const stringCollisions=collisionChanges(src.score,score,a.edits)
  return {score,bytes,changes:{...differences(before,after),changedBars,automations,stringCollisions,originalSha256:hash(src.bytes)}}
}

export function variants(src,a,io){
  validateSource(src,a.expectedSha256)
  const choices=new Map()
  for(const v of a.variants){
    if(choices.has(v.name)) throw Error('Use unique variant names')
    const variant=v.edits?patchScore(src,v,io):src
    const bytes=v.mix?io.gpif(variant.bytes,{mix:v.mix}):variant.bytes
    const reference=src.reference&&{...src.reference,scoreSha256:hash(bytes)}
    choices.set(v.name,{bytes,score:v.mix?io.loadGp(bytes):variant.score,path:src.path,reference})
  }
  const ranges=a.ranges||[a]
  if(a.rankReference&&a.references) throw Error('Choose either rankReference or manually aligned WAVs')
  if(a.references&&a.references.length!==ranges.length) throw Error('Provide one reference WAV offset per range')
  // A manually aligned WAV is independent of any embedded recording. When
  // the caller supplies the recording itself, verify both sync boundaries
  // before cutting a score-length window. Disabled tracks count as well.
  const members=a.references&&new Set(Object.values(JSON.parse(io.gpif(src.bytes,{fingerprints:true})).otherMembers))
  const contexts=(a.references||a.rankReference)&&[...choices.values()].map(v=>referenceContext(v,io,true))
  const references=contexts&&ranges.map((range,i)=>{
    const windows=contexts.map(ctx=>playbackRange(ctx,range))
    const {start,end,durationMs:length}=windows[0]
    if(!Number.isInteger(length)||length<100||length>10000) throw Error('Ranking requires a 100–10000 ms range')
    if(windows.some(w=>w.durationMs!==length||w.start.playbackBar!==start.playbackBar||
       w.start.occurrence!==start.occurrence||w.start.bar!==start.bar))
      throw Error('Ranking requires equal score durations and matching playback positions. Supply aligned variants.')
    let side=a.references?.[i]
    const binding=contexts[0].binding
    if(a.rankReference){
      if(!binding||contexts.some(c=>c.binding?.mappingVersion!==binding.mappingVersion))
        throw Error('Ranking requires the same verified external reference mapping for every take')
      if(start.timeMs===null||end.timeMs===null||start.timeMs<0)
        throw Error('Reference window is uncovered or begins before the recording')
      side={file:binding.file,folder:'inbox',startMs:Math.round(start.timeMs)}
    }
    const ref=analyzeFile(wavPath(side,io),{startMs:side.startMs,durationMs:length},false,{signal:true})
    if(ref.endMs-ref.startMs<length-2) throw Error('Reference WAV too short for ranking')
    if(a.rankReference&&ref.sha256!==binding.sha256) throw Error('Reference recording changed')
    if(members?.has(ref.sha256)||src.reference?.sha256===ref.sha256){
      for(const [j,w] of windows.entries()){
        const ctx=contexts[j]
        const markers=ctx.points.filter(p=>p.beat>w.start.beat&&p.beat<w.end.beat)
        // Equal endpoints can hide a tempo change between sparse anchors.
        const bars=ctx.rows.slice(w.from+1,w.to).map(r=>mappedPoint(ctx,coordinate(ctx.rows,r)))
        if([w.start,...markers,...bars,w.end].some(p=>p.timeMs===null||
          Math.abs((p.timeMs-ref.startMs)-(p.scoreMs-w.start.scoreMs))>1))
          throw Error('Reference timing differs or is unknown. Supply a separately aligned WAV for ranking.')
      }
    }
    ref.mappingVersion=binding?.mappingVersion
    ref.playbackBar=start.playbackBar
    return ref
  })
  const result=audition({...a,refs:[...choices.keys()]},{...io,source:ref=>choices.get(ref)})
  const fingerprints=[...choices].map(([name,choice])=>({name,sha256:hash(choice.bytes)}))
  const ranking=result.clips&&references?.map((ref,i)=>{
    const clips=result.clips.filter(c=>c.rangeIndex===i)
    if(clips.some(c=>Math.abs((c.endMs-c.startMs)-(ref.endMs-ref.startMs))>2))
      throw Error('Rendered and reference windows differ in length. Supply equal aligned windows for ranking.')
    const comparisonKey=hash(JSON.stringify([ref.sha256,ref.mappingVersion,ref.playbackBar,ref.startMs,ref.endMs,
      clips.map(c=>[c.scoreSha256,c.startMs,c.endMs,c.file])]))
    return {...pitchRanking(clips,ref,io),alignment:a.rankReference?'reference-map':'caller-supplied',
      comparisonKey,playbackBar:ref.playbackBar,mappingVersion:ref.mappingVersion}
  })
  return {...result,variants:fingerprints,originalSha256:hash(src.bytes),ranking}
}
