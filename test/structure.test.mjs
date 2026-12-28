import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {connect} from './client.mjs'
import {hash} from '../jobs.mjs'
import {compile} from '../score.mjs'
import {preview} from '../preview.mjs'
import {instruments} from '../instruments.mjs'
import {pcmHeader} from '../wav.mjs'

const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
const py=(code,...args)=>execFileSync(python,['-I','-B','-c',code,...args],{encoding:'utf8',windowsHide:true})
const song={title:'Structure check',bpm:120,tempoMap:[{bar:2,bpm:84}],
  tracks:[{name:'Lead',bars:[':1 5.1',':1 2.2{b (0 4)}']}]}
const insert={op:'insertBars',bar:2}
const bass={op:'addTrack',instrument:'bass',name:'Bass'}
const tempo={op:'setTempo',bar:2,bpm:90}
const edit=(src,operations,extra={})=>({ref:src.id,expectedSha256:src.sha256,operations,...extra})
async function setup(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-structure-'))
  const {call,c}=await connect(home)
  t.after(async()=>{
    await c.close()
    assert.equal(path.dirname(fs.realpathSync.native(home)),fs.realpathSync.native(os.tmpdir()))
    fs.rmSync(home,{recursive:true,force:true})
  })
  const {inbox,output}=await call('gp_status')
  const source=await call('gp_build',{score:song})
  const inspect=ref=>call('gp_inspect',{ref,count:6})
  const apply=(...args)=>call('gp_structure',edit(...args))
  return {call,source,inbox,output,inspect,apply}
}

test('instrument catalog has distinct stable IDs and offline checks for the five primary setups',()=>{
  const all=[0,40,80,120].flatMap(offset=>instruments({offset,limit:40}).items)
  assert.equal(all.length,129)
  assert.equal(new Set(all.map(p=>p.id)).size,129)
  assert.deepEqual(all.filter(p=>p.gp8Verified).map(p=>p.id),['gm-027','gm-029','gm-033','gm-040','drums'])
  assert.deepEqual(all.slice(0,128).map(p=>p.program),Array.from({length:128},(_,i)=>i))
  assert.throws(()=>instruments({id:'not-a-program'}),/Unknown instrument/)
  assert.equal(instruments({query:'clean'}).items[0].program,27)
  for(const id of ['clean','electric','bass','drums','violin']){
    const p=instruments({id}).items[0]
    const part=p.kind==='percussion'?{type:'percussion',bars:[':4 36 38 r r']}:
      {program:p.program,tuning:p.tuning,bars:[p.tuning.length?':1 5.1':':1 A4']}
    const {score}=compile({title:'Preview',bpm:120,tracks:[{name:p.name,...part}]})
    assert.ok(p.writable&&p.offlinePreview)
    assert.equal(preview(score).silent,false,id)
  }
})

