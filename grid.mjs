// Timestamps are supplied by the caller. No pitch detection, synthesis or gap filling.
import { z } from 'zod'
const midi=z.int().min(0).max(127)
export const label=z.string().trim().min(1).max(120).regex(/^[^"\\\x00-\x1f<>]+$/u)
// A uniform items schema also works in clients that reject tuple-valued items.
export const meterSchema=z.array(z.int().min(1).max(16)).length(2)
  .refine(m=>[2,4,8,16].includes(m[1]),'Meter denominator must be 2, 4, 8 or 16')
  .default([4,4]).describe('[numerator, denominator], denominator in 2, 4, 8, 16')
export const tempoMapSchema=z.array(z.strictObject({
  bar:z.int().min(2).max(512),bpm:z.int().min(20).max(300)
})).max(511).refine(a=>a.every((x,i)=>!i||x.bar>a[i-1].bar),'Tempo changes must be in strictly increasing bar order')
  .describe('Quarter-note BPM changes at 1-based bar starts after bar 1. Replaces the map on revision. [] clears it.')
export const gridSchema=z.strictObject({
  title:label, bpm:z.number().int().min(20).max(300),
  tempoMap:tempoMapSchema.optional(),
  meter:meterSchema,
  grid:z.literal([8,16,32]).default(16).describe('Smallest note denominator'),
  originMs:z.int().min(0).default(0), bars:z.int().min(1).max(512).optional(),
  tracks:z.array(z.strictObject({
    name:label, program:midi.default(25), capo:z.int().min(0).max(12).default(0),
    tuning:z.array(midi).min(1).max(8).default([64,59,55,50,45,40]).describe('Open MIDI pitches from string 1, before capo'),
    maxFret:z.int().min(1).max(36).default(24),
    events:z.array(z.strictObject({
      startMs:z.number().nonnegative(),endMs:z.number().positive(),
      pitches:z.array(midi).min(1).max(8).describe('Sounding MIDI pitches, simultaneous with equal length'),
      brush:z.strictObject({direction:z.enum(['down','up']),ticks:z.int().min(1).max(3840)}).optional()
        .describe('Chord strum in ticks (960 per quarter). Applied only at the attack.'),
      confidence:z.number().min(0).max(1).optional()
    })).max(4096)
  })).min(1).max(8)
})
const fail=msg=>{throw Error(msg)}
const pitch=n=>['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'][n%12]+(Math.floor(n/12)-1)

// Enumerate feasible string assignments. Limit the search for pathological tunings.
function shapes(t,{pitches,where,brush}){
  const choices=[]
  let budget=10000
  function visit(notes,mask){
    if(--budget<0 || choices.length>=128) return
    if(notes.length===pitches.length){
      const frets=notes.map(n=>n.fret).filter(Boolean)
      const high=Math.max(0,...frets),low=frets.length?Math.min(...frets):0
      const strings=notes.map(n=>n.string)
      const skipped=Math.max(...strings)-Math.min(...strings)+1-strings.length
      // A modest preference for adjacent strings should not force a large position shift.
      const cost=high*.18+(high-low)*1.7+Math.max(0,high-low-4)*8+(brush?Math.min(skipped,2)*1.5:0)
      choices.push({notes,pos:low,cost,span:high-low,skipped})
      return
    }
    t.tuning.forEach((open,i)=>{
      const fret=pitches[notes.length]-open-t.capo
      if(fret>=0 && fret<=t.maxFret && !(mask & (1<<i)))
        visit([...notes,{fret,string:i+1}],mask|(1<<i))
    })
  }
  visit([],0)
  if(!choices.length) fail(where+' pitches cannot occupy distinct strings in this tuning/fret range')
  return choices.sort((a,b)=>a.cost-b.cost).slice(0,32)
}

function finger(t,events){
  let prev=[]
  for(const e of events){
    const next=shapes(t,e)
    for(const n of next){
      let best=Infinity
      for(const p of prev){
        const shift=n.pos && p.pos?Math.abs(n.pos-p.pos):0
        const cost=p.total+shift+Math.abs(n.notes[0].string-p.notes[0].string)*.45
        if(cost<best){best=cost;n.prev=p}
      }
      n.total=n.cost+(prev.length?best:0)
    }
    prev=next
  }
  let tail=prev.sort((a,b)=>a.total-b.total)[0]
  for(let i=events.length-1;i>=0;i--){
    events[i].shape={notes:tail.notes,span:tail.span,skipped:tail.skipped}
    tail=tail.prev
  }
}

// Anchor each segment once at full precision. Rounding each bar separately causes drift.
export function gridClock({bpm,tempoMap=[],meter:[num,den],grid,originMs}){
  const perBar=num*grid/den, step=240000/bpm/grid
  if(!Number.isInteger(perBar)) fail('Use a finer grid for this meter')
  const segments=[{ms:originMs,unit:0,step}]
  for(const change of tempoMap){
    const last=segments.at(-1),unit=(change.bar-1)*perBar
    segments.push({ms:last.ms+(unit-last.unit)*last.step,unit,step:240000/change.bpm/grid})
  }
  function snap(ms){
    let lo=0,hi=segments.length
    while(hi-lo>1){
      const mid=(hi+lo)>>1
      if(segments[mid].ms<=ms) lo=mid
      else hi=mid
    }
    const s=segments[lo],relative=(ms-s.ms)/s.step
    const units=Math.round(relative)
    return {unit:s.unit+units,error:Math.abs(relative-units)*s.step,step:s.step}
  }
  return {perBar,step,snap}
}

export function quantize(input){
  const parsed=gridSchema.parse(input)
  const {title,bpm,tempoMap,meter,grid,originMs,tracks}=parsed
  const {perBar,step,snap}=gridClock(parsed)
  let bars=input.bars??1, maxErrorMs=0, reviewCount=0
  const review=[]
  const prepared=tracks.map((t,ti)=>{
    let end=0
    const events=t.events.map((e,i)=>{
      const where='track '+(ti+1)+' event '+(i+1)
      const a=snap(e.startMs),b=snap(e.endMs)
      const start=a.unit,stop=b.unit
      if(e.startMs<originMs || stop<=start) fail(where+' before origin or shorter than grid, adjust origin or use finer grid')
      if(e.brush && e.pitches.length<2) fail(where+' strum requires a chord')
      if(start<end) fail(where+' overlaps the preceding event. Group chords or use separate tracks.')
      end=stop
      const errorMs=Math.round(Math.max(a.error,b.error)*100)/100
      const timing=[a,b].some(p=>p.error>Math.min(35,p.step*.25)+1e-7)
      maxErrorMs=Math.max(maxErrorMs,errorMs)
      return {...e,start,stop,errorMs,timing,where}
    })
    const required=Math.ceil(end/perBar)
    if(required>512 || required>(input.bars??512)) fail(t.name+' requires '+required+' bars')
    bars=Math.max(bars,required)
    finger(t,events)
    for(const e of events){
      const reasons=[]
      if(e.confidence!==undefined && e.confidence<.8) reasons.push('low confidence')
      if(e.timing) reasons.push('timing')
      if(e.brush && e.shape.skipped) reasons.push('strum skips strings')
      if(e.shape.span>4) reasons.push('wide stretch')
      if(reasons.length){
        reviewCount++
        if(review.length<40) review.push({at:e.where,bar:1+Math.floor(e.start/perBar),ms:e.startMs,errorMs:e.errorMs,reasons})
      }
    }
    return {t,events}
  })
  if(tempoMap?.at(-1)?.bar>bars) fail('Tempo change outside score. Specify bars for trailing silence.')
  const parts=prepared.map(({t,events})=>{
    const lines=Array.from({length:bars},()=>[])
    let cursor=0
    function emit(until,notes,brush){
      let tie=false
      while(cursor<until){
        const remaining=Math.min(until-cursor,perBar-cursor%perBar,grid)
        let size=2**Math.floor(Math.log2(remaining))
        while((cursor%perBar)%size) size/=2
        const ns=notes?.map(n=>n.fret+'.'+n.string+(tie?'{t}':''))
        let token=!ns?'r':ns.length===1?ns[0]:'('+ns.join(' ')+')'
        if(brush && !tie){
          if(brush.ticks>=3840*size/grid) fail('Strum must be shorter than its first notated beat')
          token+='{'+(brush.direction==='down'?'bd':'bu')+' '+brush.ticks+'}'
        }
        lines[Math.floor(cursor/perBar)].push(':'+grid/size+' '+token)
        cursor+=size
        tie=true
      }
    }
    for(const e of events){emit(e.start);emit(e.stop,e.shape.notes,e.brush)}
    emit(bars*perBar)
    return {name:t.name,program:t.program,capo:t.capo,tuning:t.tuning.map(pitch),bars:lines.map(l=>l.join(' '))}
  })
  return {doc:{title,bpm,tempoMap,meter,tracks:parts},qa:{stepMs:step,maxErrorMs,reviewCount,review}}
}
