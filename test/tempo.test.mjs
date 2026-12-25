import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {connect} from './client.mjs'
import {quantize} from '../grid.mjs'
import {compile,detail} from '../score.mjs'

const tempoMap=[{bar:2,bpm:60},{bar:3,bpm:160}]
const strum=(startMs,endMs,direction='down',ticks=60)=>({startMs,endMs,pitches:[64,59],brush:{direction,ticks}})
const input={title:'Timing check',bpm:120,tempoMap,originMs:123,bars:3,tracks:[
  {name:'Test',events:[strum(1873,3123,'up'),strum(6123,6498)]},{name:'Rest',events:[]}
]}

test('tempo map validity and local quantization errors',()=>{
  const {doc}=quantize(input)
  for(const changes of [[{bar:1,bpm:90}],[{bar:4,bpm:90}],tempoMap.toReversed(),[tempoMap[0],tempoMap[0]],[{bar:2,bpm:0}]]){
    assert.throws(()=>compile({...doc,tempoMap:changes}))
    assert.throws(()=>quantize({...input,tempoMap:changes}))
  }
  const check=events=>quantize({...input,tracks:[{name:'T',events}]})
  const r=check([strum(2153,3123),strum(6153,6498)])
  assert.equal(r.qa.maxErrorMs,30)
  assert.equal(r.qa.reviewCount,1)
  assert.equal(r.qa.review[0].bar,3)
  assert.throws(()=>check([{...strum(123,623),pitches:[64]}]),/chord/)
  assert.throws(()=>check([strum(123,248,'up',240)]),/shorter/)
  const adjacent=check([{...strum(123,623),pitches:[64,55]}])
  assert.match(adjacent.doc.tracks[0].bars[0],/\(5\.2 0\.3\)/)
  const gap=check([{...strum(123,623),pitches:[64,40]}])
  assert.ok(gap.qa.review[0].reasons.includes('strum skips strings'))
  assert.throws(()=>compile({...doc,tracks:[{name:'T',bars:[':1 r',':1 r {tempo 100}',':1 r']}]}),/tempo/i)
})

test('long odd-meter tempo map retains fractional grid times',()=>{
  const bpm=117,changes=[],bars=238
  let endMs=0
  for(let i=1;i<=bars;i++){
    const speed=i===1?bpm:95+i%19
    if(i>1) changes.push({bar:i,bpm:speed})
    endMs+=210000/speed
  }
  const {doc,qa}=quantize({title:'Pulse',bpm,tempoMap:changes,meter:[7,8],grid:32,
    tracks:[{name:'T',events:[{startMs:endMs-30000/changes.at(-1).bpm,endMs,pitches:[64]}]}]})
  assert.equal(qa.maxErrorMs,0)
  const result=compile(doc)
  assert.equal(result.score.masterBars.length,bars)
  assert.deepEqual(detail(result.score,bars,1)[0].tempo,[[0,changes.at(-1).bpm]])
})

test('stdio tempo map, brush, revision, comparison and offline audition',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-tempo-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {id,qa,files}=await call('gp_transcribe',{input})
  assert.equal(qa.maxErrorMs,0)
  assert.match(fs.readFileSync(files.alphaTex,'utf8'),/\\tempo 60 /)
  const inspect=ref=>call('gp_inspect',{ref,timing:true,count:3,track:1})
  const s=await inspect(id)
  assert.equal(s.durationMs,7500)
  assert.deepEqual(s.detail.map(b=>b.startMs),[0,2000,6000])
  const [first,tied,last]=s.detail.map(b=>b.voices[0].beats.find(d=>d.notes.length))
  assert.equal(first.startMs,1750)
  assert.deepEqual(first.brush,{type:'BrushUp',ticks:60})
  assert.equal(tied.endMs,3000)
  assert.equal(tied.brush,undefined)
  assert.ok(tied.notes.every(n=>n.tie))
  assert.equal(last.endMs,6375)
  assert.deepEqual(last.brush,{type:'BrushDown',ticks:60})
  const changed=await call('gp_revise',{id,edits:[{track:1,start:3,bars:[':4 (0.1 0.2){bu 80} :4 r :2 r']}]})
  assert.deepEqual((await call('gp_compare',{ref:id,other:changed.id})).changedBars,[3])
  assert.equal((await inspect(changed.id)).durationMs,7500)
  const reset=await call('gp_revise',{id,tempoMap:[]})
  assert.equal((await inspect(reset.id)).durationMs,6000)
  assert.deepEqual((await call('gp_compare',{ref:id,other:reset.id})).changedBars,[2,3])
  const take=await call('gp_audition',{refs:[id],startBar:2,count:2,audio:false})
  assert.equal(take.clips[0].scoreStartMs,2000)
  assert.equal(take.clips[0].totalMs,5500)
  const planned=await call('gp_audition',{refs:[id,reset.id],mode:'gp8',startBar:2,count:2,dryRun:true})
  assert.equal(planned.uniqueMisses,2)
  assert.equal(planned.wouldLaunch,true)
})
