import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import {connect} from './client.mjs'
import {analyzeFile,analyzeWav} from '../wav.mjs'
import {observations,compareSignals} from '../audio-compare.mjs'
import {compile} from '../score.mjs'
import {review} from '../review.mjs'
import {quantize} from '../grid.mjs'

function tone(pitches=[],seconds=1,hz=12000){
  const frames=seconds*hz
  const b=Buffer.alloc(44+2*frames)
  b.write('RIFF')
  b.writeUInt32LE(b.length-8,4)
  b.write('WAVEfmt ',8)
  b.writeUInt32LE(16,16)
  b.writeUInt16LE(1,20)
  b.writeUInt16LE(1,22)
  b.writeUInt32LE(hz,24)
  b.writeUInt32LE(hz*2,28)
  b.writeUInt16LE(2,32)
  b.writeUInt16LE(16,34)
  b.write('data',36)
  b.writeUInt32LE(frames*2,40)
  for(let i=0;i<frames;i++){
    const value=pitches.reduce((total,f)=>total+Math.sin(2*Math.PI*f*i/hz),0)
    b.writeInt16LE(Math.round(8500*value),44+2*i)
  }
  return b
}

test('signal estimates, mixed or unknown audio, no false silent pitch',()=>{
  const signal=p=>analyzeWav(tone(p),{},false,true)
  for(const hz of [82.41,440,1235]){
    const obs=observations(signal([hz])).summary
    assert.ok(Math.abs(obs.estimatedHz-hz)<2)
    assert.ok(obs.confidence>.9)
  }
  for(const pitches of [[440,512],[]]) assert.equal(observations(signal(pitches)).summary.estimatedHz,null)
  const pair=compareSignals(signal([440]),signal([880]))
  assert.ok(Math.abs(pair.centsDelta-1200)<3)
  assert.equal(pair.issues[0].kind,'pitch')
  const quiet=compareSignals(signal([]),signal([440]))
  assert.equal(quiet.centsDelta,null)
  assert.equal(quiet.issues[0].kind,'leftQuiet')
})

test('seek large audio without loading entire file, streaming digest matches',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-wave-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const file=path.join(home,'wave.wav')
  const data=tone([440]),args={startMs:125,durationMs:750}
  fs.writeFileSync(file,data)
  const {sha256,...info}=analyzeFile(file,args,true)
  assert.equal(sha256,createHash('sha256').update(data).digest('hex'))
  assert.deepEqual(info,analyzeWav(data,args,true))
  const size=144000000
  data.writeUInt32LE(size+36,4)
  data.writeUInt32LE(size,40)
  fs.writeFileSync(file,data.subarray(0,44))
  fs.truncateSync(file,size+44)
  const end=analyzeFile(file,{startMs:5999300,durationMs:600},false,{digest:false})
  assert.equal(end.totalMs,6000000)
  assert.equal(end.peakDbFS,null)
  assert.equal(end.endMs,5999900)
})

const events=[3,5,6,7].flatMap((n,j)=>Array.from({length:n},(_,i)=>({
  startMs:j*500+500*i/n,endMs:j*500+500*(i+1)/n,pitches:[64],strings:[2]})))
const grid={title:'Exercise',bpm:120,grid:'auto',tracks:[{name:'Pulse',events}]}

test('physical travel depends on time, with playable alternatives',()=>{
  const run=bar=>review(compile({title:'Travel',bpm:150,tracks:[{name:'Short',bars:[bar]}]}),{}, {},true)
  const fast=run(':16 1.2 16.2 r r :2 r :4 r')
  const slow=run(':16 1.2 r r r :2 r :4 16.2')
  const shift=fast.issues.find(x=>x.code==='FAST_SHIFT')
  assert.equal(shift.elapsedMs,100)
  assert.ok(shift.estimatedTravelMm>200&&shift.alternatives.length)
  assert.equal(slow.byCode.FAST_SHIFT,undefined)
  assert.ok(run(':4 (1.1 10.2) r r r').byCode.CHORD_REACH)
})

test('forced subdivisions, timing offsets, explicit strings and pickup',()=>{
  const first={startMs:0,endMs:250,pitches:[64],strings:[2]}
  const input={...grid,originMs:-250,tracks:[{name:'T',events:[first],subdivisions:[{bar:1,beat:1,division:4}]}]}
  const q=quantize(input)
  assert.match(q.doc.tracks[0].bars[0],/5\.2/)
  assert.equal(q.qa.maxErrorMs,0)
  assert.throws(()=>quantize({...grid,tracks:[{name:'T',events:[{...first,strings:[8]}]}]}),/distinct strings/)
})

test('mixed tuplets survive stdio round trip, audit ties audio and score evidence',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-audit-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {inbox}=await call('gp_status')
  const out=await call('gp_transcribe',{input:grid})
  assert.equal(out.qa.maxErrorMs,0)
  assert.deepEqual(out.qa.subdivisions.map(x=>x.division),[3,5,6,7])
  const ref=out.id
  const details=await call('gp_inspect',{ref,count:1,timing:true})
  const beats=details.detail[0].voices[0].beats
  assert.equal(beats.length,21)
  assert.deepEqual(beats.at(-1).tuplet,[7,4])
  assert.ok(beats.every(b=>b.notes[0].string===2))
  assert.equal((await call('gp_playability',{ref})).attacks,21)
  for(const pitch of [440,880]) fs.writeFileSync(path.join(inbox,pitch+'.wav'),tone([pitch]))
  const evidence={left:{folder:'inbox',file:'440.wav'},right:{folder:'inbox',file:'880.wav'},durationMs:900}
  const diff=await call('gp_audio_compare',{...evidence,ref})
  assert.equal(diff.issues[0].bar,1)
  assert.ok(Math.abs(diff.centsDelta-1200)<3)
  const render=await call('gp_render',{ref})
  const audit=await call('gp_audit',{ref,evidence,compareTo:ref,renderFile:path.basename(render.file)})
  assert.equal(audit.attacks,21)
  assert.equal(audit.byCode.VOICE_LENGTH,undefined)
  assert.ok(audit.byCode.AUDIO_PITCH)
  assert.deepEqual(audit.unchecked,[])
  assert.equal(audit.render.audioMatches,true)
  assert.equal(audit.integrity.unchanged.rse,true)
  const changed=await call('gp_patch',{ref,edits:[{op:'setDynamic',track:1,bar:1,beat:1,dynamic:'P'}]})
  const stale=await call('gp_audit',{ref:changed.id,renderFile:path.basename(render.file),compareTo:ref})
  assert.equal(stale.byCode.UNVERIFIED_RENDER,1)
  assert.deepEqual(stale.integrity.changedTracks,[1])
  assert.equal(stale.integrity.unchanged.layout,true)
})
test('auto grid chooses a viable alternative before rejecting a short event',()=>{
  const event={startMs:330,endMs:345,pitches:[64]}
  const a=quantize({...grid,tracks:[{name:'T',events:[event]}]})
  assert.equal(compile(a.doc).score.tracks[0].staves[0].bars[0].voices[0].beats.filter(b=>b.notes.length).length,1)
  assert.throws(()=>quantize({...grid,tracks:[{name:'T',events:[event],subdivisions:[{bar:1,beat:1,division:3}]}]}),/too short/)
})