test('ordered preview, tempo and sound movement, loss reporting and transactional deletion',async t=>{
  const {source,call,output,apply,inspect}=await setup(t)
  assert.equal((await call('gp_instruments',{id:'bass'})).items[0].id,'gm-033')
  const edits=['Pan','Volume'].map((type,i)=>({op:'setAutomation',track:1,bar:2,type,value:.6+i/10}))
  const original=await call('gp_patch',{ref:source.id,edits})
  const before=fs.readdirSync(output)
  const operations=[insert,bass,tempo]
  const trial=await apply(original,operations)
  assert.equal(trial.id,undefined)
  assert.deepEqual(trial.mapping,{bars:[1,3],tracks:[1]})
  assert.deepEqual(trial.tempoMap,[{bar:1,bpm:120},{bar:2,bpm:90},{bar:3,bpm:84}])
  assert.deepEqual(trial.automations.filter(a=>a.toBar===3).map(a=>a.type).sort(),['Pan','Tempo','Volume'])
  await assert.rejects(apply(original,[insert,{...insert,bar:99}],{dryRun:false}),/Operation 2.*99/)
  await assert.rejects(apply(original,[insert],{dryRun:false,expectedSha256:'0'.repeat(64)}),/expectedSha256/)
  await assert.rejects(apply(original,[{op:'deleteTrack',track:1}],{dryRun:false}),/at least one track/)
  await assert.rejects(apply(original,[{op:'deleteBars',bar:1,count:2}],{dryRun:false}),/at least one bar/)
  assert.deepEqual(fs.readdirSync(output),before)
  const written=await apply(original,operations,{dryRun:false})
  assert.equal(written.sha256,trial.sha256)
  assert.equal(written.tracks[1].program,33)
  const [old,now]=await Promise.all([inspect(original.id),inspect(written.id)])
  assert.deepEqual(now.detail.map(r=>r.tempo),[[[0,120]],[[0,90]],[[0,84]]])
  assert.deepEqual(now.detail[2].voices[0],old.detail[1].voices[0])
  assert.ok(now.detail[2].voices[0].beats[0].notes[0].bend)
  const remove=[{op:'deleteBars',bar:1},{op:'deleteTrack',track:2}]
  const check=await apply(written,remove)
  assert.equal(check.requiresContentLossApproval,true)
  assert.equal(check.losses[0].notes,1)
  assert.deepEqual(check.mapping,{bars:[null,1,2],tracks:[1,null]})
  const latest=fs.readdirSync(output)
  await assert.rejects(apply(written,remove,{dryRun:false}),/allowContentLoss/)
  assert.deepEqual(fs.readdirSync(output),latest)
  const deleted=await apply(written,remove,{dryRun:false,allowContentLoss:true})
  assert.equal(deleted.bpm,90)
  assert.deepEqual((await inspect(deleted.id)).detail[1].voices,old.detail[1].voices)
  for(const parent of [original,written]) assert.equal(hash(fs.readFileSync(parent.files.gp)),parent.sha256)
  py(`import sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as a,zipfile.ZipFile(sys.argv[2]) as b:
 for name in a.namelist():
    if name not in ('Content/score.gpif','Content/LayoutConfiguration','Content/PartConfiguration'):
      assert a.read(name)==b.read(name)
 old,new=[z.read('Content/score.gpif') for z in (a,b)]
 for tag in (b'Notes',b'Score',b'RSE'):
    inside=lambda x:x.split(b'<'+tag+b'>',1)[1].split(b'</'+tag+b'>',1)[0]
    assert inside(old)==inside(new)
 t=E.fromstring(new).findall('Tracks/Track')
 assert [n.findtext('MidiConnection/PrimaryChannel') for n in t]==['0','2']
 assert [a.findtext('Bar') for a in t[0].findall('Automations/Automation')]==['0','2','2']`,
    original.files.gp,written.files.gp)
})

