import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import os from 'node:os'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
import {storage,pickRoot,safeDir,confined} from '../workspace.mjs'
import {paths,release,hash,signalCancel,clearSignal,inspectJob} from '../jobs.mjs'
import {renderer} from '../render.mjs'
import {sweep} from '../cleanup.mjs'
import {connect} from './client.mjs'

function setup(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-project-'))
  t.after(()=>{
    safeDir(home)
    assert.equal(path.dirname(fs.realpathSync.native(home)),fs.realpathSync.native(os.tmpdir()))
    fs.rmSync(home,{recursive:true,force:true})
  })
  return home
}
test('project directory resolution is independent of the installation',t=>{
  const project=setup(t),nested=path.join(project,'folder with spaces'),other=setup(t)
  fs.mkdirSync(nested)
  const uri=p=>({uri:pathToFileURL(p).toString()})
  assert.equal(pickRoot([uri(nested),uri(project)]),project)
  assert.equal(pickRoot([uri(other),uri(project)]),undefined)
  assert.equal(pickRoot([uri(import.meta.dirname)]),undefined)
  assert.equal(storage({},project).base,path.join(project,'.tmp','guitarpro-mcp'))
  assert.equal(storage({GP8_CLIENT_ROOT:project},nested).workspace,project)
  assert.equal(storage({GP8_CLIENT_ROOT:other,GP8_WORKSPACE:project},nested).workspace,project)
  assert.equal(storage({GP8_HOME:other,GP8_WORKSPACE:project},nested).base,other)
  assert.throws(()=>storage({GP8_HOME:import.meta.dirname}),/installation/)
  assert.throws(()=>storage({GP8_WORKSPACE:import.meta.dirname}),/outside/)
  assert.throws(()=>storage({GP8_HOME:'relative'}))
  for(const name of ['..','../file.wav','aux.gp','folder/file','file:stream','bad.'])
    assert.throws(()=>confined(project,name))
})

test('release only closed unmodified job-owned files',t=>{
  const base=setup(t),id=randomUUID(),p=paths(base,id)
  const bytes=Buffer.from('test input')
  safeDir(p.dir,true)
  fs.writeFileSync(p.receipt,JSON.stringify({schema:1,id,scoreSha256:hash(bytes)}))
  fs.writeFileSync(p.copy,bytes)
  const state={disposition:'closed'}
  fs.writeFileSync(p.events,JSON.stringify(state)+'\n')
  assert.equal(inspectJob(base,id).disposition,'closed')
  assert.equal(release(p,bytes,{disposition:'unknown'}),false)
  assert.equal(release(p,bytes,{disposition:'retained'}),false)
  fs.writeFileSync(p.copy,'user edit')
  assert.equal(release(p,bytes,state),false)
  fs.writeFileSync(p.copy,bytes)
  const other=path.join(p.dir,'note.txt')
  fs.writeFileSync(other,'keep')
  assert.equal(release(p,bytes,state),false)
  assert.equal(fs.readFileSync(other,'utf8'),'keep')
  fs.unlinkSync(other)
  fs.writeFileSync(p.file,'audio')
  assert.equal(release(p,bytes,state),false)
  assert.equal(release(p,bytes,{...state,wavVerified:true,audioSha256:hash('audio')}),true)
  assert.ok(!fs.existsSync(p.dir))
  signalCancel(base,id)
  assert.ok(fs.existsSync(p.cancel))
  clearSignal(base,id)
  assert.ok(!fs.existsSync(p.cancel))
  assert.throws(()=>paths(base,'..'))
})

test('automatic expiration verifies both receipt and WAV. Keep masters, edits, linked or unknown data',t=>{
  const home=setup(t),output=path.join(home,'output')
  fs.mkdirSync(output)
  const r=renderer('gp8',{output})
  const b=Buffer.alloc(44+1600)
  b.write('RIFF')
  b.writeUInt32LE(b.length-8,4)
  b.write('WAVEfmt ',8)
  b.writeUInt32LE(16,16)
  b.writeUInt16LE(1,20)
  b.writeUInt16LE(1,22)
  b.writeUInt32LE(8000,24)
  b.writeUInt32LE(16000,28)
  b.writeUInt16LE(2,32)
  b.writeUInt16LE(16,34)
  b.write('data',36)
  b.writeUInt32LE(1600,40)
  const put=k=>r.publish(hash(k),b,{batched:false,durationMs:100})
  const a=put('test'),edited=put('edited'),previous=put('new'),newest=put('new')
  const master=r.publish(hash('full'),b,{scoreSha256:hash('source')})
  const other=path.join(output,randomUUID()+'.gp8.wav')
  fs.writeFileSync(other,b)
  fs.appendFileSync(edited.file,'x')
  r.remember(hash('group'),{from:0,to:1,start:0,end:1,key:a.key})
  assert.equal(sweep(output).clips,0)
  assert.equal(sweep(output,Date.now()+16*60000).clips,1)
  assert.equal(fs.existsSync(previous.file),false)
  assert.equal(fs.existsSync(newest.file),true)
  assert.equal(sweep(output,Date.now()+25*3600000).clips,2)
  assert.ok(!fs.existsSync(a.file))
  assert.ok(fs.existsSync(master.file)&&fs.existsSync(edited.file)&&fs.existsSync(other))
  assert.ok(!fs.existsSync(path.join(output,'.gp-ranges-'+hash('group')+'.json')))
})

test('stdio job lifecycle, offline refusal and workspace isolation',async t=>{
  const home=setup(t),other=setup(t)
  const a=await connect(home),b=await connect(other)
  t.after(async()=>{await Promise.all([a.c.close(),b.c.close()])})
  const {id}=await a.call('gp_build',{score:{title:'Silent',bpm:120,tracks:[{name:'Rest',bars:[':1 r']}]}})
  const status=await a.call('gp_status')
  assert.equal(status.dataRoot,home)
  assert.equal(typeof status.desktop.ready,'boolean')
  assert.equal(status.desktop.closeExportFolder,process.env.GP8_CLOSE_EXPORT_FOLDER!=='0')
  assert.equal(status.audition.timeBasis,'score')
  assert.deepEqual(status.jobs,[])
  const {jobId}=await a.call('gp_render_start',{ref:id})
  await assert.rejects(b.call('gp_render_status',{jobId}),/UNKNOWN_JOB/)
  const finish=async id=>{
    for(let i=0;i<100;i++){
      const r=await a.call('gp_render_result',{jobId:id})
      if(['completed','cancelled','failed'].includes(r.status)) return r
      await new Promise(resolve=>setTimeout(resolve,100))
    }
    assert.fail('Timed out')
  }
  const complete=await finish(jobId)
  assert.equal(complete.status,'completed')
  assert.equal(complete.result.mode,'preview')
  const job=await a.call('gp_render_start',{ref:id,cache:'refresh'})
  await a.call('gp_render_cancel',{jobId:job.jobId})
  assert.equal((await finish(job.jobId)).status,'cancelled')
  const off=await a.call('gp_render_start',{ref:id,mode:'gp8',desktopMode:'offline'})
  const denied=await finish(off.jobId)
  assert.equal(denied.status,'failed')
  assert.equal(denied.error.code,'DESKTOP_OFFLINE')
  assert.deepEqual((await a.call('gp_status')).jobs,[])
})
