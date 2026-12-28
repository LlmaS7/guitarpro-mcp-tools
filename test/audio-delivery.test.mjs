import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import {connect} from './client.mjs'
import {audioSession,deliveryPlan} from '../audio-delivery.mjs'
import {pcmHeader} from '../wav.mjs'

function calibration(frequency=523,reverse=false){
  const rate=44100
  const b=pcmHeader(4*rate,rate,2)
  for(let i=0;i<rate;i++){
    const v=Math.round(9000*Math.sin(i*frequency*2*Math.PI/rate))
    b.writeInt16LE(v,44+i*4)
    b.writeInt16LE(reverse?-v:v,46+i*4)
  }
  return b
}
const encoded=b=>b.toString('base64')
const original=calibration(),other=calibration(320),opposite=calibration(480,true)

test('session cache is bounded, scoped, explicitly replayable and resets on eviction',()=>{
  const s=audioSession({maxClips:2,maxBytes:2*original.length,maxWorkspaces:2})
  const put=(base,b,args={})=>s.finish(base,{audio:encoded(b)},deliveryPlan('gp_listen',args))
  const first=put('A',original)
  const clipId=first.audioDelivery.clips[0].clipId
  assert.equal(first.audio[0],encoded(original))
  assert.equal(put('A',original).audio,undefined)
  assert.throws(()=>s.replay('B',{clipId}),/expired/)
  assert.equal(put('B',original).audioDelivery.sent,true)
  assert.equal(s.replay('A',{clipId}).audio[0],encoded(original))
  put('A',other)
  assert.equal(s.status('B').replayClips,0)
  assert.equal(s.status('A').replayBytes,2*original.length)
  put('A',opposite)
  assert.throws(()=>s.replay('A',{clipId}),/expired/)
  assert.equal(put('A',original).audioDelivery.sent,true)
  assert.equal(s.status('A').duplicateClipsSkipped,1)
  const tiny=audioSession({maxBytes:original.length})
  for(const b of [original,other]) tiny.finish('A',{audio:encoded(b)},{profile:'original'})
  assert.equal(tiny.status('A').replayBytes,original.length)
  assert.equal(tiny.status('A').replayClips,1)
})

test('a new member resends the whole group, unsafe mixes return all originals',()=>{
  const session=audioSession()
  const send=(items,opt={})=>session.finish('one',{audio:items.map(encoded)},deliveryPlan('gp_ab_compare',{audioProfile:'draft',...opt}))
  const first=send([original,other])
  assert.deepEqual(first.audioDelivery.clips.map(c=>c.audioIndex),[1,2])
  assert.equal(first.audioDelivery.profile,'draft')
  assert.equal(send([original,other]).audio,undefined)
  assert.deepEqual(send([original,other],{forceAudio:true}).audio,first.audio)
  const mixed=send([original,opposite])
  assert.equal(mixed.audioDelivery.reason,'phase-cancellation')
  assert.deepEqual(mixed.audio,[original,opposite].map(encoded))
  assert.equal(session.status('one').fallbackBatches,1)
  const lowRate=pcmHeader(16000*2,16000,1)
  const unmatched=send([lowRate,original],{audioProfile:'standard'})
  assert.equal(unmatched.audioDelivery.reason,'sample-rate-mismatch')
  assert.deepEqual(unmatched.audio,[lowRate,original].map(encoded))
  assert.equal(send([other,original],{audioProfile:'original'}).audio.length,2)
  assert.equal(send([original,other],{audio:true,audioProfile:undefined}).audio.length,2)
  assert.throws(()=>deliveryPlan('gp_audition',{audio:false,forceAudio:true}),/forceAudio/)
  assert.throws(()=>deliveryPlan('gp_reference',{action:'query',audioProfile:'analysis'}),/listen/)
})

