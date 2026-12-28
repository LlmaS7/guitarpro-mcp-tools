import {z} from 'zod'
import {beat} from './patch-schema.mjs'
import {isDeepStrictEqual} from 'node:util'
import {detail,summary} from './score.mjs'
import {differences} from './techniques.mjs'
import {collisionChanges} from './collisions.mjs'
import {review} from './review.mjs'
import {hash} from './render.mjs'
import {writtenTicks} from './timing.mjs'

const index=z.int().min(1).max(65535)
export const voiceSettings={
  mode:z.enum(['draft','final']).default('final').describe('Draft permits missing time and reports issues. Final checks all voices before saving.'),
  parts:z.array(z.strictObject({
    op:z.enum(['create','replace','append','clear']),track:index,staff:index.default(1),bar:index,voice:index.max(4),
    beats:z.array(beat).min(1).max(128).optional(),fillRests:z.boolean().optional()
  })).min(1).max(64).describe('One operation per 1-based address. Use notes:[] for rests, ticks (960 per quarter) or duration. Clear omits beats. Only explicit replace overwrites an active voice.')
}

const key=({track,staff,bar,voice})=>[track,staff,bar,voice].join('/')
const address=p=>'track '+p.track+' staff '+p.staff+' bar '+p.bar+' V'+p.voice
const rows=s=>detail(s,1,s.masterBars.length,undefined,true)
const round=n=>Math.round(n*1e6)/1e6
const noteValues=['Long','DoubleWhole','Whole','Half','Quarter','Eighth','16th','32nd','64th','128th','256th']
function expectedTicks(spec){
  if(spec.ticks!==undefined) return spec.ticks
  const [n,d]=spec.tuplet||[1,1]
  return (15360/2**noteValues.indexOf(spec.duration))*(2-1/2**(spec.dots||0))*d/n
}

function confirmPart(p,i,before,after,score){
  const fail=msg=>{throw Error('Part '+(i+1)+' ('+address(p)+'): '+msg)}
  const selected=row=>row.voices.find(v=>v.track===p.track&&v.staff===p.staff&&v.voice===p.voice)
  const original=selected(before),actual=selected(after)
  const bar=score.tracks[p.track-1].staves[p.staff-1].bars[p.bar-1]
  const capacityTicks=bar.masterBar.calculateDuration()
  const {op,track,staff,voice}=p
  const result={op,track,staff,bar:p.bar,voice,capacityTicks}
  if(op==='clear'){
    if(actual) fail('Cleared voice still contains notes or rests')
    return {...result,usedTicks:0,missingTicks:0,active:false}
  }
  if(!actual) fail('Missing voice on GPIF readback')
  const prefix=op==='append'?original.beats:[]
  if(!isDeepStrictEqual(actual.beats.slice(0,prefix.length),prefix)) fail('Append changed an earlier beat')
  const beats=bar.voices[voice-1].beats
  const specified=p.beats||[]
  for(const [j,spec] of specified.entries()){
    const offset=prefix.length+j,b=actual.beats[offset]
    if(!b||round(writtenTicks(beats[offset]))!==round(expectedTicks(spec))||
      b.dynamicName!==(spec.dynamic??'F')||(b.text??'')!==(spec.text??'')||b.notes.length!==spec.notes.length)
      fail('Rhythm, text, dynamic or chord changed at beat '+(offset+1))
    for(const n of spec.notes){
      const note=b.notes.find(m=>m.string===n.string)
      if(!note||note.fret!==n.fret||note.midi<0||note.midi>127||!!note.pm!==!!n.palmMute||
        !!note.ghost!==!!n.ghost||!!note.ring!==!!n.letRing||!!note.dead!==!!n.dead)
        fail('Note changed at beat '+(offset+1)+' string '+n.string)
    }
  }
  const added=actual.beats.slice(prefix.length+specified.length)
  if(added.some(b=>b.notes.length)||(!p.fillRests&&added.length)) fail('Unexpected extra beats')
  const usedTicks=round(beats.reduce((n,b)=>n+writtenTicks(b),0))
  const missingTicks=round(capacityTicks-usedTicks)
  if(missingTicks<0||(p.fillRests&&missingTicks)) fail('Unexpected written duration')
  return {...result,active:true,usedTicks,missingTicks,restsAdded:added.length}
}

