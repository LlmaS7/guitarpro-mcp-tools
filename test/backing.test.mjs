import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {connect} from './client.mjs'
import {hash} from '../render.mjs'
import {pcmHeader} from '../wav.mjs'

const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
const py=(script,...args)=>execFileSync(python,['-I','-B','-c',script,...args],{windowsHide:true,stdio:'pipe'})
const digest=file=>hash(fs.readFileSync(file))
const points=[{bar:1,timeMs:250},{bar:2,timeMs:2350}]
const song={title:'Backing check',bpm:120,tracks:[{name:'Test',bars:[':4 5.1 r r r',':1 r']}]}

async function fixture(t,large=false){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-backing-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {inbox,output}=await call('gp_status')
  const base=await call('gp_build',{score:song})
  const file='impulse.wav',wav=path.join(inbox,file)
  const data=large?pcmHeader(96*44100*4,44100,2,32*1024**2):pcmHeader(8*16000*2,16000,1)
  data.writeInt16LE(27000,44+16000)
  fs.writeFileSync(wav,data)
  const linked=await call('gp_reference',{ref:base.id,action:'bind',expectedSha256:base.sha256,file,points})
  const change=(s,action,options={})=>call('gp_backing',{ref:s.id,expectedSha256:s.sha256,action,...options})
  const manifests=[base.files.manifest,linked.files.manifest],before=manifests.map(digest)
  const originals=()=>{
    assert.equal(digest(base.files.gp),base.sha256)
    assert.equal(digest(linked.files.gp),base.sha256)
    assert.deepEqual(manifests.map(digest),before)
    assert.equal(digest(wav),hash(data))
  }
  return {call,change,base,linked,originals,wav,inbox,output}
}

// Independently check the actual ZIP payload, including shared members that
// aren't discoverable by following the BackingTrack after detach.
function archive(file){
  return JSON.parse(py(`import hashlib,json,sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as z:
 root=E.fromstring(z.read('Content/score.gpif'))
 prefs=json.loads(z.read('Content/Preferences.json'))
 meta=json.loads(z.read('meta.json'))
 print(json.dumps(dict(members={k:hashlib.sha256(z.read(k)).hexdigest() for k in z.namelist()
    if k.startswith('Content/Assets/') and not k.endswith('/')},
    assets=[a.get('id') for a in root.findall('Assets/Asset')],
    tracks=len(root.findall('BackingTrack')),
    syncs=sum(a.findtext('Type')=='SyncPoint' for a in root.findall('MasterTrack/Automations/Automation')),
    visible=prefs['view']['backingTrackVisible'],hasAudio=meta.get('hasAudio',False),
    private=[prefs.get('testFlag'),meta.get('testFlag'),'Content/test.bin' in z.namelist() and z.read('Content/test.bin')==b'opaque'])))`,file))
}

test('backing preview, digest guards, native points, detach and immutable originals',async t=>{
  const {call,change,base,linked,originals,wav,output}=await fixture(t)
  const old=fs.readdirSync(output)
  const inspect=ref=>call('gp_backing',{ref})
  const music=async ref=>(await call('gp_inspect',{ref,count:2})).detail
  const before=await music(base.id)
  const empty=await inspect(linked.id)
  assert.equal(empty.sha256,base.sha256)
  assert.equal(empty.backing.present,false)
  await assert.rejects(change(base,'embed'),/gp_reference|reference/)
  await assert.rejects(change(linked,'embed',{expectedSha256:'0'.repeat(64),dryRun:false}),/expectedSha256/)
  await assert.rejects(call('gp_backing',{ref:linked.id,action:'embed'}),/expectedSha256/)
  await assert.rejects(change(linked,'detach'),/No backing/)
  const preview=await change(linked,'embed')
  assert.equal(preview.id,undefined)
  assert.equal(preview.files,undefined)
  assert.equal(preview.originalSha256,base.sha256)
  assert.equal(preview.backing.sha256,digest(wav))
  assert.deepEqual(fs.readdirSync(output),old)
  const embedded=await change(linked,'embed',{dryRun:false})
  assert.equal(embedded.sha256,digest(embedded.files.gp))
  assert.equal(embedded.sha256,preview.sha256)
  assert.equal(fs.statSync(embedded.files.gp).size,embedded.estimatedBytes)
  assert.equal(embedded.backing.sizeBytes,fs.statSync(wav).size)
  assert.equal(embedded.backing.offsetMs,250)
  assert.deepEqual((await inspect(embedded.id)).backing,preview.backing)
  const inside=archive(embedded.files.gp)
  const xml=execFileSync(python,
    ['-I','-B','-c',"import sys,zipfile;sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read('Content/score.gpif'))",embedded.files.gp],{windowsHide:true})
  for(const key of ['OriginalFilePath','OriginalFileSha1','EmbeddedFilePath'])
    assert.ok(xml.includes('<'+key+'><![CDATA['),key+' needs CDATA to survive GP8 Save As')
  assert.deepEqual(Object.values(inside.members),[digest(wav)])
  assert.deepEqual([inside.tracks,inside.syncs,inside.visible,inside.hasAudio],[1,2,true,true])
  const mapped=await call('gp_reference',{ref:embedded.id})
  assert.equal(mapped.reference.status,'embedded')
  assert.deepEqual(mapped.points.map(({bar,timeMs})=>({bar,timeMs})),points)
  assert.deepEqual(await music(embedded.id),before)
  const snapshot=fs.readdirSync(output)
  await assert.rejects(change(embedded,'embed',{dryRun:false}),/Detach/)
  const detach=await change(embedded,'detach')
  assert.equal(detach.id,undefined)
  assert.deepEqual(fs.readdirSync(output),snapshot)
  const removed=await change(embedded,'detach',{dryRun:false})
  assert.equal(removed.originalSha256,embedded.sha256)
  assert.equal(removed.sha256,detach.sha256)
  assert.equal(removed.sha256,digest(removed.files.gp))
  assert.deepEqual((await inspect(removed.id)).backing,{present:false,embedded:false,syncPoints:0})
  const after=archive(removed.files.gp)
  assert.deepEqual([after.assets,after.members,after.tracks,after.syncs,after.visible,after.hasAudio],[[],{},0,0,false,false])
  assert.deepEqual(await music(removed.id),before)
  assert.equal(digest(embedded.files.gp),embedded.sha256)
  originals()
})

