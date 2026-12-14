import test from 'node:test'
import assert from 'node:assert/strict'
import {analyzeWav} from '../wav.mjs'
import {connect} from './client.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
function wav(bits=16,type=1){
  const stride=bits/8*2
  const b=Buffer.alloc(44+8000*stride)
  b.write('RIFF')
  b.writeUInt32LE(b.length-8,4)
  b.write('WAVEfmt ',8)
  b.writeUInt32LE(16,16)
  b.writeUInt16LE(type,20)
  b.writeUInt16LE(2,22)
  b.writeUInt32LE(8000,24)
  b.writeUInt32LE(8000*stride,28)
  b.writeUInt16LE(stride,32)
  b.writeUInt16LE(bits,34)
  b.write('data',36)
  b.writeUInt32LE(b.length-44,40)
  return b
}
for(const [bits,type] of [[16,1],[24,1],[32,1],[32,3]]){
  test('stereo impulse '+bits+' type '+type,()=>{
    const b=wav(bits,type)
    assert.equal(analyzeWav(b).candidateCount,0)
    const p=44+bits/8*2*4000
    if(type===3)b.writeFloatLE(1,p)
    else b.writeIntLE(2**(bits-1)-1,p,bits/8)
    const x=analyzeWav(b,{startMs:350})
    assert.equal(x.candidates[0].ms,500)
    assert.equal(x.nearClipSamples,1)
  })
}
test('reject truncated WAV',()=>assert.throws(()=>analyzeWav(wav().subarray(0,50)),/Truncated/))
test('inspect a silent WAV over stdio',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp8-wav-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {inbox}=await call('gp_status')
  fs.writeFileSync(path.join(inbox,'silent.wav'),wav())
  const x=await call('gp_audio_cues',{file:'silent.wav'})
  assert.equal(x.candidateCount,0)
  assert.equal(x.totalMs,1000)
  assert.equal(x.peakDbFS,null)
})
