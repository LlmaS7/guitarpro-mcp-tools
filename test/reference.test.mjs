import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {connect} from './client.mjs'
import {hash} from '../render.mjs'
import {pcmHeader,analyzeWav} from '../wav.mjs'

const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
function arrange(input,dest,mode){
  execFileSync(python,['-I','-B','-c',`import sys,zipfile,xml.etree.ElementTree as ET
src,dst,mode=sys.argv[1:]
with zipfile.ZipFile(src) as z,zipfile.ZipFile(dst,'x') as out:
 for i in z.infolist():
    data=z.read(i)
    if i.filename=='Content/score.gpif':
        root=ET.fromstring(data)
        a,b=root.findall('MasterBars/MasterBar')
        if mode=='units':
            a.find('Time').text='6/8'
            root.find('MasterTrack/Automations/Automation/Value').text='80 3'
        else:
            ET.SubElement(a,'Repeat',start='true')
            ET.SubElement(b,'Repeat',start='true' if mode=='nested' else 'false',end='true',count='2')
        data=ET.tostring(root)
    out.writestr(i,data)`,input,dest,mode],{windowsHide:true})
  return hash(fs.readFileSync(dest))
}

const score={title:'Reference timing',bpm:120,tracks:[{name:'Single tone',bars:[':4 5.1 r r r',':1 r']}]}
const edit=fret=>({op:'replaceNote',track:1,bar:1,beat:1,string:1,fret})
const file='pulse.wav'
const points=[{bar:1,occurrence:1,timeMs:250},{bar:1,occurrence:2,timeMs:4450},
  {playbackBar:4,position:1,timeMs:8650}]
async function fixture(t,seconds=10){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-map-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {inbox,output}=await call('gp_status')
  const base=await call('gp_build',{score})
  const wav=path.join(inbox,file)
  const bytes=pcmHeader(44100*4*seconds,44100,2,32*1024**2)
  bytes.writeInt16LE(30000,44+44100*4*5)
  fs.writeFileSync(wav,bytes)
  const query=(ref,data)=>call('gp_reference',{ref,...data})
  return {home,c,call,base,wav,inbox,output,query}
}