test('detach retains shared asset IDs, aliased member files and unrelated options',async t=>{
  const {inbox,change,linked,originals,wav}=await fixture(t)
  const embedded=await change(linked,'embed',{dryRun:false})
  for(const mode of ['element','attribute','alias']){
    const ref=mode+'.gp',dest=path.join(inbox,ref)
    py(`import sys,zipfile,json,xml.etree.ElementTree as E
from copy import deepcopy
src,dst,mode=sys.argv[1:]
with zipfile.ZipFile(src) as z,zipfile.ZipFile(dst,'x') as out:
 for item in z.infolist():
    data=z.read(item)
    if item.filename=='Content/score.gpif':
        r=E.fromstring(data)
        key=r.findtext('BackingTrack/AssetId')
        if mode=='alias':
            a=deepcopy(r.find('Assets/Asset'))
            a.set('id','99')
            r.find('Assets').append(a)
        elif mode=='attribute':
            E.SubElement(r,'Other',assetId=key)
        else:
            E.SubElement(E.SubElement(r,'Other'),'AssetId').text=key
        data=E.tostring(r)
    if item.filename in ('meta.json','Content/Preferences.json'):
        data=json.dumps({**json.loads(data),'testFlag':42}).encode()
    out.writestr(item,data)
 out.writestr('Content/test.bin',b'opaque')`,embedded.files.gp,dest,mode)
    const parent={id:ref,sha256:digest(dest)}
    const result=await change(parent,'detach',{dryRun:false})
    assert.equal(digest(dest),parent.sha256)
    const state=archive(result.files.gp)
    assert.deepEqual(Object.values(state.members),[digest(wav)])
    assert.deepEqual(state.assets,mode==='alias'?['99']:archive(embedded.files.gp).assets)
    assert.deepEqual([state.tracks,state.syncs,state.visible,state.hasAudio],[0,0,false,false])
    assert.deepEqual(state.private,[42,42,true])
  }
  originals()
})

test('large links remain usable externally and changed WAV bytes cannot be embedded',async t=>{
  const {call,change,linked,originals,wav,output}=await fixture(t,true)
  assert.ok(fs.statSync(wav).size>16*1024**2)
  const snapshot=fs.readdirSync(output)
  for(const dryRun of [true,false]) await assert.rejects(change(linked,'embed',{dryRun}),/16 MiB.*external reference/)
  const link=await call('gp_reference',{ref:linked.id})
  assert.equal(link.reference.status,'linked')
  assert.equal(link.reference.sha256,digest(wav))
  assert.deepEqual(link.points.map(({bar,timeMs})=>({bar,timeMs})),points)
  originals()
  // Only alter this test's generated WAV, keeping its size and duration intact.
  const fd=fs.openSync(wav,'r+')
  try{fs.writeSync(fd,Buffer.of(1),0,1,44)}finally{fs.closeSync(fd)}
  await assert.rejects(change(linked,'embed',{dryRun:false}),/recording changed/i)
  assert.deepEqual(fs.readdirSync(output),snapshot)
  assert.equal(digest(linked.files.gp),linked.sha256)
})
