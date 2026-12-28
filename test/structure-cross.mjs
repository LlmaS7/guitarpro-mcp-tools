// Optional integration check. Pass a built reference checkout as the sole
// argument and supply ffprobe/ffmpeg on PATH for the peer's audio_attach.
import assert from 'node:assert/strict'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {connect} from './client.mjs'
import {hash} from '../jobs.mjs'
import {pcmHeader} from '../wav.mjs'

const peerEntry=path.resolve(process.argv[2],'dist/server.mjs')
const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-structure-peer-')),lib=path.join(home,'library')
fs.mkdirSync(lib)
process.env.GP8_DESKTOP='offline'
const peer=new Client({name:'structure-check',version:'1.0.0'})
const {call,c}=await connect(path.join(home,'test'))
async function run(name,args){
  const r=await peer.callTool({name,arguments:args})
  if(r.isError) throw Error(r.content[0].text)
  return r.structuredContent??JSON.parse(r.content[0].text)
}
const read=file=>run('score_read',{path:file,count:4})
try{
  await peer.connect(new StdioClientTransport({command:process.execPath,args:[peerEntry,'--root',lib]}))
  const {inbox,version}=await call('gp_status')
  const ref='peer.gp'
  await run('score_create',{path:ref,bars:2,tempo:120,tracks:[{instrument:'guitar'}]})
  await run('music_write',{path:ref,revision:(await read(ref)).revision,
    parts:[{bar:2,beats:[{duration:1,notes:[{string:1,fret:5}]}]}]})
  const source=path.join(lib,ref),before=await read(ref)
  const sha=hash(fs.readFileSync(source))
  fs.copyFileSync(source,path.join(inbox,ref))
  const operations=[{op:'insertBars',bar:2},{op:'addTrack',instrument:'bass',name:'Bass'},
    {op:'setTempo',bar:2,bpm:90},{op:'setTempo',bar:3,bpm:120}]
  const r=await call('gp_structure',{ref,expectedSha256:sha,dryRun:false,operations})
  fs.copyFileSync(r.files.gp,path.join(lib,'out.gp'))
  const out=await read('out.gp')
  assert.deepEqual([out.trackCount,out.barCount],[2,3])
  assert.equal(out.tracks[1].program,33)
  assert.deepEqual(out.tracks[1].tuning,[28,33,38,43])
  assert.deepEqual(out.bars.map(b=>b.tempos[0].bpm),[120,90,120])
  assert.deepEqual(out.bars[2].parts[0].voices,before.bars[1].parts[0].voices)
  const back=await call('gp_structure',{ref:r.id,expectedSha256:r.sha256,dryRun:false,
    operations:[{op:'deleteTrack',track:2},{op:'deleteBars',bar:2}]})
  fs.copyFileSync(back.files.gp,path.join(lib,'back.gp'))
  const restored=await read('back.gp')
  assert.deepEqual(restored.tracks,before.tracks)
  assert.equal(restored.barCount,2)
  assert.deepEqual(restored.bars[1].parts,before.bars[1].parts)
  assert.equal(hash(fs.readFileSync(source)),sha)
  const wav=pcmHeader(10*16000*2,16000,1)
  wav.writeInt16LE(30000,44+16000*2)
  fs.writeFileSync(path.join(lib,'pulse.wav'),wav)
  await run('audio_attach',{path:ref,revision:before.revision,source:'pulse.wav',
    points:[{bar:1,timeMs:250},{bar:2,timeMs:2350}],saveAs:'marked.gp'})
  const marked=path.join(lib,'marked.gp'),digest=hash(fs.readFileSync(marked))
  fs.copyFileSync(marked,path.join(inbox,'marked.gp'))
  const rebuilt=await call('gp_structure',{ref:'marked.gp',expectedSha256:digest,dryRun:false,
    referencePolicy:'rebuild',operations:[operations[0]]})
  fs.copyFileSync(rebuilt.files.gp,path.join(lib,'rebuilt.gp'))
  const info=async file=>(await run('audio_info',{path:file})).backing
  const a=await info('marked.gp'),b=await info('rebuilt.gp')
  const originalAnchorsMs=a.syncPoints.items.map(p=>p.timeMs)
  const rebuiltAnchorsMs=b.syncPoints.items.map(p=>p.timeMs)
  assert.deepEqual(originalAnchorsMs,[250,2350])
  assert.deepEqual(rebuiltAnchorsMs,[250,2250,4250])
  assert.equal(b.embedded,true)
  assert.equal(b.assetPath,a.assetPath)
  assert.equal(b.sizeBytes,wav.length)
  assert.equal(hash(fs.readFileSync(marked)),digest)
  console.log(JSON.stringify({pass:true,version,peer:peer.getServerVersion(),input:sha,
    output:r.sha256,restored:back.sha256,originalPreserved:true,retainedNotes:true,
    programs:out.tracks.map(t=>t.program),tempos:out.bars.map(b=>b.tempos[0].bpm),
    originalAnchorsMs,rebuiltAnchorsMs,retainedBackingBytes:b.sizeBytes,
    mapping:r.mapping,tracksAfterDeletion:restored.trackCount,barsAfterDeletion:restored.barCount},null,2))
}finally{
  await Promise.allSettled([c.close(),peer.close()])
  assert.equal(path.dirname(fs.realpathSync.native(home)),fs.realpathSync.native(os.tmpdir()))
  fs.rmSync(home,{recursive:true,force:true})
}
