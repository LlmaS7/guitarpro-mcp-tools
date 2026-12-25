import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {connect} from './client.mjs'

test('stdio credits, header templates and fractional RSE controls on silent data',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-credits-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {inbox,output}=await call('gp_status')
  const {id,files}=await call('gp_build',{score:{title:'Rest',bpm:120,tracks:[{name:'T',bars:[':1 r']}]}})
  const initial=fs.readdirSync(output)
  const fields={subtitle:'现场编配',artist:'测试乐队',music:'A & B',tabber:'C',copyright:'© Test',
    instructions:'Read "slowly"',notices:'Rehearsal',words:'D',wordsAndMusic:'E'}
  const header={artist:{text:'%ARTIST% · 现场版',align:'center',visible:true},music:{align:'left'},tabber:{align:'right'}}
  const before=await call('gp_tags',{ref:id})
  assert.equal(before.fields.title,'Rest')
  assert.equal(before.fields.tabber,'')
  const dry=await call('gp_tags',{ref:id,fields,header,dryRun:true})
  assert.deepEqual(dry.tags.header,header)
  await assert.rejects(call('gp_tags',{ref:id,header:{artist:{}}}))
  await assert.rejects(call('gp_tags',{ref:id,fields:{unexpected:'no'}}))
  assert.deepEqual(fs.readdirSync(output),initial)
  const copy=await call('gp_tags',{ref:id,fields,header})
  const next=await call('gp_tags',{ref:copy.id,header:{artist:{visible:false}}})
  const updated=await call('gp_tags',{ref:next.id})
  assert.deepEqual(updated.fields,{...before.fields,...fields})
  assert.deepEqual(updated.header,{...header,artist:{...header.artist,visible:false}})
  assert.deepEqual(await call('gp_tags',{ref:id}),before)
  assert.equal((await call('gp_compare',{ref:id,other:next.id})).changedCount,0)

  // Add a synthetic chain only to the isolated test input.
  const ref='strip.gp'
  execFileSync(process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3'),['-I','-c',[
    'import sys,zipfile',
    'fx=b\'<RSE><EffectChain><Effect id="Mock"><Parameters>0.125 0.50</Parameters></Effect></EffectChain></RSE>\'',
    "with zipfile.ZipFile(sys.argv[1]) as src,zipfile.ZipFile(sys.argv[2],'x') as dst:",
    " for name in src.namelist():",
    '  data=src.read(name)',
    "  if name=='Content/score.gpif': data=data.replace(b'</Sound>',fx+b'</Sound>',1)",
    '  dst.writestr(name,data)'
  ].join('\n'),files.gp,path.join(inbox,ref)])
  const read=async ref=>(await call('gp_mix',{ref})).mix[0]
  const original=await read(ref)
  const fx={sound:1,effect:1,id:'Mock',parameters:[0.25,0.5]}
  const edit=effects=>({ref,edits:[{track:1,volume:11.75,pan:7.1,effects}]})
  const corrected=await call('gp_mix',edit([fx]))
  const out=await read(corrected.id)
  assert.equal(out.volume,11.75)
  assert.equal(out.pan,7.1)
  assert.deepEqual(out.sounds[0].effects,[{id:'Mock',parameters:[0.25,0.5]}])
  assert.deepEqual(await read(ref),original)
  assert.equal((await call('gp_compare',{ref,other:corrected.id})).changedCount,0)
  const saved=fs.readdirSync(output)
  for(const patch of [{sound:2},{effect:0},{id:'wrong'},{parameters:[0.1]},{parameters:[0.1,1.2]}])
    await assert.rejects(call('gp_mix',edit([{...fx,...patch}])))
  await assert.rejects(call('gp_mix',edit([fx,fx])))
  assert.deepEqual(fs.readdirSync(output),saved)
})
