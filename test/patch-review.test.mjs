import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import {exporter,model} from '@coderline/alphatab'
import {compile} from '../score.mjs'
import {collisionChanges,stringCollisions} from '../collisions.mjs'
import {connect} from './client.mjs'

async function session(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-patch-review-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  return {call,...await call('gp_status')}
}

// Build each voice as a single-voice track first. Keep a separate track
// playing on string 1 throughout to test that it never occupies track 1.
function polyphonic(upper,lower,voice=2){
  const {score}=compile({title:'Voice checks',bpm:120,tracks:[
    {name:'Target',bars:upper},{name:'Other',bars:upper.map(()=>':1 2.1')},{name:'Extra',bars:lower}
  ]})
  const extra=score.tracks.pop().staves[0]
  for(const [i,bar] of score.tracks[0].staves[0].bars.entries()){
    while(bar.voices.length<voice-1) bar.addVoice(new model.Voice())
    bar.addVoice(extra.bars[i].voices[0])
  }
  return new exporter.Gp7Exporter().export(score)
}

test('gp_patch reports new, persistent and removed collisions without changing write policy',async t=>{
  const {call,inbox,output}=await session(t)
  const original=polyphonic([':4 5.1 r 7.1 4.1'],[':1 0.6'],4)
  const ref='voices.gp',file=path.join(inbox,ref)
  fs.writeFileSync(file,original)
  const edit={op:'replaceNote',track:1,bar:1,voice:4,beat:1,string:6,newString:1,fret:2}
  const before=fs.readdirSync(output)
  const trial=await call('gp_patch',{ref,edits:[edit],dryRun:true})
  assert.deepEqual(fs.readdirSync(output),before)
  const first=await call('gp_patch',{ref,edits:[edit]})
  assert.deepEqual(first.stringCollisions,trial.stringCollisions)
  const {counts,introduced}=first.stringCollisions
  assert.deepEqual(counts,{introduced:3,existing:0,resolved:0})
  assert.deepEqual(introduced.map(i=>[i.overlap.startTick,i.overlap.endTick]),[[0,960],[1920,2880],[2880,3840]])
  const i=introduced[1]
  assert.deepEqual([i.code,i.severity,i.track,i.staff,i.bar,i.string],['STRING_COLLISION','high',1,1,1,1])
  assert.deepEqual(i.occupants.map(o=>[o.voice,o.beat,o.fret]),[[1,3,7],[4,1,2]])
  const audit=await call('gp_audit',{ref:first.id,checks:['structure']})
  assert.equal(audit.byCode.STRING_COLLISION,3)
  assert.deepEqual(audit.issues.map(x=>x.occupants),introduced.map(x=>x.occupants))
  assert.deepEqual(audit.issues.map(x=>x.ms),[0,1000,1500])
  const existing=await call('gp_patch',{ref:first.id,edits:[{...edit,string:1,fret:3}]})
  assert.deepEqual(existing.stringCollisions.counts,{introduced:0,existing:3,resolved:0})
  assert.equal(existing.stringCollisions.existing[0].occupants[1].fret,3)
  const fixed=await call('gp_patch',{ref:existing.id,edits:[{...edit,string:1,newString:6}]})
  assert.deepEqual(fixed.stringCollisions.counts,{introduced:0,existing:0,resolved:3})
  assert.deepEqual(fixed.stringCollisions.resolved,existing.stringCollisions.existing)
  assert.deepEqual(fs.readFileSync(file),Buffer.from(original))
})

