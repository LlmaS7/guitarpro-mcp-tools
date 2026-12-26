import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {connect} from './client.mjs'

const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
const py=(code,...args)=>execFileSync(python,['-I','-B','-c',code,...args])
const song={title:'Patch check',bpm:120,tracks:[
  {name:'Target',bars:[':4 5.1 7.1 (7.1 5.2) r',':4 5.1 7.1 (7.1 5.2) r']},
  {name:'Other',bars:[':1 0.6',':1 2.6']}
]}
const beat={track:1,bar:1,beat:1}
const note={...beat,string:1}

test('native GPIF edits',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-patch-'))
  const {c,call}=await connect(home)
  try{
    const {output,inbox}=await call('gp_status')
    const {id,sha256,files}=await call('gp_build',{score:song})
    const ref='shared.gp',source=path.join(inbox,ref)
    py(`import sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as z,zipfile.ZipFile(sys.argv[2],'x') as dest:
 for item in z.infolist():
    data=z.read(item)
    if item.filename=='Content/score.gpif':
        r=E.fromstring(data)
        a,b=r.findall('MasterBars/MasterBar/Bars')
        b.text=a.text.split()[0]+' '+b.text.split()[1]
        E.SubElement(r.find('Tracks/Track/RSE'),'PrivateEffect').text="unrecognized data"
        data=E.tostring(r)
    dest.writestr(item,data)
 dest.writestr('Private/unknown.dat',b'preserve me')`,files.gp,source)
    const original=fs.readFileSync(source)
    const inspect=ref=>call('gp_inspect',{ref,start:1,count:2,timing:true})
    const before=await inspect(ref)
    const patch=(edits,options={})=>call('gp_patch',{ref,edits,expectedSha256:before.sha256,...options})
    await t.test('wrong hash rejected and dry-run does not publish',async()=>{
      const edits=[{...note,op:'replaceNote',fret:9}]
      await assert.rejects(patch(edits,{expectedSha256:sha256}),/SHA-256/)
      const old=fs.readdirSync(output)
      assert.deepEqual((await patch(edits,{dryRun:true})).changedBars,[1])
      assert.deepEqual(fs.readdirSync(output),old)
    })
    await t.test('copy-on-write at a shared bar, tuning and private bytes survive',async()=>{
      const result=await patch([
        {...note,op:'replaceNote',newString:2,midi:68},
        {...note,op:'setHarmonic',string:2,type:'Pinch',harmonicFret:4},
        {...note,op:'setFingering',string:2,left:'I',right:'M'},
        {...note,op:'setTechnique',string:2,ghost:true,vibrato:'Wide',palmMute:true,beatVibrato:'Slight',wah:'Open'},
        {...note,op:'setBend',beat:2,points:[[0,0],[20,4],[40,4],[60,0]]},
        {...beat,op:'setBrush',beat:3,type:'BrushDown',ticks:80},
        {track:1,bar:1,offsetTicks:960,op:'setDynamic',dynamic:'P'},
        {...beat,op:'setText',text:'A & B <touch>'}
      ])
      assert.deepEqual(result.changedBars,[1])
      const after=await inspect(result.id)
      assert.deepEqual(after.detail[1],before.detail[1])
      assert.deepEqual(after.detail[0].voices[1],before.detail[0].voices[1])
      const [first,second,third]=after.detail[0].voices[0].beats
      const n=first.notes[0]
      assert.deepEqual([n.fret,n.string,n.harmonicInfo.node,n.harmonicInfo.soundingMidi],[9,2,4,96])
      assert.deepEqual([n.left,n.right,n.vibratoName,n.ghost,n.pm],['IndexFinger','MiddleFinger','Wide',true,true])
      assert.equal(first.text,'A & B <touch>')
      assert.equal(first.wah,'Open')
      assert.equal(second.dynamicName,'P')
      assert.equal(second.bend,undefined)
      assert.equal(second.notes[0].bendInfo.peak,4)
      assert.equal(second.notes[0].bendInfo.release,true)
      assert.equal(third.brush.ticks,80)
      assert.deepEqual(third.brushStrings.strings.toSorted(),[1,2])
      assert.equal(third.brushDurationMs,41.67)
      assert.deepEqual((await call('gp_compare',{ref,other:result.id})).changedBars,[1])
      py(`import sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as a, zipfile.ZipFile(sys.argv[2]) as b:
 assert a.namelist()==b.namelist()
 for name in a.namelist():
    if name!='Content/score.gpif': assert a.read(name)==b.read(name)
 xml='Content/score.gpif'
 for tag in [b'Tracks',b'GPRevision',b'Score',b'MasterTrack']:
    section=lambda z:z.read(xml).split(b'<'+tag+b'>')[-1].split(b'</'+tag+b'>')[0]
    assert section(a)==section(b),tag`,source,result.files.gp)
    })
    await t.test('duration balancing, range, rests and automation',async()=>{
      await assert.rejects(patch([{...beat,op:'setDuration',ticks:480}]),/duration/)
      await assert.rejects(patch([{...note,op:'setHarmonic',type:'Pinch',harmonicFret:21}]),/node/)
      await assert.rejects(patch([{...beat,op:'replaceBeat',notes:[{string:3,fret:2},{string:3,fret:3}]}]),/Duplicate string/)
      const r=await patch([{...beat,op:'setDuration',ticks:480},{...beat,op:'setDuration',beat:2,ticks:1440},
        {...beat,op:'replaceBeat',beat:3,notes:[{string:3,fret:9}]},
        {...beat,op:'replaceRange',beat:4,count:1,beats:[{notes:[],ticks:480},{notes:[{string:4,fret:3}],ticks:480}]},
        {op:'setAutomation',track:1,bar:2,type:'Tempo',value:100}])
      const after=await inspect(r.id)
      assert.deepEqual(after.detail[0].voices[0].beats.map(b=>b.ticks),[480,1440,960,480,480])
      assert.deepEqual(after.detail[1].tempo,[[0,100]])
    })
    await t.test('multiple ranges and variants do not create score files',async()=>{
      const ranges=[{startBar:1,preRollBars:0},{startBar:2}]
      const scores=()=>fs.readdirSync(output).filter(f=>f.endsWith('.gp'))
      const old=scores()
      const r=await call('gp_variation_test',{ref,variants:[{name:'Control'},{name:'Second',edits:[{...note,op:'replaceNote',fret:8}]}],
        ranges,audio:false,track:1})
      assert.equal(r.clips.length,4)
      assert.deepEqual(r.versusFirst.map(v=>v.rangeIndex),[0,1])
      const ranked=await call('gp_variation_test',{ref,variants:[{name:'Control'},{name:'Second',edits:[{...note,op:'replaceNote',fret:8}]}],
        ranges,audio:false,track:1,cache:'only',references:[{file:r.clips[0].file},{file:r.clips[2].file}]})
      assert.equal(ranked.ranking.length,2)
      assert.equal(ranked.ranking[0].ranked[0]?.name,'Control')
      assert.equal(ranked.ranking[0].ranked[0].medianAbsoluteCents,0)
      assert.deepEqual(scores(),old)
      const check=await call('gp_audition',{refs:[id],ranges:[{startBar:1,count:2},{startBar:2}],preRollBars:0,mode:'gp8',dryRun:true})
      assert.equal(check.uniqueMisses,2)
    })
    assert.deepEqual(fs.readFileSync(source),original)
  }finally{
    await c.close()
    fs.rmSync(home,{recursive:true,force:true})
  }
})