async function fixture(t){
  const tmp=fs.realpathSync.native(os.tmpdir())
  const home=fs.mkdtempSync(path.join(tmp,'gp-transfer-'))
  const {c,call}=await connect(home)
  t.after(async()=>{
    await c.close()
    assert.equal(path.dirname(fs.realpathSync.native(home)),tmp)
    fs.rmSync(home,{recursive:true,force:true})
  })
  const {inbox,output}=await call('gp_status')
  const side={file:'signal.wav',folder:'inbox'}
  const file=path.join(inbox,side.file)
  fs.writeFileSync(file,original)
  async function listen(name,args){
    const reply=await c.callTool({name,arguments:args})
    assert.ok(!reply.isError,reply.content[0].text)
    const data=reply.structuredContent
    const text=reply.content[0].text
    assert.deepEqual(JSON.parse(text),data)
    assert.ok(!text.includes('UklGR')&&!text.includes('"mono":'))
    const clips=reply.content.filter(v=>v.type==='audio').map(v=>Buffer.from(v.data,'base64'))
    const delivery=data.audioDelivery
    assert.equal(delivery.sent,clips.length>0)
    assert.equal(delivery.base64Bytes,clips.reduce((n,b)=>n+encoded(b).length,0))
    return {data,clips,delivery}
  }
  return {home,call,inbox,output,file,side,listen}
}

test('stdio profiles do not change saved WAVs, input evidence, channel choices, or cache validation',async t=>{
  const {home,call,output,file,side,listen}=await fixture(t)
  const get=(args={})=>listen('gp_listen',{...side,...args})
  const analysis=await get({audioProfile:'analysis',saveClip:true})
  assert.equal(analysis.clips.length,0)
  assert.ok(Math.abs(analysis.data.sourceEvidence.estimatedHz-523)<1)
  const dry=await get({audio:false,audioProfile:'standard'})
  assert.equal(dry.clips.length,0)
  assert.equal(dry.data.sourceEvidence,undefined)
  const draft=await get({audioProfile:'draft',cache:'only'})
  assert.equal(draft.data.outputSampleRate,44100)
  assert.equal(draft.data.outputChannels,2)
  assert.equal(draft.delivery.clips[0].sampleRate,16000)
  assert.equal(draft.delivery.clips[0].channels,1)
  assert.equal(draft.data.outputSha256,analysis.data.outputSha256)
  const {clipId}=draft.delivery.clips[0]
  const same=await get({audioProfile:'draft',cache:'only'})
  assert.equal(same.clips.length,0)
  assert.equal(same.delivery.clips[0].clipId,clipId)
  assert.equal(same.delivery.clips[0].alreadySent,true)
  assert.ok((await get()).clips[0].equals(original))
  assert.equal((await get()).clips.length,0)
  assert.ok((await get({forceAudio:true})).clips[0].equals(original))
  assert.ok((await get({audio:true})).clips[0].equals(original))
  assert.ok(fs.readFileSync(path.join(output,analysis.data.clipName)).equals(original))
  assert.ok(fs.readFileSync(file).equals(original))
  const left=await get({channel:'left',audioProfile:'standard'})
  const leftId=left.delivery.clips[0].clipId
  assert.notEqual(leftId,clipId)
  const saved=await listen('gp_replay',{clipId:leftId})
  assert.equal(saved.clips[0].readUInt16LE(22),1)
  assert.equal(saved.clips[0].readUInt32LE(24),44100)
  const status=await call('gp_status')
  assert.equal(status.storage.inboxBytes,original.length)
  assert.equal(status.storage.temporaryClipBytes,original.length)
  assert.equal(status.audioTransfer.analysisRequests,2)
  assert.equal(status.audioTransfer.replays,1)
  assert.equal(status.audioTransfer.duplicateClipsSkipped,2)
  assert.equal(status.audioTransfer.replayClips,2)
  assert.equal(status.audioTransfer.sentBase64Bytes,
    draft.delivery.base64Bytes+3*encoded(original).length+left.delivery.base64Bytes+saved.delivery.base64Bytes)
  const second=await connect(home)
  try{await assert.rejects(second.call('gp_replay',{clipId}),/expired/)}finally{await second.c.close()}
  fs.writeFileSync(file,opposite)
  await assert.rejects(call('gp_listen',{...side,cache:'only'}),/verified/)
  const changed=await get({audioProfile:'draft'})
  assert.ok(changed.clips[0].equals(opposite))
  assert.notEqual(changed.delivery.clips[0].clipId,clipId)
  const weak=(await get({audioProfile:'analysis'})).data.sourceEvidence
  assert.equal(weak.estimatedHz,null)
  assert.match(weak.caution,/mono/)
  const replay=await listen('gp_replay',{clipId})
  assert.equal(replay.data.snapshot,true)
  assert.ok(replay.clips[0].equals(original))
  assert.ok(fs.readFileSync(file).equals(opposite))
  await assert.rejects(call('gp_listen',{...side,audioProfile:'analysis',forceAudio:true}),/forceAudio/)
  await assert.rejects(call('gp_replay',{clipId,audioProfile:'analysis'}))
})