export function writeVoice(src,a,io){
  if(!src.path.toLowerCase().endsWith('.gp')) throw Error('Voice writing requires a native .gp file')
  const originalSha256=hash(src.bytes)
  if(a.expectedSha256!==originalSha256) throw Error('Source SHA-256 does not match expectedSha256')
  const mode=a.mode??'final',targets=new Map()
  for(const [i,p] of a.parts.entries()){
    const fail=msg=>{throw Error('Part '+(i+1)+' ('+address(p)+'): '+msg)}
    if(targets.has(key(p))) fail('Duplicate target in this batch')
    targets.set(key(p),i+1)
    const st=src.score.tracks[p.track-1]?.staves[p.staff-1],bar=st?.bars[p.bar-1]
    if(!bar) fail('Track, staff or bar outside score')
    if(st.isPercussion||!st.tuning.length) fail('Only fretted string staves can be written')
    if(p.op==='replace'||p.op==='clear'){
      const old=bar.voices[p.voice-1]
      if(old?.beats.some(b=>b.notes.some(n=>n.tieOrigin||n.tieDestination||n.hammerPullOrigin||
        n.hammerPullDestination||n.slideOrigin||n.slideTarget))) fail('Cannot replace a tied or linked voice')
    }
  }
  const bytes=io.gpif(src.bytes,{writeVoice:{parts:a.parts}})
  const score=io.loadGp(bytes),before=rows(src.score),after=rows(score)
  if(!isDeepStrictEqual(summary(src.score),summary(score))) throw Error('Unexpected track or score changes')
  const changedBars=[]
  const untouched=row=>({...row,voices:row.voices.filter(v=>!targets.has(key({...v,bar:row.bar})))})
  for(const [i,left] of before.entries()){
    if(!isDeepStrictEqual(untouched(left),untouched(after[i]))) throw Error('Another voice or timing changed at bar '+(i+1))
    if(!isDeepStrictEqual(left,after[i])) changedBars.push(i+1)
  }
  const parts=a.parts.map((p,i)=>confirmPart(p,i,before[p.bar-1],after[p.bar-1],score))
  const stringCollisions=collisionChanges(src.score,score,a.parts)
  const audit=review({score,bytes},{checks:['structure','rhythm','playability','techniques'],limit:64},io)
  const owner=x=>targets.get(key(x))??x.occupants?.map(o=>targets.get(key({...x,voice:o.voice}))).find(Boolean)
  audit.outsideTargets=audit.issues.filter(x=>!owner(x)).map(({code,severity,bar,track,staff,voice,beat})=>
    ({code,severity,bar,track,staff,voice,beat}))
  const ready=!(audit.counts.high||audit.byCode.VOICE_LENGTH||audit.byCode.TUPLET_INCOMPLETE)
  if(!ready&&mode==='final'){
    const issues=audit.issues.filter(x=>x.severity==='high'||['VOICE_LENGTH','TUPLET_INCOMPLETE'].includes(x.code))
    const explain=x=>{
      const part=owner(x)
      return (part?'Part '+part:'Other voice')+' ('+address(x)+'): '+x.code+
        (x.code==='VOICE_LENGTH'?' '+x.actualTicks+'/'+x.expectedTicks+' ticks':'')
    }
    const error=Error('Final blocked. '+(issues.slice(0,5).map(explain).join(', ')||'Check the full rhythm audit'))
    error.diagnostic={code:'VOICE_FINAL_BLOCKED',ready:false,parts,audit,stringCollisions}
    throw error
  }
  return {score,bytes,changes:{mode,ready,originalSha256,parts,stringCollisions,audit,changedBars,...differences(before,after)}}
}
