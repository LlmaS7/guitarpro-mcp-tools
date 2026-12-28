import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {connect} from './client.mjs'
import {compile} from '../score.mjs'
import {hash} from '../jobs.mjs'

const score={title:'Graph review',bpm:120,tracks:[{name:'T',bars:[':1 5.1',':1 r']}]}
const edits=[{op:'replaceNote',track:1,bar:1,beat:1,string:1,fret:6}]
const auth=v=>({ref:v.id,expectedSha256:v.sha256})
test('compaction checks verified parent, preserves old orphans and publishes independently',async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-compact-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const {output,inbox}=await call('gp_status')
  const base=await call('gp_build',{score})
  const plain=await call('gp_patch',{...auth(base),edits})
  const old=fs.readdirSync(output)
  const stat=await call('gp_compact',{ref:base.id})
  assert.equal(stat.compaction.after.types.Rhythm.shared,1)
  assert.equal(stat.compaction.eligible,false)
  const preview=await call('gp_compact',{...auth(plain)})
  assert.equal(preview.id,undefined)
  assert.equal(preview.compaction.removed,4)
  assert.deepEqual(fs.readdirSync(output),old)
  await assert.rejects(call('gp_compact',{ref:plain.id,dryRun:false}),/expectedSha256/)
  await assert.rejects(call('gp_compact',{ref:plain.id,dryRun:false,expectedSha256:'0'.repeat(64)}),/expectedSha256/)
  const clean=await call('gp_compact',{...auth(plain),dryRun:false})
  const direct=await call('gp_compact',{...auth(base),edits,dryRun:false})
  assert.equal(clean.sha256,preview.sha256)
  assert.equal(direct.sha256,clean.sha256)
  assert.notEqual(plain.id,clean.id)
  assert.equal((await call('gp_compare',{ref:plain.id,other:clean.id})).changedCount,0)
  assert.equal(JSON.parse(fs.readFileSync(clean.files.manifest)).compaction.removed,4)
  const next=await call('gp_patch',{...auth(plain),compact:true,edits:[{...edits[0],fret:4}]})
  const info=next.compaction
  assert.equal(info.compacted.types.Note.orphaned,1)
  assert.equal(info.compacted.types.Note.reachable,1)
  assert.equal(info.compacted.xmlBytes,info.after.xmlBytes-info.candidateBytes)
  for(const v of [base,plain,clean]) assert.equal(hash(fs.readFileSync(v.files.gp)),v.sha256)
  fs.copyFileSync(plain.files.gp,path.join(inbox,'external.gp'))
  const foreign=await call('gp_compact',{ref:'external.gp',edits:[{...edits[0],fret:3}]})
  assert.match(foreign.compaction.reasons.join(),/MCP-generated/)
  assert.equal(foreign.compaction.removed,0)
})

test('GPIF graph protects all reachable and pre-existing orphan subgraphs',()=>{
  const py=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
  execFileSync(py,['-I','-B',path.join(import.meta.dirname,'compact_checks.py')],{input:compile(score).bytes,windowsHide:true})
})
