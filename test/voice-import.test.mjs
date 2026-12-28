import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {compile,detail,load} from '../score.mjs'
import {connect} from './client.mjs'

const python=process.env.GP8_PYTHON||(process.platform==='win32'?'python':'python3')
const py=(code,input,...args)=>execFileSync(python,['-I','-B','-c',code,...args],{input,windowsHide:true,stdio:'pipe'})
const view=bytes=>execFileSync(python,['-I','-B',path.join(import.meta.dirname,'../gpif.py')],{
  input:Buffer.concat([Buffer.from('{"importView":true}\n'),bytes]),windowsHide:true,stdio:'pipe'
})
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const song=(a,b)=>compile({title:'Voice slots',bpm:120,tracks:[{name:'A',bars:a},{name:'B',bars:b}]}).bytes
const base=song([':1 5.1',':1 r'],[':1 3.6',':1 2.6'])
// Use the exporter for notes and rhythms. Only change the graph of references.
const fixture=(edit,bytes=base)=>py(`import io,sys,zipfile,xml.etree.ElementTree as E
from copy import deepcopy
src=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
key='Content/score.gpif'
r=E.fromstring(src.read(key))
m,n=r.findall('MasterBars/MasterBar/Bars')
bars={bar.get('id'):bar.find('Voices') for bar in r.findall('Bars/Bar')}
a,b,c,d=[bars[i] for i in (m.text+' '+n.text).split()]
${edit}
out=io.BytesIO()
with zipfile.ZipFile(out,'w') as dest:
 for item in src.infolist():
    dest.writestr(item,E.tostring(r) if item.filename==key else src.read(item))
 dest.writestr('Private/opaque.dat',b'preserve')
sys.stdout.buffer.write(out.getvalue())`,bytes)

test('unequal voice slots: inspect and patch V2 without leaking the decoder view into the file',async()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-voices-'))
  const {c,call}=await connect(home)
  try{
    const {inbox}=await call('gp_status')
    const ref='uneven.gp',source=path.join(inbox,ref)
    const bytes=fixture("a.text+=' '+b.text+' -1 -1'")
    fs.writeFileSync(source,bytes)
    const inspect=ref=>call('gp_inspect',{ref,count:2})
    const before=await inspect(ref)
    assert.equal(before.sha256,digest(bytes))
    assert.deepEqual(before.detail.map(row=>row.voices.map(v=>[v.track,v.voice])),[[[1,1],[1,2],[2,1]],[[1,1],[2,1]]])
    const firstNotes=row=>row.voices.map(v=>[v.beats[0].notes[0].string,v.beats[0].notes[0].fret])
    assert.deepEqual(firstNotes(before.detail[0]),[[1,5],[6,3],[6,3]])
    const result=await call('gp_patch',{ref,expectedSha256:before.sha256,
      edits:[{op:'replaceNote',track:1,bar:1,voice:2,beat:1,string:6,fret:4}]})
    assert.deepEqual(result.changedBars,[1])
    const after=await inspect(result.id)
    assert.deepEqual(firstNotes(after.detail[0]),[[1,5],[6,4],[6,3]])
    assert.deepEqual(after.detail[1],before.detail[1])
    assert.deepEqual(after.detail[0].voices.filter(v=>v.voice===1),before.detail[0].voices.filter(v=>v.voice===1))
    assert.equal(digest(fs.readFileSync(source)),before.sha256)
    assert.equal(digest(fs.readFileSync(result.files.gp)),after.sha256)
    py(`import sys,zipfile,xml.etree.ElementTree as E
with zipfile.ZipFile(sys.argv[1]) as src,zipfile.ZipFile(sys.argv[2]) as dst:
 assert src.namelist()==dst.namelist()
 for k in src.namelist():
    if k!='Content/score.gpif': assert src.read(k)==dst.read(k),k
 r=E.fromstring(dst.read('Content/score.gpif'))
 bars={b.get('id'):b.findtext('Voices').split() for b in r.findall('Bars/Bar')}
 assert [[len(bars[i]) for i in m.text.split()] for m in r.findall('MasterBars/MasterBar/Bars')]==[[4,1],[1,1]]`,
    undefined,source,result.files.gp)
  }finally{
    await c.close()
    fs.rmSync(home,{recursive:true,force:true})
  }
})

const widths=s=>s.tracks.flatMap(t=>t.staves.map(st=>st.bars.map(b=>b.voices.length)))
const active=s=>detail(s,1,2).map(row=>row.voices.map(v=>[v.track,v.staff,v.voice]))

