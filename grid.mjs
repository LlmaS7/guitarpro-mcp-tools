// Timestamps are supplied by the caller. No pitch detection, synthesis or gap filling.
import { z } from 'zod'
const midi=z.int().min(0).max(127)
export const label=z.string().trim().min(1).max(120).regex(/^[^"\\\x00-\x1f<>]+$/u)
// A uniform items schema also works in clients that reject tuple-valued items.
export const meterSchema=z.array(z.int().min(1).max(16)).length(2)
  .refine(m=>[2,4,8,16].includes(m[1]),'Meter denominator must be 2, 4, 8 or 16')
  .default([4,4]).describe('[numerator, denominator], denominator in 2, 4, 8, 16')
export const gridSchema=z.strictObject({
  title:label, bpm:z.number().int().min(20).max(300),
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
      confidence:z.number().min(0).max(1).optional()
    })).max(4096)
  })).min(1).max(8)
})
const fail=msg=>{throw Error(msg)}
const pitch=n=>['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'][n%12]+(Math.floor(n/12)-1)

// Enumerate feasible string assignments. Limit the search for pathological tunings.
function shapes(t,pitches,where){
  const choices=[]
  let budget=10000
  function visit(notes,mask){
    if(--budget<0 || choices.length>=128) return
    if(notes.length===pitches.length){
      const frets=notes.map(n=>n.fret).filter(Boolean)
      const high=Math.max(0,...frets),low=frets.length?Math.min(...frets):0
      choices.push({notes,pos:low,cost:high*.18+(high-low)*1.7+Math.max(0,high-low-4)*8,span:high-low})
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
    const next=shapes(t,e.pitches,e.where)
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
    events[i].shape={notes:tail.notes,span:tail.span}
    tail=tail.prev
  }
}

export function quantize(input){
  const {title,bpm,meter:[num,den],grid,originMs,tracks}=gridSchema.parse(input)
  const perBar=num*grid/den, step=240000/bpm/grid
  if(!Number.isInteger(perBar)) fail('Use a finer grid for this meter')
  let bars=input.bars??1, maxErrorMs=0, reviewCount=0
  const review=[]
  const prepared=tracks.map((t,ti)=>{
    let end=0
    const events=t.events.map((e,i)=>{
      const where='track '+(ti+1)+' event '+(i+1)
      const [a,b]=[e.startMs,e.endMs].map(ms=>(ms-originMs)/step)
      const start=Math.round(a),stop=Math.round(b)
      if(a<0 || stop<=start) fail(where+' before origin or shorter than grid, adjust origin or use finer grid')
      if(start<end) fail(where+' overlaps the preceding event. Group chords or use separate tracks.')
      end=stop
      const errorMs=Math.round(Math.max(Math.abs(a-start),Math.abs(b-stop))*step*100)/100
      maxErrorMs=Math.max(maxErrorMs,errorMs)
      return {...e,start,stop,errorMs,where}
    })
    const required=Math.ceil(end/perBar)
    if(required>512 || required>(input.bars??512)) fail(t.name+' requires '+required+' bars')
    bars=Math.max(bars,required)
    finger(t,events)
    for(const e of events){
      const reasons=[]
      if(e.confidence!==undefined && e.confidence<.8) reasons.push('low confidence')
      if(e.errorMs>Math.min(35,step*.25)) reasons.push('timing')
      if(e.shape.span>4) reasons.push('wide stretch')
      if(reasons.length){
        reviewCount++
        if(review.length<40) review.push({at:e.where,bar:1+Math.floor(e.start/perBar),ms:e.startMs,errorMs:e.errorMs,reasons})
      }
    }
    return {t,events}
  })
  const parts=prepared.map(({t,events})=>{
    const lines=Array.from({length:bars},()=>[])
    let cursor=0
    function emit(until,notes){
      let tie=false
      while(cursor<until){
        const remaining=Math.min(until-cursor,perBar-cursor%perBar,grid)
        let size=2**Math.floor(Math.log2(remaining))
        while((cursor%perBar)%size) size/=2
        const ns=notes?.map(n=>n.fret+'.'+n.string+(tie?'{t}':''))
        const token=!ns?'r':ns.length===1?ns[0]:'('+ns.join(' ')+')'
        lines[Math.floor(cursor/perBar)].push(':'+grid/size+' '+token)
        cursor+=size
        tie=true
      }
    }
    for(const e of events){emit(e.start);emit(e.stop,e.shape.notes)}
    emit(bars*perBar)
    return {name:t.name,program:t.program,capo:t.capo,tuning:t.tuning.map(pitch),bars:lines.map(l=>l.join(' '))}
  })
  return {doc:{title,bpm,meter:[num,den],tracks:parts},qa:{stepMs:step,maxErrorMs,reviewCount,review}}
}
