import test from 'node:test'
import assert from 'node:assert/strict'
import {compile,detail} from '../score.mjs'
import {quantize} from '../grid.mjs'
import {run} from '../engine.mjs'
const score=(bars,more={})=>({title:'校验',bpm:96,tracks:[{name:'轨道一',bars,...more}]})
for(const [bar,reason] of [[':4 r',/960 ticks/],[':1 r r',/7680/],[':1 (1.1 3.1)',/duplicate/],[':1 0.1{t}',/tie/],[':1 1.9',/alphaTex|invalid/],[':1 37.1',/invalid/],['r',/explicit/],[':1 r | r',/pattern|string/]]){
  test('Reject '+bar,()=>assert.throws(()=>compile(score([bar])),reason))
}
for(const [fx,field] of [['pm','pm'],['lr','ring'],['v','vibrato'],['ac','accent'],['nh','harmonic'],['b (0 4)','bend']]){
  test('GP effect '+fx,()=>{
    const s=compile(score([':1 2.1{'+fx+'}'])).score
    assert.ok(detail(s,1,1)[0].voices[0].beats[0].notes[0][field])
  })
}
test('refuse silently replaced fret',()=>assert.throws(()=>compile(score([':1 3.1',':1 4.1{t}'])),/changed/))
test('refuse tie through rest',()=>assert.throws(()=>compile(score([':1 0.1',':1 r',':1 0.1{t}'])),/tie/))
test('GM program, alternate tuning, capo, pitched staff and chord',()=>{
  let d=score([':1 (0.1 0.6)'],{tuning:['E4','B3','G3','D3','A2','D2'],capo:2,program:27})
  d.tracks.push({name:'Violin',tuning:[],program:40,bars:[':1 C4']})
  let v=detail(compile(d).score,1,1)[0].voices
  assert.deepEqual(v[0].beats[0].notes.map(n=>n.midi),[66,40])
  assert.equal(v[1].beats[0].notes[0].midi,60)
})
const obs=(events,options={})=>({title:'校验',bpm:120,tracks:[{name:'T',events}],...options})
const event=(startMs,endMs,pitches=[64])=>({startMs,endMs,pitches})
test('confidence, timing warnings and rest preservation',()=>{
  const q=quantize(obs([{...event(560,1000),confidence:.4}]))
  assert.equal(q.qa.reviewCount,1)
  assert.equal(q.qa.maxErrorMs,60)
  assert.match(q.doc.tracks[0].bars[0],/^:4 r /)
})
test('impossible voicing',()=>assert.throws(()=>quantize(obs([event(0,500,[40,41])])),/distinct/))
test('overlap',()=>assert.throws(()=>quantize(obs([event(0,500),event(200,800)])),/overlap/))
test('sub-grid event',()=>assert.throws(()=>quantize(obs([event(0,1)])),/shorter/))
test('origin',()=>assert.throws(()=>quantize(obs([event(0,500)],{originMs:100})),/origin/))
test('duration cap',()=>assert.throws(()=>quantize(obs([event(0,2500)],{bars:1})),/requires/))
test('cross-bar chords with silence: matrix of meters and grids',async()=>{
  for(const meter of [[4,4],[3,4],[6,8],[7,8],[5,4]]) for(const grid of [8,16,32]){
    const input=obs([event(750,4500,[64,59])],{meter,grid})
    const result=await run('gp_transcribe',{input,dryRun:true})
    assert.match(result.preview[0].join(' '),/\{t\}/)
  }
})
test('long silence, 128 bars',()=>{
  const s=compile(score(Array(128).fill(':1 r'))).score
  assert.equal(s.masterBars.length,128)
})
