// Opt-in real GP8 desktop smoke test. Keep unexpected windows and test
// artifacts on failure. No user files, input simulation or system settings.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {storage,safeDir} from '../workspace.mjs'
import {findExecutable} from '../desktop.mjs'
import {observations} from '../audio-compare.mjs'
import {analyzeWav} from '../wav.mjs'
import {hash,desktopSession} from '../jobs.mjs'
import {connect} from './client.mjs'

const root=storage().base
const home=path.join(root,'acceptance',randomUUID())
safeDir(home,true)
const {c,call}=await connect(home)
let ok=false
function checkFolder(controller){
  if(process.argv.includes('--check-folder')) assert.equal(controller.exportFolder,'closed')
}
try{
  const status=await call('gp_status')
  console.log('Test workspace:',home)
  assert.equal(status.desktop.installed,true,'GP8 is not installed')
  assert.equal(status.desktop.running,false,'Cannot confirm an idle GP8 installation')
  const song={title:'MCP export check',bpm:120,tracks:[{name:'Pulse',program:27,bars:[':4 0.1 r :2 r',':1 r']}]}
  if(process.argv.includes('--long')){
    song.tracks[0].bars=Array.from({length:64},(_,i)=>i%8===0?':4 0.1 r :2 r':':1 r')
  }
  const expectedMs=song.tracks[0].bars.length*2000
  const {id,files,sha256}=await call('gp_build',{score:song})
  let options={ref:id,mode:'gp8'},expected=sha256
  const from=process.argv.find(x=>x.startsWith('--from='))?.slice(7)
  if(from&&!['MP3','FLAC','WAV'].includes(from)) throw Error('Expected MP3, FLAC or WAV')
  if(from||process.argv.includes('--rse')){
    // alphaTab emits a MIDI track. GP8 can disable the audio menu on
    // all-MIDI scores, so create a separate local RSE test fixture.
    const {execFileSync}=await import('node:child_process')
    const target=path.join(status.inbox,'pulse.gp')
    execFileSync(process.env.GP8_PYTHON||'python',['-I','-B','-c',[
      'import zipfile,sys',
      'with zipfile.ZipFile(sys.argv[1]) as z, zipfile.ZipFile(sys.argv[2],"x") as out:',
      ' for item in z.infolist():',
      '  b=z.read(item)',
      '  if item.filename=="Content/score.gpif": b=b.replace(b"<AudioEngineState>MIDI</AudioEngineState>",b"<AudioEngineState>RSE</AudioEngineState>")',
      '  out.writestr(item,b)'
    ].join('\n'),files.gp,target])
    expected=hash(fs.readFileSync(target))
    options.ref='pulse.gp'
  }
  if(process.argv.includes('--cancel')){
    const {jobId}=await call('gp_render_start',{...options,cache:'refresh'})
    let requested=false,finished=false
    for(let j=0;j<300&&!finished;j++){
      const row=await call('gp_render_result',{jobId})
      if(!requested&&row.progress?.stage==='VERIFY_SCORE'){
        console.log('Cancel during',row.progress.stage)
        await call('gp_render_cancel',{jobId})
        requested=true
      }
      if(['completed','failed','cancelled'].includes(row.status)){
        assert.equal(row.status,'cancelled',JSON.stringify(row))
        assert.equal(row.error.code,'CANCELLED')
        assert.equal(row.error.retained,false)
        finished=true
        break
      }
      await new Promise(resolve=>setTimeout(resolve,150))
    }
    assert.ok(requested&&finished)
    assert.deepEqual((await call('gp_status')).jobs,[])
    assert.equal(fs.readdirSync(status.output).some(f=>f.endsWith('.wav')),false)
  }
  if(process.argv.includes('--sync')){
    const {execFileSync}=await import('node:child_process')
    const rest=await call('gp_build',{score:{title:'Silent sync check',bpm:120,tracks:[{name:'Rest',bars:[':1 r',':1 r']}]}})
    const fixture=(...args)=>execFileSync(process.env.GP8_PYTHON||'python',
      ['-I','-B',path.join(import.meta.dirname,'sync-fixture.py'),...args],{windowsHide:true})
    const target=path.join(status.inbox,'sync-rest.gp')
    fixture('attach',rest.files.gp,target,'{}')
    const before=hash(fs.readFileSync(target))
    const pulse=analyzeWav(fixture('pulse'),{startMs:250,durationMs:2100})
    assert.ok(pulse.peakDbFS>-1&&pulse.candidates[0].ms===1000)
    const request={refs:['sync-rest.gp'],mode:'gp8',startBar:1,count:1,preRollBars:0,audio:false}
    const result=await call('gp_audition',{...request,cache:'refresh'})
    const [clip]=result.clips
    const wav=analyzeWav(fs.readFileSync(path.join(status.output,clip.file)))
    console.log('Sync check',JSON.stringify({reference:clip.reference,pulseDb:pulse.peakDbFS,
      scoreMs:clip.scoreDurationMs,renderMs:wav.totalMs,peakDb:wav.peakDbFS,controller:result.controller}))
    checkFolder(result.controller)
    assert.equal(result.nativeExports,1)
    assert.deepEqual(clip.reference,{status:'exact',startMs:250,endMs:2350,durationMs:2100,aligned:false,mixed:false})
    assert.equal(clip.scoreDurationMs,2000)
    assert.ok(Math.abs(wav.totalMs-2000)<=20)
    assert.ok(wav.peakDbFS===null||wav.peakDbFS < -75,'unexpected audio in all-rest score')
    assert.equal((await call('gp_audition',{...request,cache:'only'})).cacheHits,1)
    assert.equal(hash(fs.readFileSync(target)),before)
    assert.deepEqual((await call('gp_status')).jobs,[])
    fs.unlinkSync(target)
  }
  if(process.argv.includes('--batch')){
    const loc={track:1,bar:1,beat:1,string:1}
    const variants=[{name:'A'},{name:'B',edits:[{...loc,op:'replaceNote',fret:2}]},
      {name:'C',edits:[{...loc,op:'replaceNote',fret:4},
        ...(process.argv.includes('--plain')?[]:[{...loc,op:'setHarmonic',type:'Pinch',harmonicFret:4}]) ]},
      {name:'D',edits:[{...loc,op:'replaceNote',fret:5}]}]
    for(const n of process.argv.includes('--four')?[4]:[2,4]){
      const request={ref:id,variants:variants.slice(0,n),mode:'gp8',audio:false,preRollBars:0}
      const r=await call('gp_variation_test',{...request,cache:'refresh'})
      assert.equal(r.nativeExports,1)
      assert.equal(r.clips.length,n)
      const pitches=r.clips.map(t=>{
        const b=fs.readFileSync(path.join(status.output,t.file))
        const s=observations(analyzeWav(b,{durationMs:420},false,true)).summary
        return [s.medianMidi,s.confidence,s.peakFrequenciesHz]
      })
      console.log('Batch',n,r.clips.map(t=>[t.totalMs,t.peakDbFS]),JSON.stringify(pitches),r.controller)
      checkFolder(r.controller)
      assert.equal(new Set(r.clips.map(t=>hash(fs.readFileSync(path.join(status.output,t.file))))).size,n)
      assert.ok(r.clips.every(t=>Math.abs(t.totalMs-2000)<=20&&t.peakDbFS!==null))
      assert.equal((await call('gp_variation_test',{...request,cache:'only'})).cacheHits,n)
      assert.deepEqual((await call('gp_status')).jobs,[])
    }
  }
  const count=Number(process.argv.slice(2).find(a=>!a.startsWith('--'))||1)
  assert.ok(Number.isInteger(count)&&count>=1&&count<=30)
  for(let i=1;i<=count;i++){
    if(from){
      // Drive the same verified selector twice in one dialog to cover a
      // non-WAV initial state, without saving an MP3 or changing settings.
      const file=path.join(home,'format-'+randomUUID()+'.ps1')
      const source=fs.readFileSync(path.resolve(import.meta.dirname,'../gp8.ps1'),'utf8')
      const test=source.replace('try{Select-GPWav}catch{',
        "Select-GPWav '"+from+"'\n $script:job.attempts=0\n try{Select-GPWav}catch{")
      assert.notEqual(test,source)
      fs.writeFileSync(file,test,{flag:'wx'})
      try{
        const bytes=fs.readFileSync(path.join(status.inbox,'pulse.gp'))
        const info=desktopSession({exe:findExecutable(),controller:file,base:home,bytes,consume:data=>analyzeWav(data,{durationMs:10000})})
        console.log('Format check',i,info.totalMs,info.controller)
        checkFolder(info.controller)
        assert.equal(info.controller.beforeFormat,from)
        assert.equal(info.controller.format,'WAV')
        assert.equal(info.controller.window,'closed')
        assert.equal(info.controller.attempts===0,from==='WAV')
        assert.ok(Math.abs(info.totalMs-expectedMs)<=50&&info.peakDbFS!==null)
        assert.deepEqual((await call('gp_status')).jobs,[])
      }finally{
        if(fs.readFileSync(file,'utf8')===test) fs.unlinkSync(file)
      }
      continue
    }
    const r=await c.callTool({name:'gp_render',arguments:{...options,cache:'refresh'}},undefined,{timeout:210000})
    assert.ok(!r.isError,r.content[0].text)
    const info=r.structuredContent
    console.log('Native export',i,info.durationMs,info.peakDbFS,info.controller)
    checkFolder(info.controller)
    assert.ok(!info.silent&&!info.cacheHit&&!info.retainedJob)
    assert.equal(info.scoreSha256,expected)
    assert.equal(info.rseCopy,!process.argv.includes('--rse'))
    assert.equal(hash(fs.readFileSync(files.gp)),sha256)
    assert.ok(Math.abs(info.durationMs-expectedMs)<=50)
    assert.equal(info.sha256,hash(fs.readFileSync(info.file)))
    assert.equal((await call('gp_render',{...options,cache:'only'})).cacheHit,true)
    if(i===1){
      const audit=await call('gp_audit',{ref:options.ref,renderFile:path.basename(info.file),checks:['renderConsistency']})
      assert.ok(audit.render.scoreMatches&&audit.render.audioMatches&&audit.render.complete)
      const args={file:path.basename(info.file),durationMs:1000}
      const expectedClip=Buffer.from(analyzeWav(fs.readFileSync(info.file),args,true).audio,'base64')
      const evidence=await call('gp_listen',{...args,audioProfile:'analysis'})
      assert.equal(evidence.audioDelivery.sent,false)
      const first=await call('gp_listen',{...args,audioProfile:'standard'})
      assert.equal(first.audioDelivery.sent,true)
      assert.equal(first.outputSha256,hash(expectedClip))
      const duplicate=await call('gp_listen',{...args,audioProfile:'standard'})
      assert.equal(duplicate.audioDelivery.sent,false)
      const clipId=first.audioDelivery.clips[0].clipId
      const reply=await c.callTool({name:'gp_replay',arguments:{clipId}})
      const replay=Buffer.from(reply.content.find(v=>v.type==='audio').data,'base64')
      assert.ok(replay.equals(expectedClip))
      assert.equal(hash(fs.readFileSync(info.file)),info.sha256)
      assert.equal(hash(fs.readFileSync(files.gp)),sha256)
      if(options.ref==='pulse.gp') assert.equal(hash(fs.readFileSync(path.join(status.inbox,options.ref))),expected)
      console.log('GP8 PCM16 replay identical, GP and full WAV unchanged',first.audioDelivery)
    }
    assert.deepEqual((await call('gp_status')).jobs,[])
  }
  ok=true
}finally{
  await c.close()
  if(ok){
    safeDir(home)
    assert.equal(path.dirname(fs.realpathSync.native(home)),fs.realpathSync.native(path.join(root,'acceptance')))
    // Test-only folder. Unexpected material should survive for inspection.
    for(const dir of ['jobs','output','inbox']){
      const d=path.join(home,dir)
      if(!fs.existsSync(d)) continue
      safeDir(d)
      for(const name of fs.readdirSync(d)){
        if(!(dir==='inbox'&&name==='pulse.gp')&&(dir!=='output'||!/^([a-f0-9-]{36}\.(json|gp|atex|gp8\.wav)|\.gp-(render|ranges)-[a-f0-9]{64}\.json|\.gp-retired-[a-f0-9-]{36}\.json)$/.test(name)))
          throw Error('Unexpected file retained in '+home)
        fs.unlinkSync(path.join(d,name))
      }
      fs.rmdirSync(d)
    }
    fs.rmdirSync(home)
  }
}
