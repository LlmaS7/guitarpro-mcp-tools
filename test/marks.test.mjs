import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {execFileSync} from 'node:child_process'
import {connect} from './client.mjs'
import {compile,detail,summary} from '../score.mjs'
import {quantize} from '../grid.mjs'

const first={op:'setTechnique',track:1,bar:1,beat:1,string:1}
const score={title:'Mark check',bpm:120,tracks:[{name:'Target',bars:[':2 5.1 7.1',':2 9.1 7.2']}]}
async function session(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-marks-'))
  const {c,call}=await connect(home)
  t.after(async()=>{await c.close();fs.rmSync(home,{recursive:true,force:true})})
  const parent=await call('gp_build',{score})
  const patch=(src,...edits)=>call('gp_patch',{ref:src.id,expectedSha256:src.sha256,edits:edits.map(e=>({...first,...e}))})
  const read=async(src,beat=1)=>(await call('gp_inspect',{ref:src.id,count:2})).detail[0].voices[0].beats[beat-1].notes[0]
  return {parent,patch,read}
}

function flags(src){
  const py=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
  return JSON.parse(execFileSync(py,['-I','-B','-c',`import sys,zipfile,json,xml.etree.ElementTree as E
r=E.fromstring(zipfile.ZipFile(sys.argv[1]).read('Content/score.gpif'))
node=r.find('MasterBars/MasterBar')
for tag in ['Bar','Voice','Beat','Note']:
 key=node.findtext(tag+'s').split()[0]
 node=r.find("%ss/%s[@id='%s']"%(tag,tag,key))
print(json.dumps([int(node.findtext("Properties/Property[@name='Slide']/Flags",'0')),int(node.findtext("Accent",'0'))]))`,src.files.gp]))
}

test('named slides and accents preserve other bits and existing numeric masks',async t=>{
  const {parent,patch,read}=await session(t)
  let result=await patch(parent,{slideIn:'fromBelow',slideOut:'legato',accent:'heavy',staccato:true})
  assert.deepEqual(flags(result),[18,5])
  const n=await read(result)
  assert.deepEqual(n.marks,{slideIn:'fromBelow',slideOut:'legato',accent:'heavy',staccato:true})
  assert.equal(n.slideFlags,18)
  assert.deepEqual(n.slideTo,{bar:1,beat:2,fret:7})
  result=await patch(result,{slideIn:null,accent:'tenuto'})
  assert.deepEqual(flags(result),[2,17])
  result=await patch(result,{slideOut:'shift',accent:null})
  assert.deepEqual(flags(result),[1,1])
  assert.deepEqual((await read(result)).marks,{slideOut:'shift',staccato:true})
  result=await patch(result,{slideIn:'fromAbove',staccato:null})
  assert.deepEqual(flags(result),[33,0])
  result=await patch(result,{slide:18,accent:9})
  assert.deepEqual(flags(result),[18,9])
  const numeric=await read(result)
  assert.deepEqual([numeric.slide,numeric.accent,numeric.slideFlags],[2,1,18])
  const cross=await patch(parent,{beat:2,slideOut:'legato'})
  assert.deepEqual((await read(cross,2)).slideTo,{bar:2,beat:1,fret:9})
  await assert.rejects(patch(parent,{slide:2,slideIn:'fromBelow'}),/numeric slide OR/)
  await assert.rejects(patch(parent,{accent:9,staccato:true}),/numeric accent OR/)
  await assert.rejects(patch(parent,{slide:3}),/one slide out/)
  await assert.rejects(patch(parent,{bar:2,slideOut:'shift',ghost:true}),/target note|linked slide/)
})

test('named bends use semitones, rounded positions and explicit clear; legacy setBend remains compatible',async t=>{
  const {parent,patch,read}=await session(t)
  const curve={mid:2,to:0,midPercent:33,holdPercent:66}
  const named=await patch(parent,{bend:curve})
  const n=await read(named)
  assert.deepEqual(n.bend,[[0,0],[20,4],[40,4],[60,0]])
  assert.equal(n.marks.bend.mid,2)
  assert.equal(n.marks.bend.midPercent,33.333333)
  assert.equal(n.marks.bend.holdPercent,66.666667)
  assert.equal((await read(await patch(named,{bend:null}))).bend,undefined)
  const legacy=await patch(parent,{op:'setBend',points:n.bend})
  assert.deepEqual((await read(legacy)).marks,n.marks)
  assert.equal((await read(await patch(legacy,{op:'setBend',points:[]}))).bend,undefined)
  await assert.rejects(patch(parent,{bend:{to:1.25}}),/half-semitone/)
  await assert.rejects(patch(parent,{bend:{to:1,mid:2,midPercent:33,holdPercent:33.1}}),/increasing/)
  await assert.rejects(patch(parent,{bend:{to:2,mid:1,midPercent:20}}),/Curve cannot be preserved/)
  await assert.rejects(patch(parent,{op:'setBend',points:[[0,0],[20,2],[40,4],[60,0]]}),/one middle/)
})

test('explicit low-to-high tuning preserves the displayed string, fret, capo and open pitch',()=>{
  for(const [tuning,capo,string,program] of [
    [[38,45,50,55,59,64],2,6,25],[[35,40,45,50,55,59,64],1,7,25],
    [[28,33,38,43],0,1,33],[[40,45,50,55,59,64],2,1,25]
  ]){
    const pitch=tuning[tuning.length-string]+capo+3
    const transcribe=(tuning,tuningOrder)=>quantize({title:'Tuning test',bpm:120,
      tracks:[{name:'Track',tuning,tuningOrder,program,capo,events:[{startMs:0,endMs:2000,pitches:[pitch],strings:[string]}]}]})
    const {doc}=transcribe(tuning,'lowToHigh')
    const s=compile(doc).score,st=summary(s).tracks[0].staves[0]
    assert.deepEqual(st.tuningLowToHigh,tuning)
    assert.deepEqual(st.tuning,tuning.toReversed())
    assert.equal(st.capo,capo)
    assert.deepEqual(transcribe(st.tuning,'highToLow').doc,doc)
    const n=detail(s,1,1)[0].voices[0].beats[0].notes[0]
    assert.deepEqual([n.string,n.fret,n.midi],[string,3,pitch])
  }
  const s=compile({title:'Non-fretted',bpm:120,tracks:[
    {name:'Violin',tuning:[],program:40,bars:[':1 C4']},{type:'percussion',name:'Drums',bars:[':1 36']}
  ]}).score
  for(const t of summary(s).tracks) assert.ok(!('tuningLowToHigh' in t.staves[0]))
})
