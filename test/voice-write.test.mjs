import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {connect} from './client.mjs'

const score={title:'Voice checks',bpm:120,tracks:[
  {name:'Target',bars:[':4 5.1 6.1 5.1 6.1',':2 5.1 r']},
  {name:'Independent',bars:[':1 2.6',':1 2.1']}
]}
const note=(ticks=3840,string=6,fret=3)=>({ticks,notes:[{string,fret}]})
const create={op:'create',track:1,staff:1,bar:1,voice:2,beats:[note()]}
const fingerprint=dir=>fs.readdirSync(dir).sort().map(f=>[f,createHash('sha256').update(fs.readFileSync(path.join(dir,f))).digest('hex')])
async function session(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-voice-write-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const build=score=>call('gp_build',{score})
  const write=(parent,parts,opts={})=>call('gp_write_voice',{ref:parent.id,expectedSha256:parent.sha256,parts,...opts})
  const inspect=ref=>call('gp_inspect',{ref,count:2})
  return {build,write,inspect,...await call('gp_status')}
}

test('draft, resume, sparse V4, rests only on request and explicit clear',async t=>{
  const {build,inspect,write,output}=await session(t)
  const parent=await build(score),before=await inspect(parent.id),old=fingerprint(output)
  const quarter={...create,beats:[note(960)]}
  const trial=await write(parent,[quarter],{dryRun:true,mode:'draft'})
  assert.equal(trial.ready,false)
  assert.equal(trial.id,undefined)
  assert.deepEqual(fingerprint(output),old)
  await assert.rejects(write(parent,[quarter]),/VOICE_LENGTH/)
  const draft=await write(parent,[quarter],{mode:'draft'})
  assert.deepEqual(draft.parts,trial.parts)
  const {usedTicks,capacityTicks,missingTicks,restsAdded}=draft.parts[0]
  assert.deepEqual([usedTicks,capacityTicks,missingTicks,restsAdded],[960,3840,2880,0])
  assert.equal(draft.audit.byCode.VOICE_LENGTH,1)
  assert.equal((await inspect(draft.id)).detail[0].voices[1].beats.length,1)
  const meta=JSON.parse(fs.readFileSync(draft.files.manifest))
  assert.deepEqual([meta.parent,meta.originalSha256,meta.voiceMode],[parent.id,parent.sha256,'draft'])
  await assert.rejects(write(draft,[create]),/already exists/)
  const full=await write(draft,[{...create,op:'append',beats:[note(2880,6,5)]}])
  assert.equal(full.ready,true)
  const replaced=await write(full,[{...create,op:'replace'},{...create,voice:4,beats:[note(960,5,2)],fillRests:true}])
  assert.equal(replaced.parts[1].missingTicks,0)
  assert.ok(replaced.parts[1].restsAdded>0)
  assert.deepEqual(replaced.changedBars,[1])
  const after=await inspect(replaced.id)
  assert.deepEqual(after.detail[0].voices.map(v=>[v.track,v.voice]),[[1,1],[1,2],[1,4],[2,1]])
  assert.deepEqual(after.detail[0].voices[0],before.detail[0].voices[0])
  assert.deepEqual(after.detail[0].voices[3],before.detail[0].voices[1])
  assert.deepEqual(after.detail[1],before.detail[1])
  assert.equal(after.detail[0].voices[1].beats[0].ticks,3840)
  const cleared=await write(replaced,[{op:'clear',track:1,bar:1,voice:2}])
  assert.deepEqual((await inspect(cleared.id)).detail[0].voices.map(v=>[v.track,v.voice]),[[1,1],[1,4],[2,1]])
  assert.deepEqual(await inspect(parent.id),before)
})

