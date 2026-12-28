import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawnSync} from 'node:child_process'
import {pcmHeader} from '../wav.mjs'
import {connect} from './client.mjs'

const hz=24000
function tone(channels){
  const b=pcmHeader(2*hz*2*channels,hz,channels)
  for(let i=0;i<hz*2;i++) for(let c=0;c<channels;c++){
    const x=12000*Math.sin(2*Math.PI*(c?660:440)*i/hz)
    b.writeInt16LE(Math.round(x),44+2*(i*channels+c))
  }
  return b
}
function frequency(data){
  let crossings=0
  for(let i=46;i<data.length;i+=2)
    if(data.readInt16LE(i-2)<=0&&data.readInt16LE(i)>0) crossings++
  return crossings*data.readUInt32LE(24)*2/(data.length-44)
}
async function setup(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-wav-'))
  const client=await connect(home)
  t.after(async()=>{await client.c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {inbox}=await client.call('gp_status')
  fs.writeFileSync(path.join(inbox,'stereo.wav'),tone(2))
  fs.writeFileSync(path.join(inbox,'mono.wav'),tone(1))
  return {...client,inbox,listen:options=>client.call('gp_listen',{file:'stereo.wav',folder:'inbox',durationMs:2000,audio:false,...options})}
}

test('listen separates channels, retains source coordinates and verifies cached output',async t=>{
  const {c,listen,inbox}=await setup(t)
  const clip=await c.callTool({name:'gp_listen',arguments:{folder:'inbox',file:'stereo.wav',channel:'left'}})
  const pcm=Buffer.from(clip.content.find(o=>o.type==='audio').data,'base64')
  assert.ok(Math.abs(frequency(pcm)-440)<1)
  const opts={channel:'right',saveClip:true}
  const r=await listen(opts)
  assert.equal(r.audio,undefined)
  assert.equal(r.outputChannels,1)
  assert.deepEqual([r.sourceStartMs,r.sourceEndMs,r.outputMs],[0,2000,2000])
  assert.ok(Math.abs(frequency(fs.readFileSync(r.clipFile))-660)<1)
  assert.equal((await listen({...opts,cache:'only'})).cacheHit,true)
  await assert.rejects(listen({channel:'left',cache:'only'}),/No verified/)
  const tail=await listen({startMs:1930,channel:'mix'})
  assert.deepEqual([tail.outputMs,tail.outputChannels],[70,1])
  await assert.rejects(listen({startMs:2000}),/beyond end/)
  assert.equal((await listen({file:'mono.wav'})).outputChannels,1)
  await assert.rejects(listen({file:'mono.wav',channel:'right'}),/Mono/)
  const shifted=tone(2)
  shifted[50]^=1
  fs.writeFileSync(path.join(inbox,'stereo.wav'),shifted)
  await assert.rejects(listen({...opts,cache:'only'}),/No verified/)
})

const ffmpeg=spawnSync(process.env.GP8_FFMPEG||'ffmpeg',['-version'],{windowsHide:true}).status===0
test('half speed keeps pitch and resamples independently',{skip:!ffmpeg},async t=>{
  const {listen}=await setup(t)
  const args={channel:'left',speed:.5,sampleRate:16000,saveClip:true}
  const r=await listen(args)
  const f=frequency(fs.readFileSync(r.clipFile))
  t.diagnostic(JSON.stringify({inputMs:r.sourceDurationMs,outputMs:r.outputMs,hz:f}))
  assert.equal(r.sourceDurationMs,2000)
  assert.ok(Math.abs(r.outputMs-4000)<100)
  assert.ok(Math.abs(f-440)<4)
  assert.equal(r.outputSampleRate,16000)
  for(const change of [{speed:1},{sampleRate:12000}])
    await assert.rejects(listen({...args,...change,cache:'only'}),/No verified/)
})

test('missing FFmpeg leaves original-rate WAV listening available',async t=>{
  const old=process.env.GP8_FFMPEG
  process.env.GP8_FFMPEG=path.resolve(os.tmpdir(),'no-such-ffmpeg-for-gp8.exe')
  let client
  try{client=await setup(t)}finally{
    if(old===undefined) delete process.env.GP8_FFMPEG
    else process.env.GP8_FFMPEG=old
  }
  assert.equal((await client.listen({channel:'left'})).outputMs,2000)
  await assert.rejects(client.listen({speed:.5}),/needs FFmpeg/)
})