test('two playback visits, bidirectional anchors and actual repeated excerpts',async t=>{
  const {c,call,inbox,output,base,query,wav}=await fixture(t)
  const ref='two.gp'
  const src=path.join(inbox,ref)
  const expectedSha256=arrange(base.files.gp,src,'repeat')
  const input={action:'bind',expectedSha256,file,points}
  const before=fs.readdirSync(output)
  const dry=await query(ref,{...input,dryRun:true})
  assert.equal(dry.id,undefined)
  assert.deepEqual(dry.rows.map(r=>[r.bar,r.occurrence,r.beat,r.scoreMs]),[[1,1,0,0],[2,1,4,2000],[1,2,8,4000],[2,2,12,6000]])
  for(const p of [
    [{bar:1,timeMs:250}], [{bar:1,occurrence:2,playbackBar:1,timeMs:250}],
    [points[1],points[0]], [points[0],{...points[1],timeMs:250}],
    [points[0],{...points[1],timeMs:12000}], [{playbackBar:5,timeMs:250}]
  ]) await assert.rejects(query(ref,{...input,points:p}))
  await assert.rejects(query(ref,{...input,file:'../pulse.wav'}))
  await assert.rejects(query(ref,{...input,expectedSha256:'0'.repeat(64)}))
  assert.deepEqual(fs.readdirSync(output),before)
  const {id,reference}=await query(ref,input)
  assert.equal(reference.status,'linked')
  const linkedFiles=fs.readdirSync(output)
  for(const invalid of [{action:'detach',file},{action:'shift',timeMs:1200},{action:'rebuild',position:.25},
    {action:'listen',points},{action:'bind',file},{action:'detach',saveClip:true},{action:'query',offsetMs:0}])
    await assert.rejects(query(id,{expectedSha256,...invalid}))
  assert.deepEqual(fs.readdirSync(output),linkedFiles)
  assert.equal(reference.sha256,hash(fs.readFileSync(wav)))
  assert.equal(reference.totalPoints,3)
  const visits=await query(id,{bar:1})
  assert.deepEqual(visits.matches.map(x=>[x.occurrence,x.playbackBar,x.timeMs]),[[1,1,250],[2,3,4450]])
  assert.equal((await query(id,{bar:1,offset:1,limit:1})).matches[0].playbackBar,3)
  for(const [timeMs,scoreMs,bar,occurrence,position,source] of [
    [250,0,1,1,0,'manual'],[1300,1000,1,1,.5,'interpolated'],[2350,2000,2,1,0,'interpolated'],
    [4450,4000,1,2,0,'manual'],[6550,6000,2,2,0,'interpolated'],[8650,8000,2,2,1,'manual']
  ]){
    const [m]=(await query(id,{timeMs})).matches
    assert.deepEqual([m.bar,m.occurrence,m.position,m.scoreMs,m.source],[bar,occurrence,position,scoreMs,source])
    assert.equal((await query(id,{scoreMs})).matches[0].timeMs,timeMs)
  }
  assert.equal((await query(id,{timeMs:9000})).covered,false)
  const hear=extra=>call('gp_audition',{refs:[id],audio:false,preRollBars:0,...extra})
  await assert.rejects(hear({startBar:1}),/occurrence/)
  const trial=await hear({ranges:[{startBar:2,occurrence:1,count:2},{playbackBar:3}]})
  assert.deepEqual(trial.clips.map(x=>[x.startBar,x.occurrence,x.scoreStartMs,x.reference.startMs,x.reference.endMs]),
    [[2,1,2000,2350,6550],[1,2,4000,4450,6550]])
  const pcm=fs.readFileSync(path.join(output,trial.clips[0].file))
  assert.equal(analyzeWav(pcm,{durationMs:1900}).peakDbFS,null)
  assert.notEqual(analyzeWav(pcm,{startMs:2000,durationMs:1900}).peakDbFS,null)
  assert.equal((await hear({playbackBar:3,cache:'only'})).cacheHits,1)
  const native=await hear({mode:'gp8',dryRun:true,desktopMode:'offline',playbackBar:1,count:4})
  assert.equal(native.windows[0].scoreDurationMs,8000)
  assert.equal(native.wouldLaunch,false)
  assert.equal((await query(id,{action:'listen',playbackBar:1,audio:false})).peakDbFS,null)
  const wave=await c.callTool({name:'gp_reference',arguments:{ref:id,action:'listen',bar:1,occurrence:2,saveClip:true}})
  const clip=wave.structuredContent
  assert.equal(clip.sourceStartMs,4450)
  assert.equal(clip.outputMs,2100)
  assert.ok(analyzeWav(Buffer.from(wave.content.find(x=>x.type==='audio').data,'base64')).peakDbFS>-1)
  const cached=await query(id,{action:'listen',playbackBar:3,cache:'only',audio:false})
  assert.equal(cached.cacheKey,clip.cacheKey)
  assert.equal(cached.cacheHit,true)
  const shifted=await query(id,{action:'shift',expectedSha256,offsetMs:-200})
  assert.deepEqual(shifted.points.map(p=>p.timeMs),[-200,4000,8200])
  assert.equal((await query(shifted.id,{playbackBar:1})).matches[0].beforeAudio,200)
  await assert.rejects(query(shifted.id,{action:'listen',playbackBar:1}),/before/)
  assert.notEqual(shifted.reference.mappingVersion,reference.mappingVersion)
  const projected=await query(id,{action:'rebuild',expectedSha256,offsetMs:0})
  assert.deepEqual(projected.points.map(p=>p.timeMs),[0,2000,4000,6000,8000])
  assert.ok(projected.points.every(p=>p.source==='score'))
  const side={folder:'inbox',file,startMs:4450}
  const evidence={left:side,right:side,durationMs:1100,playbackBar:3}
  const review=await call('gp_audit',{ref:id,evidence})
  assert.equal(review.reference.totalVisits,4)
  assert.equal(review.evidence.mapping.start.occurrence,2)
  assert.equal((await call('gp_audio_compare',{ref:id,...evidence})).mapping.start.bar,1)
  await assert.rejects(call('gp_audio_compare',{ref:id,...evidence,playbackBar:1}),/conflicts/)
  const rank=key=>call('gp_variation_test',{ref:key,playbackBar:3,rankReference:true,audio:false,
    variants:[{name:'control'},{name:'other',edits:[edit(8)]}]})
  await assert.rejects(rank(id),/separately aligned/)
  const result=await rank(projected.id)
  assert.equal(result.ranking[0].alignment,'reference-map')
  assert.equal(result.ranking[0].playbackBar,3)
  const detached=await query(id,{action:'detach',expectedSha256})
  assert.equal((await query(detached.id)).reference.status,'none')
  assert.equal(hash(fs.readFileSync(src)),expectedSha256)
  arrange(base.files.gp,path.join(inbox,'nested.gp'),'nested')
  await assert.rejects(query('nested.gp'),/Nested Repeat at bar 2/)
  const nested=await call('gp_audit',{ref:'nested.gp',evidence})
  assert.match(nested.timingLimitation,/Nested Repeat/)
  assert.ok(nested.unchecked.includes('pitchEvidence'))
  arrange(base.files.gp,path.join(inbox,'units.gp'),'units')
  const meter=await query('units.gp')
  assert.equal(meter.rows[0].durationMs,1500)
  assert.equal(meter.rows[0].bpm,120)
})