test('double staff and drums use three columns, one tempo and full odd-meter rests',async t=>{
  const {source,inbox,inspect,apply,output}=await setup(t)
  const make=async(mode)=>{
    const name=mode+'.gp'
    py(`import sys,zipfile,xml.etree.ElementTree as E,copy
with zipfile.ZipFile(sys.argv[1]) as a,zipfile.ZipFile(sys.argv[2],'x') as b:
 for item in a.infolist():
    data=a.read(item)
    if item.filename=='Content/score.gpif':
       root=E.fromstring(data)
       if sys.argv[3]=='double':
          s=root.find('Tracks/Track/Staves')
          s.append(copy.deepcopy(s[0]))
          for m in root.findall('MasterBars/MasterBar'):
             m.find('Bars').text+=' '+m.findtext('Bars')
          strip=E.SubElement(root.find('Tracks/Track/RSE/ChannelStrip'),'Automations')
          for n in (11,12):
             for i in (0,1):
                event=E.SubElement(strip,'Automation')
                E.SubElement(event,'Type').text='DSPParam_'+str(n)
                E.SubElement(event,'Bar').text=str(i)
                E.SubElement(event,'Position').text='0'
                E.SubElement(event,'Value').text='0.7'
       if sys.argv[3]=='repeat': E.SubElement(root.find('MasterBars/MasterBar'),'Repeat',start='true')
       data=E.tostring(root)
    if sys.argv[3]=='bad' and item.filename=='Content/LayoutConfiguration': data+=b'unsafe'
    b.writestr(item,data)`,source.files.gp,path.join(inbox,name),mode)
    return {...await inspect(name),id:name}
  }
  const original=await make('double')
  const r=await apply(original,[{op:'addTrack',instrument:'drums'},{op:'insertBars',bar:1}],{dryRun:false})
  assert.deepEqual(r.tracks.map(x=>x.staves.length),[2,1])
  assert.equal(r.tracks[1].percussion,true)
  assert.deepEqual(r.tracks[1].staves[0].tuning,[])
  const now=await inspect(r.id)
  assert.deepEqual(now.detail.map(b=>b.tempo),[[[0,120]],[],[[0,84]]])
  assert.ok(now.detail.every(b=>b.voices.length===3))
  assert.deepEqual(r.automations.filter(x=>x.type.startsWith('DSPParam')).map(x=>x.toBar),[3,3])
  py(`import sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as z:
 root=E.fromstring(z.read('Content/score.gpif'))
 events=root.findall('Tracks/Track/RSE/ChannelStrip/Automations/Automation')
 assert [a.findtext('Bar') for a in events]==['0','2','0','2']
 assert all(a.findtext('Value')=='0.7' for a in events)`,r.files.gp)
  const odd=compile({title:'Odd meter',meter:[5,4],bpm:90,tracks:[{name:'Bass',bars:[':1 r :4 r']} ]})
  fs.writeFileSync(path.join(inbox,'odd.gp'),odd.bytes)
  const rest=await apply({id:'odd.gp',sha256:hash(odd.bytes)},[insert],{dryRun:false})
  assert.equal((await inspect(rest.id)).detail[1].voices[0].beats.reduce((n,b)=>n+b.ticks,0),4800)
  const bad=await make('bad'),repeat=await make('repeat')
  const old=fs.readdirSync(output)
  await assert.rejects(apply(bad,[insert,bass],{dryRun:false}),/Operation 2.*layout/)
  await assert.rejects(apply(repeat,[insert],{dryRun:false}),/Repeat at bar 1/)
  assert.deepEqual(fs.readdirSync(output),old)
  assert.equal((await apply(bad,[tempo])).id,undefined)
})

test('ties block cuts and native sync anchors require an explicit timing policy',async t=>{
  const {source,call,inbox,inspect,apply}=await setup(t)
  const tied=await call('gp_build',{score:{title:'Tie',bpm:120,tracks:[{name:'Test',bars:[':1 3.1',':1 3.1{t}']}]}})
  await assert.rejects(apply(tied,[insert],{dryRun:false}),/Operation 1.*Tie at bar/)
  const file=path.join(inbox,'sync.gp')
  execFileSync(python,['-I','-B',path.join(import.meta.dirname,'sync-fixture.py'),'attach',source.files.gp,file,'{}'])
  const sync={...await inspect('sync.gp'),id:'sync.gp'}
  await assert.rejects(apply(sync,[insert]),/referencePolicy/)
  await assert.rejects(apply(sync,[insert],{referencePolicy:'preserve'}),/anchor indices/)
  const preserved=await apply(sync,[tempo],{referencePolicy:'preserve'})
  assert.equal(preserved.referenceImpact.native.original[1].timeMs,2350)
  const r=await apply(sync,[insert],{referencePolicy:'rebuild',dryRun:false})
  assert.deepEqual(r.referenceImpact.native.estimated.map(p=>p.timeMs),[250,2250,4250])
  assert.equal(hash(fs.readFileSync(file)),sync.sha256)
  py(`import sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as a,zipfile.ZipFile(sys.argv[2]) as b:
 for k in a.namelist():
    if k!='Content/score.gpif': assert a.read(k)==b.read(k)
 r=E.fromstring(b.read('Content/score.gpif'))
 assert r.findtext('BackingTrack/FramePadding')=='-11025'
 rows=r.findall("MasterTrack/Automations/Automation[Type='SyncPoint']")
 assert [int(n.findtext('Value/FrameOffset')) for n in rows]==[0,88200,176400]`,file,r.files.gp)
})

