import {z} from 'zod'
import {label} from './grid.mjs'
import {instrumentId,instrumentById} from './instruments.mjs'
import {compile,detail,summary} from './score.mjs'
import {hash} from './jobs.mjs'
import {isDeepStrictEqual} from 'node:util'
import {inheritReference} from './reference.mjs'

const bar=z.int().min(1).max(10000),count=z.int().min(1).max(512).default(1)
export const structureSettings={
  operations:z.array(z.discriminatedUnion('op',[
    z.strictObject({op:z.literal('insertBars'),bar,count}),
    z.strictObject({op:z.literal('deleteBars'),bar,count}),
    z.strictObject({op:z.literal('addTrack'),instrument:instrumentId,name:label.optional()}),
    z.strictObject({op:z.literal('deleteTrack'),track:z.int().min(1).max(128)}),
    z.strictObject({op:z.literal('setTempo'),bar,bpm:z.int().min(20).max(300)})
  ])).min(1).max(32).describe('Ordered edits, 1-based coordinates after each prior step. Insert before bar or append at last + 1.'),
  allowContentLoss:z.boolean().default(false),
  referencePolicy:z.enum(['reject','rebuild','preserve','detach']).default('reject')
}

function verify(before,after,{mapping,tempos,operations},edits,compiled){
  const old=summary(before),next=summary(after)
  const final=operations.at(-1)
  if(next.bars!==final.bars||next.tracks.length!==final.tracks||old.title!==next.title||old.artist!==next.artist)
    throw Error('Unexpected structure after readback')
  const {tracks,bars}=mapping
  const retained=new Set(tracks),existing=new Set(bars)
  for(const [i,target] of tracks.entries()){
    if(target&&!isDeepStrictEqual({...old.tracks[i],track:target},next.tracks[target-1]))
      throw Error('Retained track changed at '+(i+1))
  }
  const added=Array(old.tracks.length).fill(null)
  for(const edit of edits){
    if(edit.op==='addTrack') added.push(edit)
    if(edit.op==='deleteTrack') added.splice(edit.track-1,1)
  }
  for(const [i,edit] of added.entries()) if(edit){
    const template=compiled.get(edit.instrument)
    if(!isDeepStrictEqual({...template,track:i+1,name:edit.name??template.name},next.tracks[i]))
      throw Error('New instrument, tuning or program changed on track '+(i+1))
  }
  const left=detail(before,1,old.bars,undefined,true),right=detail(after,1,next.bars,undefined,true)
  for(const [i,target] of bars.entries()){
    if(!target) continue
    const prev=left[i],row=right[target-1]
    const voices=prev.voices.filter(v=>tracks[v.track-1])
    for(const v of voices){
      v.track=tracks[v.track-1]
      for(const beat of v.beats) for(const n of beat.notes)
        for(const link of [n.tieFrom,n.tieTo,n.slideTo,n.legatoFrom,n.legatoTo])
          if(link) link.bar=bars[link.bar-1]
    }
    if(!isDeepStrictEqual(prev.meter,row.meter)||!isDeepStrictEqual(voices,row.voices.filter(v=>retained.has(v.track))))
      throw Error('Unexpected notation or linked note change at original bar '+(i+1))
  }
  for(const row of right){
    const tempo=tempos[row.bar-1]
    if(!isDeepStrictEqual(row.tempo,tempo?[[0,tempo]]:[]))
      throw Error('Tempo readback failed at bar '+row.bar)
    const blanks=row.voices.filter(v=>!existing.has(row.bar)||!retained.has(v.track))
    const cells=next.tracks.filter(t=>!existing.has(row.bar)||!retained.has(t.track))
      .reduce((n,t)=>n+t.staves.length,0)
    if(blanks.length!==cells) throw Error('Missing staff rest at bar '+row.bar)
    for(const voice of blanks){
      if(voice.beats.some(b=>b.notes.length)||voice.beats.reduce((n,b)=>n+b.ticks,0)!==3840*row.meter[0]/row.meter[1])
        throw Error('Invalid rest duration at bar '+row.bar)
    }
  }
}

export function editStructure(src,a,io){
  if(!src.path.toLowerCase().endsWith('.gp')) throw Error('Structure edits require native .gp')
  const originalSha256=hash(src.bytes)
  if(originalSha256!==a.expectedSha256) throw Error('expectedSha256 mismatch')
  const instruments=Object.create(null),compiled=new Map()
  const operations=a.operations.map(op=>{
    if(op.op!=='addTrack'||instruments[op.instrument]) return op
    try{
      const p=instrumentById(op.instrument)
      const part=p.kind==='percussion'?{type:'percussion'}:{program:p.program,tuning:p.tuning}
      const {bytes,score}=compile({title:'Empty',bpm:120,tracks:[{...part,name:p.name,bars:[':1 r']}]})
      compiled.set(op.instrument,summary(score).tracks[0])
      instruments[op.instrument]={...p,silent:Buffer.from(bytes).toString('base64')}
      return op
    }catch(e){return {...op,error:e.message}}
  })
  const packet=io.gpif(src.bytes,{structure:{operations,instruments,dryRun:a.dryRun,
    allowContentLoss:a.allowContentLoss,external:!!src.reference,referencePolicy:a.referencePolicy}})
  const end=packet.indexOf(10)
  if(end<1) throw Error('Missing structure report')
  const changes=JSON.parse(packet.subarray(0,end).toString())
  const bytes=packet.subarray(end+1)
  if(bytes.length>16*1024**2) throw Error('Resulting score exceeds 16 MiB')
  const score=io.loadGp(bytes)
  verify(src.score,score,changes,operations,compiled)
  changes.tempoMap=Object.entries(changes.tempos).map(([i,bpm])=>({bar:Number(i)+1,bpm}))
  delete changes.tempos
  changes.originalSha256=originalSha256
  let reference
  if(src.reference){
    reference=inheritReference(src.reference,score,bytes,io,a.referencePolicy)
    const describe=points=>({count:points.length,points:points.slice(0,32),truncated:points.length>32})
    changes.referenceImpact.external={policy:a.referencePolicy,original:describe(src.reference.points),
      estimated:a.referencePolicy==='rebuild'?describe(reference.points):undefined,detached:!reference}
  }
  return {score,bytes,changes,reference}
}
