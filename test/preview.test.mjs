import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {connect} from './client.mjs'

const bars=(i,bar)=>Array.from({length:4},(_,j)=>i===j?bar:':1 r')
const band={title:'Four tracks',bpm:120,tracks:[
  {name:'Clean',program:27,bars:bars(0,':4 0.1 r r r')},
  {name:'Drive',program:30,bars:bars(1,':4 3.2 r r r')},
  {name:'Bass',program:33,tuning:['G2','D2','A1','E1'],bars:bars(2,':4 0.4 r r r')},
  {name:'Kit',type:'percussion',bars:bars(3,':4 (36 38 42) r r r')}
]}
function peaks(file){
  const b=fs.readFileSync(file)
  assert.equal(b.toString('ascii',0,4),'RIFF')
  assert.equal(b.readUInt32LE(4),b.length-8)
  assert.equal(b.readUInt32LE(40),b.length-44)
  assert.equal(b.readUInt32LE(24),44100)
  assert.equal(b.readUInt16LE(22),2)
  return band.tracks.map((_,i)=>{
    let peak=0
    const start=44+4*44100*2*i
    for(let j=start;j<start+44100*4;j+=2) peak=Math.max(peak,Math.abs(b.readInt16LE(j)))
    return peak
  })
}
test('band round trip, WAV and channel strip edits via stdio',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-preview-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {output,inbox}=await call('gp_status')
  const original=await call('gp_build',{score:band})
  const ref=original.id
  const readKit=async ref=>(await call('gp_inspect',{ref,track:4,start:4,count:1})).detail[0].voices[0].beats[0].notes.map(n=>n.midi)
  assert.deepEqual(await readKit(ref),[36,38,42])
  const revised=await call('gp_revise',{id:ref,edits:[{track:4,start:4,bars:[':4 (36 42) r r r']}]})
  assert.deepEqual(await readKit(revised.id),[36,42])
  const initial=fs.readdirSync(output)
  const mix=(await call('gp_mix',{ref})).mix
  assert.equal(mix[0].sounds[0].program,'27')
  const edits=[{track:1,volume:5,pan:4}]
  await call('gp_mix',{ref,edits,dryRun:true})
  const dry=await call('gp_render',{ref,dryRun:true})
  assert.equal(dry.file,undefined)
  await assert.rejects(call('gp_render',{ref,mode:'rse'}))
  await assert.rejects(call('gp_mix',{ref,edits:[...edits,...edits]}))
  await assert.rejects(call('gp_mix',{ref,edits:[{track:5,volume:8}]}))
  assert.deepEqual(fs.readdirSync(output),initial)
  const a=await call('gp_render',{ref})
  await t.test('MCP audio carries an exact slice without duplicating base64 in metadata',async()=>{
    const file=path.basename(a.file)
    const r=await c.callTool({name:'gp_listen',arguments:{file,startMs:100,durationMs:500}})
    const clip=r.content.find(x=>x.type==='audio')
    assert.equal(clip.mimeType,'audio/wav')
    assert.equal(r.structuredContent.audio,undefined)
    const b=Buffer.from(clip.data,'base64')
    assert.equal(b.length,44+88200)
    assert.deepEqual(b.subarray(44),fs.readFileSync(a.file).subarray(44+17640,44+17640+88200))
    await assert.rejects(call('gp_listen',{file:'../x.wav'}))
    await assert.rejects(call('gp_listen',{file,startMs:999999}))
    await assert.rejects(call('gp_render',{ref,mode:'gp8',track:1}))
  })
  assert.equal(a.mode,'preview')
  assert.equal(a.nativeRse,false)
  assert.equal(a.sha256,dry.sha256)
  assert.ok(Math.abs(a.durationMs-8000)<10)
  const before=peaks(a.file)
  assert.ok(before.every(p=>p>100))
  const kit=await call('gp_render',{ref,track:4})
  assert.deepEqual(peaks(kit.file),[0,0,0,before[3]])
  await assert.rejects(call('gp_render',{ref,track:5}),/outside/)
  fs.copyFileSync(original.files.gp,path.join(inbox,'band.gp'))
  const next=await call('gp_mix',{ref:'band.gp',edits})
  assert.deepEqual(next.mix,[{...mix[0],volume:5,pan:4},...mix.slice(1)])
  assert.equal((await call('gp_compare',{ref,other:next.id})).changedCount,0)
  assert.equal((await call('gp_inspect',{ref:'band.gp'})).sha256,original.sha256)
  const b=await call('gp_render',{ref:next.id})
  const after=peaks(b.file)
  t.diagnostic(JSON.stringify({durationMs:a.durationMs,before,after,clippedSamples:a.clippedSamples}))
  assert.ok(after[0]<before[0])
  assert.deepEqual(after.slice(1),before.slice(1))
  assert.notEqual(a.file,b.file)
  assert.equal((await call('gp_render',{ref:next.id,dryRun:true})).sha256,b.sha256)
  const silent=await call('gp_build',{score:{title:'Rest',bpm:120,tracks:[{name:'Rest',bars:[':1 r']}]}})
  assert.equal((await call('gp_render',{ref:silent.id,dryRun:true})).silent,true)
})
