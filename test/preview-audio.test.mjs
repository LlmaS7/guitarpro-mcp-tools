import test from 'node:test'
import assert from 'node:assert/strict'
import {pcmHeader,analyzeWav} from '../wav.mjs'
import {makePreview} from '../preview-audio.mjs'
import {reviewWindow} from '../audio-compare.mjs'

function signal(hz,channels,fn,frames=hz){
  const b=pcmHeader(frames*channels*2,hz,channels)
  for(let i=0;i<frames;i++) for(let c=0;c<channels;c++)
    b.writeInt16LE(Math.round(fn(i/hz,c,i)),44+(i*channels+c)*2)
  return b
}
const sine=(frequency,t)=>Math.sin(2*Math.PI*frequency*t)
// Measure an integer number of cycles away from the clip edges.
function amplitude(bytes,hz,freq){
  let sin=0,cos=0
  for(let i=hz/4;i<3*hz/4;i++){
    const v=bytes.readInt16LE(44+2*i)
    sin+=v*sine(freq,i/hz)
    cos+=v*Math.cos(2*Math.PI*freq*i/hz)
  }
  return Math.hypot(sin,cos)*4/hz
}

for(const [profile,hz] of [['draft',16000],['standard',24000]]){
  test(profile+' preserves level and timing, rejects out-of-band aliases and never changes source PCM',()=>{
    const src=signal(44100,2,t=>9000*sine(440,t)+3500*sine(.4*hz,t)+5000*sine(14000,t))
    const original=Buffer.from(src)
    const result=makePreview(src,profile),b=result.bytes
    assert.equal(result.profile,profile)
    assert.equal(b.length,44+hz*2)
    const {totalMs,channels,sampleRate,bits}=analyzeWav(b)
    assert.deepEqual([totalMs,channels,sampleRate,bits],[1000,1,hz,16])
    assert.ok(Math.abs(amplitude(b,hz,440)-9000)<2)
    assert.ok(Math.abs(amplitude(b,hz,.4*hz)-3500)<3)
    assert.ok(amplitude(b,hz,hz-14000)<2)
    assert.deepEqual(makePreview(src,profile).bytes,b)
    assert.strictEqual(makePreview(src,'original').bytes,src)
    assert.deepEqual(src,original)
    const pulse=signal(48000,1,(_t,_c,i)=>i===12000?26000:0,24017)
    const x=makePreview(pulse,profile).bytes
    assert.equal(x.length,44+2*Math.round(24017*hz/48000))
    let peak=0
    for(let i=0;i<(x.length-44)/2;i++) if(x.readInt16LE(44+2*i)>x.readInt16LE(44+2*peak)) peak=i
    assert.equal(peak,hz/4)
  })
}

test('low rates stay low, silence stays silent and constant signals have unit gain at both ends',()=>{
  const mono=signal(8000,1,()=>0)
  assert.strictEqual(makePreview(mono,'standard').bytes,mono)
  const stereo=signal(8000,2,()=>12345)
  assert.deepEqual(makePreview(stereo,'draft').bytes,signal(8000,1,()=>12345))
  for(const dc of [0,12345,-32768,32767]){
    assert.deepEqual(makePreview(signal(48000,2,()=>dc),'standard').bytes,signal(24000,1,()=>dc))
  }
})

test('unsafe stereo, out-of-band material and filtering overshoot fall back to untouched audio',()=>{
  for(const [src,reason] of [
    [signal(48000,4,()=>0),'multichannel'],
    [signal(48000,2,(t,c)=>c&&t>.49&&t<.55?0:6000*sine(440,t)),'channel-imbalance'],
    [signal(48000,2,(t,c)=>6000*sine(440,t)*(c&&t>.25&&t<.31?-1:1)),'phase-cancellation'],
    [signal(48000,1,t=>6000*sine(t<.8?440:14000,t)),'bandwidth-loss'],
    [signal(48000,1,t=>t<.5?-32000:32000),'clipping-risk']
  ]){
    const copy=Buffer.from(src)
    for(const profile of ['draft','standard']){
      const result=makePreview(src,profile)
      assert.equal(result.reason,reason)
      assert.equal(result.profile,'original')
      assert.strictEqual(result.bytes,src)
      assert.deepEqual(src,copy)
    }
  }
})

test('review evidence rejects high-frequency aliases and retains a simultaneous low tone',()=>{
  const evidence=b=>reviewWindow(analyzeWav(b,{},false,'review')).sourceEvidence
  for(const [hz,high] of [[44100,10500],[48000,11560],[96000,12440]]){
    const noise=signal(hz,1,t=>12000*sine(high,t))
    const unknown=evidence(noise)
    assert.equal(unknown.estimatedHz,null)
    assert.equal(unknown.confidence,0)
    assert.deepEqual(unknown.peakFrequenciesHz,[])
    assert.deepEqual(unknown.reviewMs,[{startMs:0,endMs:1000}])
    const mixture=signal(hz,1,t=>12000*sine(high,t)+8000*sine(110,t))
    const low=evidence(mixture)
    assert.ok(Math.abs(low.estimatedHz-110)<.1)
    assert.ok(low.confidence>.9)
  }
})

test('invalid formats and unknown profiles cannot be silently converted',()=>{
  const b=signal(44100,1,()=>0)
  assert.throws(()=>makePreview(b,'other'),/profile/)
  assert.throws(()=>makePreview(b.subarray(0,44),'standard'),/PCM16/)
  assert.throws(()=>makePreview(b.subarray(0,-1),'standard'),/frame/)
  b.writeUInt16LE(24,34)
  assert.throws(()=>makePreview(b,'draft'),/canonical/)
})