test('stdio AB, linked source, audition, and variants share transport but keep full-resolution metrics',async t=>{
  const {call,listen,inbox,side,output}=await fixture(t)
  fs.writeFileSync(path.join(inbox,'side.wav'),opposite)
  const args={left:side,right:{...side,file:'side.wav'},durationMs:1000}
  const ab=await listen('gp_ab_compare',{...args,audioProfile:'standard'})
  assert.equal(ab.delivery.profile,'original')
  assert.ok(ab.clips[0].equals(original)&&ab.clips[1].equals(opposite))
  const report=await listen('gp_ab_compare',{...args,audioProfile:'analysis'})
  assert.deepEqual(report.data.versusFirst,ab.data.versusFirst)
  assert.ok(report.data.clips.every(c=>c.sourceEvidence))
  const base=await call('gp_build',{score:{title:'Pulse',bpm:120,tracks:[{name:'Check',bars:[':4 0.1 r r r']}]}})
  const linked=await call('gp_reference',{ref:base.id,action:'bind',file:side.file,expectedSha256:base.sha256,
    points:[{bar:1,timeMs:0},{bar:1,position:1,timeMs:1000}]})
  const ref={ref:linked.id,action:'listen',durationMs:500}
  const first=await listen('gp_reference',{...ref,audioProfile:'standard'})
  assert.equal(first.delivery.clips[0].sampleRate,24000)
  const match=await listen('gp_reference',{...ref,audioProfile:'analysis'})
  assert.equal(match.data.outputSha256,first.data.outputSha256)
  assert.ok(Math.abs(match.data.sourceEvidence.estimatedHz-523)<1)
  const trial={refs:[base.id],audioProfile:'analysis'}
  const dry=await call('gp_audition',{...trial,dryRun:true})
  assert.ok(dry.dryRun&&!dry.audioDelivery)
  const measured=await listen('gp_audition',trial)
  const name=measured.data.clips[0].file
  assert.ok(measured.data.clips[0].sourceEvidence)
  const pathWav=path.join(output,name),master=fs.readFileSync(pathWav)
  const take=await listen('gp_audition',{...trial,audioProfile:'draft',cache:'only'})
  assert.equal(take.data.clips[0].file,name)
  const replay=await listen('gp_replay',{clipId:take.delivery.clips[0].clipId})
  assert.ok(master.equals(replay.clips[0]))
  const variants={ref:base.id,variants:[{name:'A'},{name:'B',mix:[{track:1,volume:3}]}]}
  const metrics=await listen('gp_variation_test',{...variants,audioProfile:'analysis'})
  const pair=await listen('gp_variation_test',{...variants,audioProfile:'standard',cache:'only',forceAudio:true})
  assert.equal(pair.clips.length,2)
  assert.ok(metrics.data.clips.every(c=>c.sourceEvidence))
  assert.deepEqual(metrics.data.versusFirst,pair.data.versusFirst)
  assert.ok(master.equals(fs.readFileSync(pathWav)))
})
