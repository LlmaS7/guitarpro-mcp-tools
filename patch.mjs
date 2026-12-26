import {isDeepStrictEqual} from 'node:util'
import {detail,summary} from './score.mjs'
import {differences} from './techniques.mjs'
import {hash,wavPath} from './render.mjs'
import {pitchRanking} from './audio-compare.mjs'
import {analyzeFile} from './wav.mjs'
import {timeline} from './timing.mjs'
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
  return {score,bytes,changes:{...differences(before,after),changedBars,automations,originalSha256:hash(src.bytes)}}
}

export function variants(src,a,io){
  validateSource(src,a.expectedSha256)
  const choices=new Map()
  for(const v of a.variants){
    if(choices.has(v.name)) throw Error('Use unique variant names')
    const variant=v.edits?patchScore(src,v,io):src
    const bytes=v.mix?io.gpif(variant.bytes,{mix:v.mix}):variant.bytes
    choices.set(v.name,{bytes,score:v.mix?io.loadGp(bytes):variant.score,path:src.path})
  }
  const ranges=a.ranges||[a]
  if(a.references&&a.references.length!==ranges.length) throw Error('Provide one reference WAV offset per range')
  const references=a.references?.map((side,i)=>{
    const {startBar,count}=ranges[i]
    const length=Math.min(...[...choices.values()].map(v=>{
      const grid=timeline(v.score)
      return Math.round(grid[startBar-1+count]-grid[startBar-1])
    }))
    if(!Number.isInteger(length)||length<100||length>10000) throw Error('Ranking requires a 100–10000 ms range')
    const ref=analyzeFile(wavPath(side,io),{startMs:side.startMs,durationMs:length},false,{signal:true})
    if(ref.endMs-ref.startMs<length-2) throw Error('Reference WAV too short for ranking')
    return ref
  })
  const result=audition({...a,refs:[...choices.keys()]},{...io,source:ref=>choices.get(ref)})
  const fingerprints=[...choices].map(([name,choice])=>({name,sha256:hash(choice.bytes)}))
  const ranking=result.clips&&references?.map((ref,i)=>pitchRanking(result.clips.filter(c=>c.rangeIndex===i),ref,io))
  return {...result,variants:fingerprints,originalSha256:hash(src.bytes),ranking}
}