test('written septuplet boundaries, grace notes, independent staves and bounded results',()=>{
  const notes=[{string:1,fret:2}]
  const septuplet={duration:16,hasTuplet:true,tupletNumerator:7,tupletDenominator:4,notes}
  const rest={duration:4,notes:[]},quarter={duration:4,notes}
  const bar=(...parts)=>({voices:parts.map(beats=>({beats}))})
  const staff=b=>({tuning:[64],bars:[b]})
  const boundary=bar(Array(7).fill(septuplet),[{...quarter,graceType:1},rest,quarter])
  assert.deepEqual([...stringCollisions(staff(boundary),boundary)],[])
  const sustained=[{duration:1,notes}]
  const many=bar(Array(64).fill({duration:64,notes}),sustained)
  const score=b=>({masterBars:[{}],tracks:[{staves:[staff(many),staff(b)]}]})
  const edits=[{track:1,staff:2,voice:1,bar:1,op:'setDynamic'}]
  const changes=collisionChanges(score(boundary),score(many),edits)
  assert.deepEqual(changes.counts,{introduced:64,existing:0,resolved:0})
  assert.equal(changes.introduced.length,32)
  assert.ok(changes.truncated)
  assert.ok(changes.introduced.every(i=>i.staff===2))
  const eighthRest={duration:8,notes:[]}
  const before=bar([rest,quarter],sustained)
  const after=bar([eighthRest,eighthRest,quarter],sustained)
  const split=collisionChanges(score(before),score(after),edits)
  assert.deepEqual(split.counts,{introduced:0,existing:1,resolved:0})
  assert.equal(split.existing[0].occupants[0].beat,3)
})

test('adjacent written intervals are disjoint and only linked neighbor conflicts are included',async t=>{
  const {call,inbox}=await session(t)
  const ref='ties.gp'
  fs.writeFileSync(path.join(inbox,ref),polyphonic(
    [':2 r 5.1',':2 5.1{t} 7.2',':1 2.1'],[':2 3.1 r',':2 4.1 5.2',':1 1.1']))
  const edit={op:'setDynamic',track:1,bar:1,beat:2,dynamic:'P'}
  const {stringCollisions:c}=await call('gp_patch',{ref,edits:[edit]})
  assert.deepEqual(c.counts,{introduced:0,existing:1,resolved:0})
  assert.equal(c.existing[0].bar,2)
  assert.equal(c.existing[0].occupants[0].tieFromBar,1)
  assert.deepEqual(c.existing[0].overlap,{startTick:0,endTick:1920})
  const audit=await call('gp_audit',{ref,checks:['structure']})
  assert.deepEqual(audit.issues.map(i=>[i.bar,i.string]),[[2,1],[2,2],[3,1]])
})

test('history distinguishes native patches from bar revisions, refuses stale digests and marks unknown files',async t=>{
  const {call}=await session(t)
  const build=await call('gp_build',{score:{title:'History',bpm:120,tracks:[{name:'Test',bars:[':1 5.1']}]}})
  const edits=[{op:'replaceNote',track:1,bar:1,beat:1,string:1,fret:6}]
  const patch=await call('gp_patch',{ref:build.id,edits,expectedSha256:build.sha256})
  const history=async()=>new Map((await call('gp_history')).recent.map(item=>[item.id,item]))
  const flags=item=>[item.editable,item.canRevise,item.canPatch]
  const rows=await history(),item=rows.get(patch.id)
  assert.deepEqual(flags(rows.get(build.id)),[true,true,true])
  assert.deepEqual(flags(item),[false,false,true])
  assert.equal(item.sha256,patch.sha256)
  const repeat=await call('gp_patch',{ref:item.id,expectedSha256:item.sha256,edits:[{...edits[0],fret:7}]})
  assert.equal((await history()).get(repeat.id).parent,patch.id)
  await assert.rejects(call('gp_patch',{ref:item.id,expectedSha256:build.sha256,edits}),/SHA-256/)
  fs.appendFileSync(patch.files.gp,'externally edited')
  fs.renameSync(build.files.gp,build.files.gp+'.moved')
  const changed=await history()
  assert.deepEqual(flags(changed.get(patch.id)),[false,false,false])
  assert.equal(changed.get(patch.id).capabilityReason,'sha256-mismatch')
  assert.deepEqual(flags(changed.get(build.id)),[true,null,null])
  assert.ok(changed.get(build.id).capabilityReason)
  await assert.rejects(call('gp_patch',{ref:item.id,expectedSha256:item.sha256,edits}),/changed outside MCP/)
})