test('adding then deleting a track preserves standard GP8 views, flags and untouched sidecars',async t=>{
  const {source,inbox,apply}=await setup(t)
  const file=path.join(inbox,'views.gp')
  py(`import sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as a,zipfile.ZipFile(sys.argv[2],'x') as b:
 for i in a.infolist():
    data=a.read(i)
    if i.filename=='Content/score.gpif':
       r=E.fromstring(data)
       group=E.SubElement(r,'ScoreViews')
       for k in ('1','9'):
          E.SubElement(group,'ScoreView',id=k)
          b.writestr('Content/ScoreViews/'+k+'.gpsv',bytes([18,1])+k.encode())
          b.writestr('Content/Stylesheets/scoreview'+k+'.gpss',b'style'+k.encode())
       data=E.tostring(r)
    if i.filename=='Content/LayoutConfiguration': data=data[:6]+bytes([37,12,0,0,0,0])
    b.writestr(i,data)`,source.files.gp,file)
  const plus=await apply({id:'views.gp',sha256:hash(fs.readFileSync(file))},[bass],{dryRun:false})
  const back=await apply(plus,[{op:'deleteTrack',track:2}],{dryRun:false})
  py(`import sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as a,zipfile.ZipFile(sys.argv[2]) as b,zipfile.ZipFile(sys.argv[3]) as c:
 assert b.read('Content/ScoreViews/10.gpsv')==bytes([18,4])+b'Bass'
 assert b.read('Content/Stylesheets/scoreview10.gpss')==a.read('Content/Stylesheets/scoreview9.gpss')
 assert b.read('Content/LayoutConfiguration')[6:10]==bytes([37,255,12,255])
 assert a.namelist()==c.namelist()
 for k in a.namelist():
    if k!='Content/score.gpif': assert a.read(k)==c.read(k)
 assert [v.get('id') for v in E.fromstring(c.read('Content/score.gpif')).find('ScoreViews')]==['1','9']`,
    file,plus.files.gp,back.files.gp)
})

test('external WAV anchors require an explicit policy even when edits yield an identical final tempo grid',async t=>{
  const {source,call,inbox,apply}=await setup(t)
  const file='track.wav',wav=pcmHeader(12*16000*2,16000,1)
  fs.writeFileSync(path.join(inbox,file),wav)
  const linked=await call('gp_reference',{ref:source.id,action:'bind',expectedSha256:source.sha256,
    file,points:[{bar:1,timeMs:250},{bar:2,timeMs:2350}],dryRun:false})
  await assert.rejects(apply(linked,[insert,{op:'deleteBars',bar:2}]),/referencePolicy/)
  await assert.rejects(apply(linked,[insert],{referencePolicy:'preserve'}),/anchor indices/)
  const result=await apply(linked,[insert],{referencePolicy:'rebuild',dryRun:false})
  const {original,estimated}=result.referenceImpact.external
  assert.equal(original.points[1].timeMs,2350)
  assert.equal(estimated.points[1].timeMs,2250)
  const child=await call('gp_reference',{ref:result.id})
  assert.equal(child.reference.totalPoints,4)
  assert.equal(child.points[1].source,'score')
  const detached=await apply(linked,[insert],{referencePolicy:'detach',dryRun:false})
  assert.equal((await call('gp_reference',{ref:detached.id})).reference.status,'none')
  assert.equal((await call('gp_reference',{ref:linked.id})).points[1].timeMs,2350)
  assert.deepEqual(fs.readFileSync(path.join(inbox,file)),wav)
})
