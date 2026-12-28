import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {paths,release,hash} from '../jobs.mjs'
import {safeDir} from '../workspace.mjs'

// Interleaved stereo with distinct channels and sub-LSB rounding differences.
function samples(frames=513){
  const wav=Buffer.alloc(44+frames*4),raw=Buffer.alloc(frames*8)
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(2,22)
  wav.writeUInt32LE(44100,24);wav.writeUInt32LE(44100*4,28)
  wav.writeUInt16LE(4,32);wav.writeUInt16LE(16,34)
  wav.write('data',36);wav.writeUInt32LE(frames*4,40)
  for(let i=0;i<frames*2;i++){
    const value=(i*157)%16001-8000
    wav.writeInt16LE(value,44+2*i)
    raw.writeFloatLE((value+Math.sign(value)*.25)/32768,4*i)
  }
  // Saturation applies to the published integer WAV, not the float source.
  wav.writeInt16LE(-32768,44);raw.writeFloatLE(-1.1,0)
  wav.writeInt16LE(32767,46);raw.writeFloatLE(1.1,4)
  return {wav,raw}
}

function job(t,{name='guitarpro8-a1B2c3',marked=true,empty=false,wave=true,frames}={}){
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'gp-raw-'))
  t.after(()=>{
    safeDir(base)
    assert.equal(path.dirname(fs.realpathSync.native(base)),fs.realpathSync.native(os.tmpdir()))
    fs.rmSync(base,{recursive:true,force:true})
  })
  const id=randomUUID(),p=paths(base,id),bytes=Buffer.from('temporary score')
  const scratch=path.join(p.dir,'gp-temp'),folder=path.join(scratch,name),file=path.join(folder,'tmp.raw')
  safeDir(empty?scratch:folder,true)
  const meta={schema:1,id,scoreSha256:hash(bytes)}
  if(marked) meta.scratch=true
  const {wav,raw}=samples(frames)
  const state={disposition:'closed'}
  if(wave){
    fs.writeFileSync(p.file,wav)
    Object.assign(state,{wavVerified:true,audioSha256:hash(wav)})
  }
  if(!empty) fs.writeFileSync(file,raw)
  fs.writeFileSync(p.receipt,JSON.stringify(meta))
  fs.writeFileSync(p.copy,bytes)
  fs.writeFileSync(p.events,JSON.stringify(state)+'\n')
  const attempt=override=>release(p,bytes,{...state,...override})
  function keep(override){
    const files=[p.receipt,p.copy,p.events,...(wave?[p.file]:[]),...(empty?[]:[file])]
    const before=files.map(f=>hash(fs.readFileSync(f)))
    assert.equal(attempt(override),false)
    assert.deepEqual(files.map(f=>hash(fs.readFileSync(f))),before)
  }
  return {base,p,scratch,folder,file,attempt,keep}
}

test('release accepts only job-owned float32 samples matching the verified stereo WAV',t=>{
  const j=job(t)
  assert.equal(j.attempt(),true)
  assert.equal(j.p.scratch,j.scratch)
  assert.ok(!fs.existsSync(j.p.dir))
  const empty=job(t,{empty:true,wave:false})
  assert.equal(empty.attempt({disposition:'notStarted'}),true)
  assert.ok(!fs.existsSync(empty.p.dir))
})

test('nonempty scratch needs a receipt, closed process and verified audio digest',t=>{
  const j=job(t)
  for(const disposition of ['notStarted','retained','unknown']) j.keep({disposition})
  j.keep({wavVerified:false})
  j.keep({audioSha256:hash('stale')})
  job(t,{wave:false}).keep()
  job(t,{marked:false}).keep()
  job(t,{marked:false,empty:true,wave:false}).keep()
})

test('reject a mismatched final sample, nonfinite PCM and partial frames before deleting any files',t=>{
  for(const value of [.75,NaN,Infinity]){
    const j=job(t,{frames:32769}),data=fs.readFileSync(j.file)
    data.writeFloatLE(value,data.length-4)
    fs.writeFileSync(j.file,data)
    j.keep()
  }
  const j=job(t)
  fs.truncateSync(j.file,fs.statSync(j.file).size-1)
  j.keep()
  const malformed=job(t)
  fs.truncateSync(malformed.p.file,41)
  malformed.keep({audioSha256:hash(fs.readFileSync(malformed.p.file))})
})

test('reject unexpected scratch contents even if the expected tmp.raw matches',t=>{
  for(const name of ['guitarpro8-12345','guitarpro8-1234567','guitarpro8-abc_12','other-abc123'])
    job(t,{name}).keep()
  for(const location of ['folder','scratch']){
    const j=job(t),extra=path.join(j[location],'keep.txt')
    fs.writeFileSync(extra,'other data')
    j.keep()
    assert.equal(fs.readFileSync(extra,'utf8'),'other data')
  }
  const j=job(t),other=path.join(j.scratch,'guitarpro8-Xx3456')
  fs.mkdirSync(other)
  const second=path.join(other,'tmp.raw')
  fs.copyFileSync(j.file,second)
  j.keep()
  assert.deepEqual(fs.readFileSync(second),fs.readFileSync(j.file))
})

test('reject hard-linked raw samples',t=>{
  const j=job(t),alias=path.join(j.base,'other.raw')
  try{fs.linkSync(j.file,alias)}catch(e){
    if(['EPERM','EACCES','ENOTSUP'].includes(e.code)) return t.skip('Hard links unavailable: '+e.code)
    throw e
  }
  j.keep()
  assert.equal(fs.statSync(alias).nlink,2)
})

test('reject directory junctions at both scratch levels',t=>{
  for(const level of ['folder','scratch']){
    const linked=job(t),outside=path.join(linked.base,'outside')
    fs.renameSync(linked[level],outside)
    try{fs.symlinkSync(outside,linked[level],process.platform==='win32'?'junction':'dir')}catch(e){
      if(['EPERM','EACCES','ENOTSUP'].includes(e.code)) return t.skip('Links unavailable: '+e.code)
      throw e
    }
    linked.keep()
    assert.ok(fs.lstatSync(linked[level]).isSymbolicLink())
  }
})
