import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {connect} from './client.mjs'
const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp8-'))
const input={title:'无声测试',bpm:100,tracks:[{name:'轨一',bars:[':1 r',':1 r']}]}
test('stdio acceptance',async t=>{
  const [a,b]=await Promise.all([connect(home),connect(home)])
  t.after(async()=>{await Promise.all([a.c.close(),b.c.close()]);fs.rmSync(home,{recursive:true,force:true})})
  await t.test('all tool schemas have uniform array items',async()=>{
    const {tools}=await a.c.listTools()
    assert.equal(tools.length,32)
    for(const name of ['gp_write_voice','gp_reference','gp_structure','gp_instruments','gp_backing','gp_compact'])
      assert.ok(tools.some(t=>t.name===name),name)
    for(const tool of tools) assert.doesNotMatch(JSON.stringify(tool.inputSchema),/"items":\[/)
  })
  await t.test('invalid meter is rejected by both entry points',async()=>{
    for(const meter of [[4],[3,3],[4,4,4],[0,4]]){
      await assert.rejects(a.call('gp_build',{score:{...input,meter},dryRun:true}))
      await assert.rejects(a.call('gp_transcribe',{input:{title:'Test',bpm:120,meter,tracks:[{name:'T',events:[]}]},dryRun:true}))
    }
  })
  const {output,inbox}=await a.call('gp_status')
  await t.test('dry run writes nothing',async()=>{
    await a.call('gp_build',{score:input,dryRun:true,open:true})
    assert.equal(fs.readdirSync(output).length,0)
  })
  const [x,y]=await Promise.all([a,b].map(c=>c.call('gp_build',{score:input,svg:true})))
  await t.test('concurrent exports with embedded SVG font',()=>{
    assert.notEqual(x.id,y.id)
    assert.match(fs.readFileSync(x.files.svg,'utf8'),/data:font\/woff2/)
  })
  await t.test('revision, old version and comparison',async()=>{
    const r=await b.call('gp_revise',{id:x.id,edits:[{track:1,start:2,bars:[':2 r r']}]})
    const diff=await a.call('gp_compare',{ref:x.id,other:r.id})
    assert.deepEqual(diff.changedBars,[2])
    assert.equal((await b.call('gp_inspect',{ref:x.id})).sha256,x.sha256)
    await assert.rejects(a.call('gp_revise',{id:x.id,edits:[{track:1,start:3,bars:[':1 r']}]}),/outside/)
  })
  await t.test('GPIF: preserve non-score files and change Chinese tags',async()=>{
    const file=path.join(inbox,'原件.gp')
    fs.copyFileSync(x.files.gp,file)
    execFileSync(process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3'),['-I','-c',"import sys,zipfile; zipfile.ZipFile(sys.argv[1],'a').writestr('Content/opaque.bin',bytes(range(256)))",file])
    const r=await a.call('gp_tags',{ref:'原件.gp',fields:{title:'海 & 雪',artist:'A',track1:'弦乐',album:'测试'}})
    assert.equal(r.title,'海 & 雪')
    assert.equal(r.tracks[0].name,'弦乐')
    execFileSync(process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3'),['-I','-c',"import sys,zipfile; a,b=map(zipfile.ZipFile,sys.argv[1:]); assert a.namelist()==b.namelist() and all(a.read(f)==b.read(f) for f in a.namelist() if f!='Content/score.gpif')",file,r.files.gp])
    assert.equal((await b.call('gp_inspect',{ref:'原件.gp'})).title,input.title)
  })
  await t.test('bad input, path confinement and recovery',async()=>{
    fs.writeFileSync(path.join(inbox,'bad.gp'),'broken')
    await assert.rejects(b.call('gp_inspect',{ref:'bad.gp'}),/GPIF/)
    await assert.rejects(b.call('gp_inspect',{ref:'../bad.gp'}))
    await assert.rejects(b.call('gp_build',{score:input,extra:true}))
    fs.appendFileSync(y.files.gp,'changed')
    await assert.rejects(b.call('gp_inspect',{ref:y.id}),/changed/)
    await assert.rejects(b.call('gp_revise',{id:y.id,bpm:110}),/changed/)
    assert.equal((await b.call('gp_inspect',{ref:x.id,count:1})).detail.length,1)
  })
  await t.test('timestamp input through actual SDK',async()=>{
    const r=await a.call('gp_transcribe',{input:{title:'Check',bpm:120,tracks:[{name:'Test',events:[{startMs:0,endMs:2200,pitches:[64],confidence:.5}]}]}})
    assert.equal(r.qa.reviewCount,1)
    assert.equal(r.bars,2)
    assert.ok((await b.call('gp_history')).recent.some(e=>e.id===r.id&&e.editable))
  })
})
