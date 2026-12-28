// node test/audio-bench.mjs [--baseline path/to/installed/2.0/checkout]
// Compare actual MCP attachment bytes. No DAW, client logs or user recordings.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {parseArgs} from 'node:util'
import {connect} from './client.mjs'
import {serverEntry} from '../config.mjs'
import {pcmHeader,analyzeWav} from '../wav.mjs'
import {observations} from '../audio-compare.mjs'
import {hash} from '../jobs.mjs'

const {values:{baseline}}=parseArgs({options:{baseline:{type:'string'}}})
const hz=44100,tone=537,source=pcmHeader(hz*2*4,hz,2)
// Two seconds, one gated calibration tone, different levels in L and R.
for(let i=hz/5;i<hz*1.8;i++){
  const sample=Math.sin(2*Math.PI*tone*i/hz)
  source.writeInt16LE(Math.round(sample*10000),44+i*4)
  source.writeInt16LE(Math.round(sample*8000),46+i*4)
}
const digest=hash(source),sourceInfo=analyzeWav(source)
const plan=['analysis','draft','draft','standard','standard','original']
const side={folder:'inbox',file:'probe.wav'}

function inspect(bytes,profile){
  const info=analyzeWav(bytes,{},false,true)
  const {estimatedHz,risesMs}=observations(info).summary
  assert.equal(info.sampleRate,{draft:16000,standard:24000,original:hz}[profile])
  assert.equal(info.channels,profile==='original'?2:1)
  assert.equal(info.totalMs,2000)
  assert.ok(Math.abs(estimatedHz-tone)<.2,'Calibration pitch drift')
  assert.ok(Math.abs(risesMs[0]-200)<=info.resolutionMs,'Onset shifted by more than one analysis frame')
  assert.ok(Math.abs(info.rmsDbFS-sourceInfo.rmsDbFS)<.1,'Unexpected gain change')
  if(profile==='original') assert.ok(bytes.equals(source),'Original PCM changed')
  return {estimatedHz,riseMs:risesMs[0],sampleRate:info.sampleRate,channels:info.channels}
}

async function run(mode){
  const legacy=mode==='full'
  const profiles=mode==='profiled'?plan:plan.map(()=>'original')
  const entry=serverEntry()
  if(legacy&&baseline) entry.args=[path.resolve(baseline,'server.mjs')]
  entry.env.GP8_DESKTOP='offline'
  const tmp=fs.realpathSync.native(os.tmpdir())
  const home=fs.mkdtempSync(path.join(tmp,'gp-audio-bench-'))
  let client
  try{
    client=await connect(home,entry)
    const {inbox,output,version}=await client.call('gp_status')
    assert.equal(inbox,path.join(home,'inbox'))
    assert.equal(output,path.join(home,'output'))
    const file=path.join(inbox,side.file)
    fs.writeFileSync(file,source,{flag:'wx'})
    const rows=[]
    let saved
    for(const [i,profile] of profiles.entries()){
      const options=legacy?{audio:true}:mode==='default'?{}:{audioProfile:profile}
      const r=await client.c.callTool({name:'gp_listen',arguments:{
        ...side,durationMs:2000,saveClip:true,cache:i?'only':'reuse',...options
      }})
      assert.ok(!r.isError,r.content[0].text)
      const m=r.structuredContent
      saved??=m.clipName
      assert.equal(m.cacheHit,i>0)
      assert.equal(m.clipName,saved)
      assert.equal(m.outputSha256,digest)
      assert.equal(m.sha256,digest)
      for(const key of ['channels','sampleRate','startMs','endMs','rmsDbFS','peakDbFS','candidates'])
        assert.deepEqual(m[key],sourceInfo[key],key+' should describe the source')
      const clips=r.content.filter(item=>item.type==='audio')
      const send=legacy||profile!=='analysis'&&profile!==profiles[i-1]
      assert.equal(clips.length,Number(send))
      const metadata=send?inspect(Buffer.from(clips[0].data,'base64'),profile):{}
      rows.push({profile:legacy?'full':profile,base64Bytes:clips[0]?.data.length??0,...metadata})
    }
    const sent=rows.reduce((sum,row)=>sum+row.base64Bytes,0)
    let forcedReplayBytes=0
    if(!legacy){
      const total=async()=>(await client.call('gp_status')).audioTransfer.sentBase64Bytes
      assert.equal(await total(),sent)
      // Measure an extra full-quality replay separately from the six-call workload.
      const replay=await client.c.callTool({name:'gp_listen',arguments:{
        ...side,durationMs:2000,cache:'only',audioProfile:'original',forceAudio:true
      }})
      assert.ok(!replay.isError,replay.content[0].text)
      const block=replay.content.find(item=>item.type==='audio')
      assert.ok(block&&Buffer.from(block.data,'base64').equals(source))
      forcedReplayBytes=block.data.length
      assert.equal(await total(),sent+forcedReplayBytes)
    }
    assert.ok(fs.readFileSync(file).equals(source))
    assert.ok(fs.readFileSync(path.join(output,saved)).equals(source))
    const comparison=await client.call('gp_audio_compare',{left:side,right:{file:saved},durationMs:2000})
    assert.equal(comparison.centsDelta,0)
    assert.equal(comparison.rises.medianLagMs,0)
    assert.equal(comparison.totalIssues,0)
    return {version,sent,rows,comparison,forcedReplayBytes}
  }finally{
    await client?.c.close()
    assert.equal(path.dirname(fs.realpathSync.native(home)),tmp)
    fs.rmSync(home,{recursive:true,force:true})
  }
}

const before=await run('full'),defaults=await run('default'),after=await run('profiled')
assert.deepEqual(defaults.comparison,before.comparison)
assert.equal(defaults.sent*plan.length,before.sent)
assert.deepEqual(after.comparison,before.comparison)
assert.ok(after.sent<before.sent)
console.log(JSON.stringify({fixture:'2 s stereo calibration tone, six calls, Base64 attachments only',
  baseline:before.version,version:after.version,allFullBytes:before.sent,
  defaultBytes:defaults.sent,defaultReductionPct:Number((100*(1-defaults.sent/before.sent)).toFixed(2)),
  profiledBytes:after.sent,profiledReductionPct:Number((100*(1-after.sent/before.sent)).toFixed(2)),steps:after.rows,
  extraForcedReplayBytes:after.forcedReplayBytes},null,2))
