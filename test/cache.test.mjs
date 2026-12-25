import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {renderer,hash} from '../render.mjs'
import {excerpt} from '../audition.mjs'
import {connect} from './client.mjs'

test('local cache maintenance with silent scores',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-cache-test-'))
  const {c,call}=await connect(home)
  t.after(async()=>{
    await c.close()
    assert.equal(path.dirname(fs.realpathSync(home)),fs.realpathSync(os.tmpdir()))
    fs.rmSync(home,{recursive:true,force:true})
  })
  const {inbox,output}=await call('gp_status')
  assert.equal(output,path.join(home,'output'))
  const bars=[':1 r',':1 r',':1 r']
  const score={title:'Silent A',bpm:120,tracks:[{name:'One',bars},{name:'Two',bars}]}
  const a=await call('gp_build',{score})
  const b=await call('gp_build',{score:{...score,title:'Silent B'}})
  const shared=await call('gp_audition',{refs:[a.id],audio:false})
  const hit=await call('gp_audition',{refs:[b.id],cache:'only',audio:false})
  assert.equal(hit.clips[0].file,shared.clips[0].file)
  const solo=await call('gp_audition',{refs:[a.id],track:2,audio:false})
  const full=await call('gp_render',{ref:a.id})
  const part=await call('gp_render',{ref:a.id,track:1})
  const other=await call('gp_render',{ref:b.id})
  const cli=(...args)=>spawnSync(process.execPath,[path.resolve(import.meta.dirname,'../cache.mjs'),...args],
    {env:{...process.env,GP8_HOME:home},encoding:'utf8',windowsHide:true})
  const read=(...args)=>{
    const r=cli(...args)
    assert.equal(r.status,0,r.stderr)
    return JSON.parse(r.stdout)
  }
  const out=name=>path.join(output,name)
  const pointer=key=>out('.gp-render-'+key+'.json')
  const original=fs.readFileSync(a.files.gp)
  const wav=fs.readFileSync(full.file)
  // Simulate desktop cache metadata with silent PCM. Never start GP8.
  const r=renderer('gp8',{output})
  const meta={source:r.source,scoreSha256:a.sha256,durationMs:full.durationMs,channels:full.channels,sampleRate:full.sampleRate}
  const native=r.publish(r.key('full',a.sha256),wav,meta)
  const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
  const clip=excerpt([original],{start:0,end:2,track:2},{python})
  const key=r.key(['excerpt-v1',0,1],hash(clip),2)
  const nativeSolo=r.publish(key,fs.readFileSync(out(solo.clips[0].file)),{durationMs:2000,batched:false})
  r.remember(r.key('ranges-v1',a.sha256,2),{from:0,to:1,start:0,end:2,key})
  const stale=r.publish(hash('old desktop stamp'),wav,meta)
  const unrelated=out(randomUUID()+'.preview.wav')
  fs.writeFileSync(unrelated,wav)
  const userWav=path.join(inbox,'reference.wav')
  fs.writeFileSync(userWav,wav)
  const copy=path.join(inbox,'copy.gp')
  fs.copyFileSync(a.files.gp,copy)
  const before=fs.readdirSync(output)
  const refs=[a.id,'copy.gp']
  let plan
  await t.test('default dry-run, byte-identical aliases and shared excerpt ownership',()=>{
    const single=read('--apply',a.id)
    assert.equal(single.sharedScores,1)
    assert.deepEqual(single.files,[])
    plan=read(...refs)
    assert.equal(plan.dryRun,true)
    assert.equal(plan.output,fs.realpathSync.native(output))
    assert.equal(plan.sharedRenders,1)
    const expected=[full.file,part.file,native.file,nativeSolo.file,out(solo.clips[0].file)].map(f=>path.basename(f))
    assert.deepEqual(plan.files.filter(x=>x.endsWith('.wav')).sort(),expected.sort())
    assert.equal(plan.totalBytes,plan.files.reduce((n,name)=>n+fs.statSync(out(name)).size,0))
    assert.deepEqual(fs.readdirSync(output),before)
  })
  await t.test('reject a linked data root even when its target is a valid cache',t=>{
    const link=path.join(home,'linked-root')
    try{fs.symlinkSync(home,link,process.platform==='win32'?'junction':'dir')}catch(e){
      if(['EPERM','EACCES','ENOTSUP'].includes(e.code)) return t.skip('Links unavailable: '+e.code)
      throw e
    }
    try{
      const result=spawnSync(process.execPath,[path.resolve(import.meta.dirname,'../cache.mjs'),'--apply',...refs],
        {env:{...process.env,GP8_HOME:link},encoding:'utf8',windowsHide:true})
      assert.equal(result.status,1)
      assert.match(result.stderr,/Unsafe, changed or unverified/)
      assert.deepEqual(fs.readdirSync(output),before)
    }finally{fs.unlinkSync(link)}
  })
  await t.test('reject linked audio before deleting anything',t=>{
    const link=out('linked.wav')
    try{fs.linkSync(full.file,link)}catch(e){
      if(['EPERM','EACCES','ENOTSUP'].includes(e.code)) return t.skip('Hard links unavailable: '+e.code)
      throw e
    }
    assert.notEqual(cli('--apply',...refs).status,0)
    fs.unlinkSync(link)
    assert.deepEqual(fs.readdirSync(output),before)
  })
  await t.test('reject traversal, partial selections and changed WAVs before deleting anything',()=>{
    for(const args of [[],[...refs,'../copy.gp'],[...refs,'missing.gp'],[...refs,'--all']])
      assert.notEqual(cli('--apply',...args).status,0)
    fs.appendFileSync(full.file,'tampered')
    assert.notEqual(cli('--apply',...refs).status,0)
    fs.writeFileSync(full.file,wav)
    assert.deepEqual(fs.readdirSync(output),before)
  })
  await t.test('forged range hints and pointer paths cannot authorize deletion',()=>{
    const group=renderer('preview',{}).key('ranges-v1',a.sha256,2)
    const index=out('.gp-ranges-'+group+'.json')
    const fake=(file,edit)=>{
      const original=fs.readFileSync(file)
      const value=JSON.parse(original)
      edit(value)
      fs.writeFileSync(file,JSON.stringify(value))
      assert.notEqual(cli('--apply',...refs).status,0)
      fs.writeFileSync(file,original)
      assert.deepEqual(fs.readdirSync(output),before)
    }
    fake(index,x=>x[0].key=other.key)
    fake(pointer(full.key),x=>x.file='../inbox/reference.wav')
    fake(pointer(full.key),x=>x.file=path.basename(other.file))
  })
  await t.test('apply only the validated plan, then remove the last shared reference',()=>{
    const result=read('--apply',...refs)
    assert.deepEqual(result,{...plan,dryRun:false})
    assert.deepEqual(fs.readdirSync(output),before.filter(name=>!plan.files.includes(name)))
    assert.deepEqual(read(...refs).files,[])
    const last=read('--apply',b.id)
    assert.ok(last.files.includes(shared.clips[0].file))
    for(const file of [a.files.gp,copy]) assert.deepEqual(fs.readFileSync(file),original)
    for(const file of [a.files.manifest,b.files.gp,b.files.manifest,pointer(stale.key)]) assert.ok(fs.existsSync(file))
    for(const file of [stale.file,unrelated,userWav]) assert.deepEqual(fs.readFileSync(file),wav)
  })
})