test('final blocks collisions and unresolved issues elsewhere; adjacent intervals and other tracks stay independent',async t=>{
  const {build,write}=await session(t)
  const parent=await build(score)
  const adjacent={...create,bar:2,beats:[{ticks:1920,notes:[]},note(1920,1)]}
  assert.equal((await write(parent,[adjacent])).ready,true)
  const conflict={...create,beats:[note(3840,1)]}
  await assert.rejects(write(parent,[conflict]),/Part 1.*STRING_COLLISION/)
  const draft=await write(parent,[conflict],{mode:'draft'})
  assert.equal(draft.ready,false)
  assert.equal(draft.stringCollisions.counts.introduced,4)
  assert.equal(draft.audit.counts.high,4)
  await assert.rejects(write(draft,[adjacent]),/Other voice.*STRING_COLLISION/)
  const other=await write(draft,[adjacent],{mode:'draft'})
  assert.equal(other.audit.outsideTargets.length,4)
  const fixed=await write(other,[{...create,op:'replace'}])
  assert.equal(fixed.stringCollisions.counts.resolved,4)
  assert.equal(fixed.ready,true)
  const tied=await build({...score,tracks:[{name:'Ties',bars:[':1 3.6',':1 3.6{t}']}]})
  const testTie=await write(tied,[{...create,bar:2}],{mode:'draft',dryRun:true})
  assert.equal(testTie.stringCollisions.introduced[0].occupants[0].tieFromBar,1)
  await assert.rejects(write(tied,[{...create,op:'replace',voice:1}]),/tied or linked/)
})

test('failed batches preserve parent bytes, manifests and directory membership',async t=>{
  const {build,output,write}=await session(t)
  const parent=await build(score),old=fingerprint(output)
  for(const [parts,reason] of [
    [[create,{...create,bar:99}],/Part 2 .*bar 99/],
    [[create,create],/Part 2 .*Duplicate target/],
    [[{...create,op:'append'}],/Part 1 .*Missing voice/],
    [[{...create,beats:[note(),note()]}],/Part 1 .*overflow/],
    [[{...create,beats:[note(3840,6,25)]}],/Part 1 .*Fret outside/],
    [[{...create,beats:[{ticks:3840,notes:[{string:6,fret:2},{string:6,fret:3}]}]}],/Part 1 .*Duplicate string/]
  ]) await assert.rejects(write(parent,parts,{mode:'draft'}),reason)
  await assert.rejects(write(parent,[create],{expectedSha256:'0'.repeat(64)}),/expectedSha256/)
  assert.deepEqual(fingerprint(output),old)
})

test('shared bars split only at the target and multi-voice display is enabled on create',async t=>{
  const {build,inbox,write,inspect}=await session(t)
  const file=path.join(inbox,'alias.gp')
  const py=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
  const parent=await build(score)
  execFileSync(py,['-I','-B','-c',`import sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as src,zipfile.ZipFile(sys.argv[2],'x') as dst:
 for item in src.infolist():
    data=src.read(item)
    if item.filename=='Content/score.gpif':
        r=E.fromstring(data)
        a,b=r.findall('MasterBars/MasterBar/Bars')
        b.text=a.text
        r.find('Score/MultiVoice').text='0'
        data=E.tostring(r)
    dst.writestr(item,data)
 dst.writestr('Other/private',b'opaque')`,parent.files.gp,file])
  const before=await inspect('alias.gp')
  const updated=await write({...before,id:'alias.gp'},[{...create,voice:4}])
  const after=await inspect(updated.id)
  assert.deepEqual(after.detail[1],before.detail[1])
  assert.equal(after.detail[0].voices[1].voice,4)
  execFileSync(py,['-I','-B','-c',`import sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as a,zipfile.ZipFile(sys.argv[2]) as b:
 assert a.namelist()==b.namelist()
 for name in a.namelist():
    if name!='Content/score.gpif': assert a.read(name)==b.read(name)
 assert E.fromstring(b.read('Content/score.gpif')).findtext('Score/MultiVoice').startswith('1')`,file,updated.files.gp])
})

test('interrupted manifest write removes the new GP and incomplete manifest',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-voice-io-'))
  const prev=process.env.GP8_HOME
  process.env.GP8_HOME=home
  try{
    const {run}=await import('../engine.mjs?voice-write-failure')
    const parent=await run('gp_build',{score})
    const output=path.dirname(parent.files.gp),old=fingerprint(output)
    const write=fs.writeFileSync
    let count=0
    const mock=t.mock.method(fs,'writeFileSync',function(fd,...args){
      if(typeof fd==='number'&&++count===2) throw Error('Simulated disk full')
      return write.call(this,fd,...args)
    })
    try{
      await assert.rejects(run('gp_write_voice',{ref:parent.id,expectedSha256:parent.sha256,parts:[create],mode:'final'}),/Simulated disk full/)
    }finally{mock.mock.restore()}
    assert.equal(count,2)
    assert.deepEqual(fingerprint(output),old)
  }finally{
    if(prev===undefined) delete process.env.GP8_HOME
    else process.env.GP8_HOME=prev
    fs.rmSync(home,{recursive:true,force:true})
  }
})