test('100 s stereo reference is stored once across 30 immutable edits and disabled on replacement',async t=>{
  const {base,call,query,inbox,output,wav}=await fixture(t,100)
  assert.ok(fs.statSync(wav).size>16*1024**2)
  const linked=await query(base.id,{action:'bind',file,offsetMs:0,expectedSha256:base.sha256})
  assert.equal(linked.reference.durationMs,100000)
  const revision=await call('gp_revise',{id:linked.id,title:'Retitled'})
  assert.equal((await query(revision.id)).reference.mappingVersion,linked.reference.mappingVersion)
  let parent=linked
  for(let i=0;i<30;i++){
    const current=await call('gp_patch',{ref:parent.id,expectedSha256:parent.sha256,edits:[edit(6+i%2)]})
    const manifest=JSON.parse(fs.readFileSync(current.files.manifest))
    assert.equal(manifest.parent,parent.id)
    assert.equal(manifest.reference.scoreSha256,current.sha256)
    assert.equal(manifest.reference.mappingVersion,linked.reference.mappingVersion)
    assert.ok(fs.statSync(current.files.gp).size<100000)
    parent=current
  }
  assert.deepEqual([...fs.readdirSync(inbox),...fs.readdirSync(output)].filter(x=>x.endsWith('.wav')),[file])
  const tempo={ref:parent.id,edits:[{op:'setAutomation',track:1,bar:2,type:'Tempo',value:60}]}
  await assert.rejects(call('gp_patch',tempo),/Playback timeline changed/)
  const kept=await call('gp_patch',{...tempo,referencePolicy:'preserve'})
  assert.equal((await query(kept.id)).points.at(-1).timeMs,4000)
  const adjusted=await call('gp_patch',{...tempo,referencePolicy:'rebuild'})
  assert.equal((await query(adjusted.id)).points.at(-1).timeMs,6000)
  const sparse=await query(adjusted.id,{action:'bind',file,expectedSha256:adjusted.sha256,
    points:[{bar:1,timeMs:0},{bar:2,position:1,timeMs:6000}]})
  await assert.rejects(call('gp_variation_test',{ref:sparse.id,rankReference:true,count:2,
    variants:[{name:'control'}],audio:false}),/separately aligned/)
  const changed=fs.openSync(wav,'r+')
  fs.writeSync(changed,Buffer.from([1,2]),0,2,1234)
  fs.closeSync(changed)
  assert.equal((await query(parent.id)).reference.status,'unavailable')
  await assert.rejects(query(parent.id,{action:'listen',bar:1}),/changed/)
  const clip=await call('gp_audition',{refs:[parent.id],audio:false})
  assert.equal(clip.clips[0].reference.status,'unknown')
  assert.equal(clip.clips[0].referenceBinding.status,'unavailable')
  fs.renameSync(wav,wav+'.saved')
  assert.match((await query(parent.id)).reference.reason,/missing/)
  assert.equal((await call('gp_inspect',{ref:parent.id})).bars,2)
})
