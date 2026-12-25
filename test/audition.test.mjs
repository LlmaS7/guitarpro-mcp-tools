import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {connect} from './client.mjs'

const bars=Array(7).fill(':4 0.1 r r r')
const score={title:'Level test',bpm:120,tracks:[{name:'Guitar',bars},{name:'Rest',bars:bars.map(()=>':1 r')}]}

test('MCP audition and cache',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-review-'))
  const a=await connect(home)
  const b=await connect(home)
  t.after(async()=>{await Promise.all([a.c.close(),b.c.close()]);fs.rmSync(home,{recursive:true,force:true})})
  const {inbox,output}=await a.call('gp_status')
  const {id,files}=await a.call('gp_build',{score})
  const original=fs.readFileSync(files.gp)
  const changed=async(start,bar)=>(await a.call('gp_revise',{id,edits:[{track:1,start,bars:[bar]}]})).id
  const other=await changed(3,':1 r')
  const input={refs:[id,other],startBar:3,count:2}
  const audition=args=>a.call('gp_audition',{...input,...args})
  let first
  await t.test('GP8 batch preflight without GP8 launch or writes',async()=>{
    const before=fs.readdirSync(output)
    const info=await audition({mode:'gp8',dryRun:true,refs:[id,other,id,other]})
    assert.equal(info.uniqueMisses,2)
    assert.equal(info.wouldLaunch,true)
    assert.equal(typeof info.desktop.installed,'boolean')
    assert.ok([true,false,null].includes(info.desktop.running))
    const only=await a.call('gp_render',{ref:id,mode:'gp8',cache:'only',dryRun:true})
    assert.equal(only.wouldLaunch,false)
    assert.equal(only.cacheOnlyMiss,true)
    assert.equal(only.desktop,undefined)
    await assert.rejects(audition({mode:'gp8',cache:'only'}),/miss/)
    assert.deepEqual(fs.readdirSync(output),before)
  })
  await t.test('separate ordered audio clips, no metadata duplicates, no master mutations',async()=>{
    const r=await a.c.callTool({name:'gp_audition',arguments:input})
    first=r.structuredContent
    assert.equal(r.isError,undefined,r.content[0].text)
    assert.equal(first.nativeExports,0)
    assert.equal(first.uniqueMisses,2)
    assert.equal(first.clips[0].scoreStartMs,4000)
    assert.ok(first.versusFirst[0].rmsDeltaDb < -2)
    const sounds=r.content.filter(v=>v.type==='audio')
    assert.equal(sounds.length,2)
    assert.equal(first.audio,undefined)
    for(const [i,clip] of first.clips.entries()){
      assert.equal(clip.audio,undefined)
      assert.equal(clip.totalMs,4000)
      assert.deepEqual(fs.readFileSync(path.join(output,clip.file)),Buffer.from(sounds[i].data,'base64'))
    }
    assert.deepEqual(original,fs.readFileSync(files.gp))
  })
  await t.test('range reuse across clients and smaller windows',async()=>{
    const r=await b.call('gp_audition',{...input,startBar:4,count:1,cache:'only',audio:false})
    assert.equal(r.cacheHits,2)
    assert.equal(r.clips[0].file,first.clips[0].file)
    assert.equal(r.clips[0].startMs,2000)
    assert.equal(r.clips[0].endMs,4000)
    assert.equal(r.versusFirst[0].rmsDeltaDb,0)
  })
  await t.test('changes outside the excerpt reuse audio, pre-roll or mix changes invalidate it',async()=>{
    const after=await changed(7,':1 r'), prior=await changed(2,':1 r')
    const mix=await a.call('gp_mix',{ref:id,edits:[{track:1,volume:1}]})
    const r=await audition({refs:[after],cache:'only',audio:false})
    assert.equal(r.cacheHits,1)
    assert.equal(r.clips[0].file,first.clips[0].file)
    for(const ref of [prior,mix.id]) await assert.rejects(audition({refs:[ref],cache:'only'}),/miss/)
    assert.equal((await audition({refs:[id],track:2})).clips[0].peakDbFS,null)
    await assert.rejects(audition({refs:[id],mode:'gp8',cache:'only'}),/miss/)
  })
  await t.test('AB between an inbox reference and output clip, independent offsets',async()=>{
    fs.copyFileSync(path.join(output,first.clips[0].file),path.join(inbox,'reference.wav'))
    const args={left:{file:'reference.wav',folder:'inbox',startMs:2000},right:{file:first.clips[0].file},durationMs:1000}
    const r=await b.c.callTool({name:'gp_ab_compare',arguments:args})
    assert.equal(r.content.filter(x=>x.type==='audio').length,2)
    assert.equal(r.structuredContent.clips[0].startMs,2000)
    assert.equal(r.structuredContent.clips[1].startMs,0)
    assert.equal(r.structuredContent.clips[0].sha256,r.structuredContent.clips[1].sha256)
    await assert.rejects(a.call('gp_ab_compare',{...args,right:{file:'../x.wav'}}))
    await assert.rejects(a.call('gp_ab_compare',{...args,right:{file:'untrusted.wav'}}),/basename/)
  })
  await t.test('full WAV cache, narrower audition, hash rejection, refresh and missing audio',async()=>{
    const ref=id
    const r=await a.call('gp_render',{ref})
    assert.equal(r.cacheHit,false)
    const hit=await b.call('gp_render',{ref,cache:'only'})
    assert.equal(hit.file,r.file)
    assert.equal(hit.cacheHit,true)
    const win=await audition({refs:[id],cache:'only',startBar:6,count:1})
    assert.equal(win.clips[0].origin,'full')
    assert.equal(win.clips[0].startMs,10000)
    assert.equal(win.clips[0].endMs,12000)
    fs.appendFileSync(r.file,'changed')
    await assert.rejects(a.call('gp_render',{ref,cache:'only'}),/verified/)
    const fresh=await b.call('gp_render',{ref})
    assert.notEqual(fresh.file,r.file)
    const newer=await a.call('gp_render',{ref,cache:'refresh'})
    assert.notEqual(fresh.file,newer.file)
    assert.equal(fresh.sha256,newer.sha256)
    fs.unlinkSync(newer.file)
    await assert.rejects(a.call('gp_render',{ref,cache:'only'}),/verified/)
    assert.equal((await a.call('gp_render',{ref,mode:'gp8',dryRun:true})).cacheHit,false)
  })
  await t.test('different tempos, exact duplicate folding and four native takes',async()=>{
    const refs=[id,other,(await a.call('gp_revise',{id,bpm:100})).id,(await a.call('gp_revise',{id,bpm:144})).id]
    const check=await audition({refs,mode:'gp8',dryRun:true,cache:'refresh'})
    assert.equal(check.uniqueMisses,4)
    const offline=await audition({refs:[refs[2],refs[3],refs[2]],audio:false,cache:'refresh'})
    assert.equal(offline.uniqueMisses,2)
    assert.deepEqual(offline.clips.map(c=>c.totalMs),[4800,3333,4800])
    assert.equal(offline.clips[0].file,offline.clips[2].file)
  })
  await t.test('out-of-bounds requests and mutated source rejection',async()=>{
    for(const args of [{refs:[]},{startBar:0},{startBar:7,count:2},{track:3},{startBar:1,count:6},{preRollBars:5}])
      await assert.rejects(audition(args))
    fs.appendFileSync(files.gp,'changed')
    await assert.rejects(audition({cache:'only'}),/changed/)
  })
})
