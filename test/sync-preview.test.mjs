import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {analyzeWav} from '../wav.mjs'
import {excerpt} from '../audition.mjs'
import {renderer,hash,auditionKeys} from '../render.mjs'
import {sweep} from '../cleanup.mjs'
import {connect} from './client.mjs'

const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
const fixture=(args,input)=>execFileSync(python,['-I','-B',path.join(import.meta.dirname,'sync-fixture.py'),...args],
  {input,windowsHide:true})
const known={status:'exact',startMs:250,endMs:2350,durationMs:2100,aligned:false,mixed:false}
const unknown={status:'unknown',startMs:null,endMs:null,durationMs:null,aligned:false,mixed:false}
const note={op:'replaceNote',track:1,bar:1,beat:1,string:1,fret:6}

test('score-time auditions with a GP8 recording',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-sync-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {output,inbox}=await call('gp_status')
  const build=async(first=':4 5.1 r r r')=>call('gp_build',{score:{title:'Single test tone',bpm:120,
    tracks:[{name:'Test',bars:[first,':1 r']},{name:'Silence',bars:[':1 r',':1 r']}]}})
  const base=await build()
  const attach=(ref,opts={},src=base.files.gp)=>{
    const dst=path.join(inbox,ref)
    fixture(['attach',src,dst,JSON.stringify(opts)])
    return fs.readFileSync(dst)
  }
  const ref='sync.gp'
  const before=attach(ref)
  const input={refs:[ref],startBar:1,count:1,preRollBars:0,cache:'refresh',audio:false}
  const listen=args=>call('gp_audition',{...input,...args})
  const sounds=async args=>{
    const result=await c.callTool({name:'gp_audition',arguments:{...input,...args,audio:true}})
    assert.equal(result.isError,undefined,result.content[0].text)
    return result.content.filter(v=>v.type==='audio').map(v=>Buffer.from(v.data,'base64'))
  }
  await t.test('MCP reports independent score and reference windows for each take',async()=>{
    const result=await listen()
    const [clip]=result.clips
    assert.equal(clip.timeBasis,'score')
    assert.equal(clip.scoreStartMs,0)
    assert.equal(clip.scoreDurationMs,2000)
    assert.equal(clip.endMs-clip.startMs,2000)
    assert.equal(clip.origin,'excerpt')
    assert.equal(clip.cacheHit,false)
    assert.deepEqual(clip.reference,known)
    assert.equal(clip.scoreSha256,hash(before))
    assert.equal(result.audio,undefined)
    const dry=await listen({mode:'gp8',desktopMode:'offline',dryRun:true,refs:[ref,base.id],
      ranges:[{startBar:1},{startBar:2}]})
    assert.equal(dry.wouldLaunch,false)
    assert.deepEqual(dry.windows.map(v=>v.reference.status),['exact','none','unknown','none'])
    assert.deepEqual(dry.windows[2].reference,unknown)
    assert.equal(dry.windows[2].scoreStartMs,2000)
    await assert.rejects(listen({timeBasis:'reference'}),/score/)
  })
  await t.test('native input drops recording, references and sync automations without altering the source',async()=>{
    const part=excerpt([before],{start:0,end:2},{python})
    fixture(['check'],part)
    fixture(['check'],excerpt([part,part],{start:0,end:2},{python}))
    const out=await call('gp_patch',{ref,edits:[note]})
    assert.deepEqual(out.changedBars,[1])
    fixture(['verify',path.join(inbox,ref),out.files.gp])
    assert.deepEqual((await listen({refs:[out.id]})).clips[0].reference,known)
  })
  await t.test('non-silent impulse is absent in all-rest and solo clips, and note PCM matches plain score',async()=>{
    const wav=fixture(['pulse'])
    const window=analyzeWav(wav,{startMs:250,durationMs:2100})
    assert.ok(window.peakDbFS>-1)
    assert.equal(window.candidates[0].ms,1000)
    const silent=await build(':1 r')
    attach('rest.gp',{},silent.files.gp)
    for(const args of [{refs:['rest.gp']},{track:2}]){
      const [pcm]=await sounds(args)
      assert.equal(analyzeWav(pcm).peakDbFS,null)
      assert.ok(pcm.subarray(44).every(n=>n===0))
    }
    const [plain,attached]=await sounds({refs:[base.id,ref]})
    assert.notEqual(analyzeWav(plain).peakDbFS,null)
    assert.deepEqual(attached,plain)
    assert.equal(analyzeWav(attached).totalMs,2000)
  })
  await t.test('ignore full WAV, legacy excerpts and poisoned hints for an unanchored recording',async()=>{
    const name='nosync.gp'
    const source=await build(':4 7.1 r r r')
    const raw=attach(name,{frames:[]},source.files.gp)
    const options={refs:[name],cache:'only'}
    const full=await call('gp_render',{ref:name})
    // Full SF2 renders may include a final partial audio block.
    assert.ok(Math.abs(full.durationMs-4000)<=2)
    assert.equal((await call('gp_render',{ref:name,cache:'only'})).cacheHit,true)
    const r=renderer('preview',{output})
    const part=excerpt([raw],{start:0,end:2},{python})
    const old=r.key(['excerpt-v1',0,1],hash(part))
    const wav=Buffer.from(analyzeWav(fs.readFileSync(full.file),{durationMs:2000},true).audio,'base64')
    r.publish(old,wav,{durationMs:2000,batched:false})
    const hint={from:0,to:1,start:0,end:2,key:old}
    r.remember(r.key('ranges-v1',hash(raw)),hint)
    const {group}=auditionKeys(r,hash(raw),undefined,true)
    r.remember(group,hint)
    const listing=fs.readdirSync(output)
    const miss=await listen({...options,dryRun:true})
    assert.equal(miss.cacheOnlyMiss,true)
    await assert.rejects(listen(options),/cache miss/)
    await assert.rejects(listen({...options,startBar:2}),/cache miss/)
    assert.deepEqual(fs.readdirSync(output),listing)
    const [clip]=(await listen({...options,cache:'reuse'})).clips
    assert.equal(clip.cacheHit,false)
    assert.equal(clip.origin,'excerpt')
    assert.notEqual(clip.file,path.basename(full.file))
    assert.deepEqual(clip.reference,unknown)
    assert.equal((await listen(options)).clips[0].file,clip.file)
    const fresh=(await listen({...options,cache:'refresh'})).clips[0]
    assert.equal(fresh.cacheHit,false)
    assert.notEqual(fresh.file,clip.file)
    assert.equal(fresh.origin,'excerpt')
  })
  await t.test('recompute offsets on a shared clip; range and track context still participate in the key',async()=>{
    const moved='moved.gp'
    attach(moved,{padding:-22050,enabled:false})
    const full=await call('gp_render',{ref})
    assert.equal(fs.existsSync(full.file),true)
    const fullLength=await listen({count:2,cache:'refresh',track:1})
    const narrow=await listen({track:1,cache:'only'})
    assert.equal(narrow.clips[0].origin,'excerpt')
    assert.equal(narrow.clips[0].file,fullLength.clips[0].file)
    assert.equal(narrow.clips[0].totalMs,4000)
    assert.equal(narrow.clips[0].endMs-narrow.clips[0].startMs,2000)
    assert.deepEqual(narrow.clips[0].reference,known)
    await assert.rejects(listen({refs:[moved],track:1,cache:'only'}),/cache miss/)
    const [newClip]=(await listen()).clips
    const [first,second]=(await listen({refs:[ref,moved],cache:'only'})).clips
    assert.equal(first.file,newClip.file)
    assert.equal(first.file,second.file)
    assert.deepEqual(first.reference,known)
    assert.deepEqual(second.reference,{...known,startMs:500,endMs:2600})
    const batch=await listen({refs:[ref,moved],ranges:[{startBar:1},{startBar:2}]})
    assert.equal(batch.uniqueMisses,2)
    assert.deepEqual(batch.clips.map(c=>c.reference.status),['exact','exact','unknown','unknown'])
    assert.deepEqual(batch.clips.map(c=>c.scoreStartMs),[0,0,2000,2000])
    await assert.rejects(listen({startBar:2,preRollBars:1,cache:'only'}),/cache miss/)
    await assert.rejects(listen({mode:'gp8',cache:'only'}),/cache miss/)
  })
  await t.test('invalid sync map is unknown; unsupported structure still rejects before a cache hit',async()=>{
    attach('reverse.gp',{frames:[92610,0]})
    assert.deepEqual((await listen({refs:['reverse.gp']})).clips[0].reference,unknown)
    for(const [name,opts,reason] of [
      ['unknown',{kind:'UnknownController'},/Unsupported automation/],
      ['repeat',{flag:'Repeat'},/linear playback/],
      ['free',{flag:'FreeTime'},/linear playback/],
      ['ramp',{ramp:true},/ramp/],
      ['shared',{shared:true},/shared/]
    ]){
      const file=name+'.gp'
      attach(file,opts)
      await assert.rejects(listen({refs:[file],cache:'only'}),reason)
    }
  })
  await t.test('rank only caller-aligned WAVs and equal-duration takes',async()=>{
    const file='pulse.wav'
    fs.writeFileSync(path.join(inbox,file),fixture(['pulse']))
    const {refs,...settings}=input
    const args={...settings,ref,variants:[{name:'Control'},{name:'Changed',edits:[note]}]}
    const rank=extra=>call('gp_variation_test',{...args,...extra})
    const trial=await rank({})
    assert.deepEqual(trial.clips.map(c=>c.reference),[known,known])
    const references=[{file:trial.clips[0].file}]
    const result=await rank({references,cache:'only'})
    assert.equal(result.ranking[0].windowMs,2000)
    assert.equal(result.ranking[0].alignment,'caller-supplied')
    await assert.rejects(rank({references:[{file,folder:'inbox',startMs:250}]}),/separately aligned/)
    const slower={name:'Slower',edits:[{op:'setAutomation',track:1,bar:1,type:'Tempo',value:100}]}
    await assert.rejects(rank({references,variants:[args.variants[0],slower]}),/equal score durations/)
  })
  await t.test('manual cleanup respects cache-only ownership and expiry prunes v2 hints',async()=>{
    await call('gp_render',{ref})
    const clean=target=>JSON.parse(execFileSync(process.execPath,[path.join(import.meta.dirname,'../cache.mjs'),
      '--apply',target],{env:{...process.env,GP8_HOME:home},windowsHide:true}))
    // Keep these two clips independent of all other tests via a unique pitch.
    const source=await build(':4 9.1 r r r')
    attach('a.gp',{},source.files.gp)
    const other=attach('b.gp',{padding:0},source.files.gp)
    const [clip]=(await listen({refs:['a.gp']})).clips
    const [hit]=(await listen({refs:['b.gp'],cache:'only'})).clips
    assert.equal(clip.file,hit.file)
    assert.equal(clean('a.gp').sharedRenders,1)
    assert.ok(fs.existsSync(path.join(output,clip.file)))
    assert.ok(clean('b.gp').files.includes(clip.file))
    const fresh=(await listen({refs:['b.gp']})).clips[0]
    const {group}=auditionKeys(renderer('preview',{}),hash(other),undefined,true)
    const hint=path.join(output,'.gp-ranges-'+group+'.json')
    assert.ok(fs.existsSync(hint))
    assert.ok(sweep(output,Date.now()+25*3600000).clips>0)
    assert.equal(fs.existsSync(hint),false)
    assert.equal(fs.existsSync(path.join(output,fresh.file)),false)
    assert.equal((await call('gp_render',{ref,cache:'only'})).cacheHit,true)
  })
  assert.deepEqual(fs.readFileSync(path.join(inbox,ref)),before)
  assert.equal(hash(fs.readFileSync(base.files.gp)),base.sha256)
})
