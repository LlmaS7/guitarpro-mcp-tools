import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {safeDir} from '../workspace.mjs'
import {markExcerpt} from '../cleanup.mjs'
import {storageUsage} from '../storage-usage.mjs'

function fixture(t){
  const parent=fs.realpathSync.native(os.tmpdir())
  const base=fs.mkdtempSync(path.join(parent,'gp-usage-'))
  t.after(()=>{
    safeDir(base)
    assert.equal(path.dirname(fs.realpathSync.native(base)),parent)
    fs.rmSync(base,{recursive:true,force:true})
  })
  function write(name,data){
    const file=path.join(base,name)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,data)
    return file
  }
  return {base,write}
}

test('counts logical bytes in three data directories and counts a marked WAV only once',t=>{
  const {base,write}=fixture(t)
  assert.deepEqual(storageUsage(base),{
    inboxBytes:0,outputBytes:0,jobsBytes:0,totalBytes:0,temporaryClipBytes:0,temporaryClips:0,partial:false
  })
  assert.deepEqual(fs.readdirSync(base),[])
  write('unrelated/session.jsonl','ignored')
  write('inbox/recording.wav',Buffer.alloc(100))
  write('jobs/job/gp-temp/guitarpro8-abc123/tmp.raw',Buffer.alloc(200))
  const id=randomUUID(),name=id+'.listen.wav',key='a'.repeat(64)
  const wav=write('output/'+name,Buffer.alloc(300))
  const clip=JSON.stringify({file:name,mode:'listen',key,...markExcerpt(wav)})
  write('output/.gp-render-'+key+'.json',clip)
  write('output/.gp-retired-'+id+'.json',clip)
  const fullName=randomUUID()+'.gp8.wav',fullKey='b'.repeat(64)
  const full=JSON.stringify({mode:'gp8',file:fullName,key:fullKey,scoreSha256:'c'.repeat(64)})
  write('output/'+fullName,Buffer.alloc(500))
  write('output/.gp-render-'+fullKey+'.json',full)
  const outputBytes=800+2*Buffer.byteLength(clip)+Buffer.byteLength(full)
  assert.deepEqual(storageUsage(base),{
    inboxBytes:100,outputBytes,jobsBytes:200,totalBytes:300+outputBytes,
    temporaryClipBytes:300,temporaryClips:1,partial:false
  })
  fs.appendFileSync(wav,'changed')
  const changed=storageUsage(base)
  assert.equal(changed.temporaryClipBytes,0)
  assert.equal(changed.partial,true)
  assert.equal(changed.outputBytes,outputBytes+7)
})

test('invalid, oversized and missing clip receipts are partial without following metadata paths',t=>{
  const {base,write}=fixture(t)
  const wrong={mode:'listen',temporary:'gp-audition-1',identity:'unknown'}
  const pathKey='d'.repeat(64),missingKey='e'.repeat(64)
  write('output/.gp-render-'+pathKey+'.json',JSON.stringify({...wrong,key:pathKey,file:'../unrelated.wav'}))
  write('output/.gp-render-'+missingKey+'.json',JSON.stringify({...wrong,key:missingKey,file:randomUUID()+'.listen.wav'}))
  write('output/.gp-render-'+'a'.repeat(64)+'.json','{')
  write('output/.gp-render-'+'b'.repeat(64)+'.json',Buffer.alloc(8193))
  write('inbox/source.gp','kept')
  const usage=storageUsage(base)
  assert.equal(usage.partial,true)
  assert.equal(usage.inboxBytes,4)
  assert.ok(usage.outputBytes>8193)
  assert.equal(usage.temporaryClipBytes,0)
})

test('caps recursive scans and still measures other roots',t=>{
  const {base,write}=fixture(t)
  write('inbox/'+'sub/'.repeat(8)+'deep','deep')
  write('output/status','ok')
  const usage=storageUsage(base)
  assert.equal(usage.partial,true)
  assert.equal(usage.inboxBytes,0)
  assert.equal(usage.outputBytes,2)
})

test('limits receipt reads even in a busy output directory and never opens the WAV',t=>{
  const {base,write}=fixture(t)
  const file=randomUUID()+'.gp8.wav'
  write('output/'+file,Buffer.alloc(4096))
  let total=4096
  for(let i=0;i<257;i++){
    const key=i.toString(16).padStart(64,'0')
    const text=JSON.stringify({file,key,mode:'gp8',scoreSha256:'a'.repeat(64)})
    write('output/.gp-render-'+key+'.json',text)
    total+=Buffer.byteLength(text)
  }
  const opened=t.mock.method(fs,'openSync')
  const usage=storageUsage(base)
  opened.mock.restore()
  assert.equal(usage.partial,true)
  assert.equal(usage.outputBytes,total)
  assert.equal(opened.mock.callCount(),256)
  assert.ok(opened.mock.calls.every(call=>call.arguments[0].endsWith('.json')))
})

test('rejects linked directories at top level and inside a job',t=>{
  const {base,write}=fixture(t)
  const elsewhere=path.dirname(write('unrelated/other.wav',Buffer.alloc(1024)))
  write('jobs/owned','ok')
  try{
    for(const dir of ['inbox','jobs/redirect']) fs.symlinkSync(elsewhere,path.join(base,dir),'junction')
  }catch(e){
    if(['EPERM','EACCES','ENOTSUP'].includes(e.code)) return t.skip('Links unavailable: '+e.code)
    throw e
  }
  const usage=storageUsage(base)
  assert.equal(usage.partial,true)
  assert.equal(usage.totalBytes,2)
})