test('short then long: pickup and cross-bar tie survive sparse V4 slots',()=>{
  const bytes=song([':4 5.1 5.1 5.1 5.1',':1 5.1{t}'],[':4 r r r r',':1 3.6'])
  const raw=fixture(`
E.SubElement(r.find('MasterTrack'),'Anacrusis')
for slot in [a,b]:
    beats=r.find("Voices/Voice[@id='%s']/Beats" % slot.text)
    beats.text=beats.text.split()[-1]
c.text+=' -1 -1 '+d.text`,bytes)
  const s=load(view(raw))
  assert.deepEqual(widths(s),[[4,4],[1,1]])
  assert.deepEqual(active(s),[[[1,1,1],[2,1,1]],[[1,1,1],[1,1,4],[2,1,1]]])
  assert.equal(s.masterBars[0].isAnacrusis,true)
  assert.equal(s.masterBars[0].calculateDuration(),960)
  const [first,second]=s.tracks[0].staves[0].bars
  const note=bar=>bar.voices[0].beats[0].notes[0]
  assert.equal(note(second).isTieDestination,true)
  assert.equal(note(second).tieOrigin,note(first))
})

test('shared bars are split before padding each staff in master-track order',()=>{
  const raw=fixture(`
tracks=r.find('Tracks')
staves=tracks[0].find('Staves')
staves.append(deepcopy(staves[0]))
tracks[:]=tracks[::-1]
left,right=m.text.split()
m.text=f'{left} {right} {right}'
left,right=n.text.split()
n.text=f'{left} {left} {right}'
a.text+=' -1 -1 '+b.text
d.text+=' '+c.text`)
  const s=load(view(raw))
  assert.deepEqual(s.tracks.map(t=>t.name),['A','B'])
  assert.deepEqual(widths(s),[[4,4],[1,1],[2,2]])
  assert.deepEqual(active(s),[[[1,1,1],[1,1,4],[1,2,1],[2,1,1]],[[1,1,1],[1,2,1],[2,1,1],[2,1,2]]])
})

test('invalid references identify the bar, staff and affected voice when available',()=>{
  for(const [edit,reason] of [
    ["n.text=n.text.split()[0]",/Bar 2: expected 2 staff references, got 1/],
    ["m.text=m.text.split()[0]+' 999'",/Bar 1 track 2 staff 1: missing Bar 999/],
    ["c.text+=' -1 999'",/Bar 2 track 1 staff 1 V3: missing Voice 999/],
    ["b.text+=' -1 -1 -1 -1'",/Bar 1 track 2 staff 1: expected 1-4 voice slots, got 5/],
    ["d.text=''",/Bar 2 track 2 staff 1: expected 1-4 voice slots, got 0/]
  ]) assert.throws(()=>view(fixture(edit)),reason)
})

test('a long single-voice score needs no rewritten archive',()=>{
  const bytes=compile({title:'Long',bpm:120,tracks:[{name:'Solo',bars:Array(512).fill(':1 5.1')}]}).bytes
  assert.deepEqual(view(bytes),Buffer.from('OK'))
})

test('GP8 Save As violin placeholder strings keep the actual MIDI and do not affect guitar',()=>{
  const original=compile({title:'GP8 save check',bpm:120,tracks:[
    {name:'Guitar',bars:[':1 5.1',':1 r']},
    {name:'Violin',program:40,tuning:[],bars:[':1 A4',':1 r']}
  ]}).bytes
  const saved=`props=r.findall('Tracks/Track')[1].find('Staves/Staff/Properties')
t=E.SubElement(props,'Property',name='Tuning')
E.SubElement(t,'Pitches').text='0 0 0 0 0 0'
E.SubElement(t,'Instrument').text='Undefined'
props=r.findall('Notes/Note')[-1].find('Properties')
for p in list(props):
 if p.get('name') in ('Octave','Tone'): props.remove(p)
for name,value in [('String','0'),('Fret','-2147483648')]:
 E.SubElement(E.SubElement(props,'Property',name=name),name).text=value`
  const bytes=fixture(saved,original),before=digest(bytes)
  const decoded=load(view(bytes))
  assert.deepEqual(detail(decoded,1,2),detail(load(original),1,2))
  assert.equal(decoded.tracks[1].staves[0].tuning.length,0)
  assert.equal(before,digest(bytes))
  assert.throws(()=>view(fixture(saved+"\nprops.remove(props.find(\"Property[@name='Midi']\"))",original)),/Unverified unfretted/)
})
