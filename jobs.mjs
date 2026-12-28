import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {analyzeWav,matchesGpRaw} from './wav.mjs'
import {spawnSync} from 'node:child_process'
import {ordinary,safeDir,uuidPattern} from './workspace.mjs'

export const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
export const modePolicy=()=>['offline','nonIntrusive','interactive'].includes(process.env.GP8_DESKTOP)?process.env.GP8_DESKTOP:'unattended'
export function fault(code,message,details={}){
  return Object.assign(Error(message),{diagnostic:{code,...details}})
}
export function shell(){
  if(process.env.GP8_PWSH) return process.env.GP8_PWSH
  const installed=path.join(process.env.ProgramFiles||'C:\\Program Files','PowerShell','7','pwsh.exe')
  if(fs.existsSync(installed)) return installed
  const pwsh=(process.env.PATH||'').split(path.delimiter).find(dir=>path.isAbsolute(dir)&&fs.existsSync(path.join(dir,'pwsh.exe')))
  return pwsh?path.join(pwsh,'pwsh.exe'):'powershell.exe'
}

export function paths(base,id){
  if(!uuidPattern.test(id)) throw Error('Invalid job ID')
  const parent=path.join(base,'jobs'), dir=path.join(parent,id)
  return {parent,dir,copy:path.join(dir,id+'.gp'),file:path.join(dir,id+'.gp8.wav'),
    events:path.join(dir,'events.jsonl'),receipt:path.join(dir,'session.json'),scratch:path.join(dir,'gp-temp'),
    cancel:path.join(parent,id+'.cancel')}
}
function readJson(file){
  ordinary(file,16384)
  return JSON.parse(fs.readFileSync(file,'utf8'))
}
function progress(log,history){
  if(!fs.existsSync(log)) return {}
  ordinary(log,512*1024)
  const lines=fs.readFileSync(log,'utf8').split(/\r?\n/)
  let state={}
  for(const line of lines.slice(0,-1)){
    if(!line.trim()) continue
    state=JSON.parse(line.replace(/^\uFEFF/,''))
    if(history){
      const {stage,elapsedMs,attempts,bytes,format,code}=state
      history.push({stage,elapsedMs,attempts,bytes,format,code})
    }
  }
  return state
}
export function inspectJob(base,id,trace=false){
  const p=paths(base,id)
  safeDir(p.dir)
  const entry=readJson(p.receipt)
  if(entry.id!==id||entry.schema!==1||!/^[0-9a-f]{64}$/.test(entry.scoreSha256)) throw Error('Invalid job manifest')
  const history=trace?[]:undefined
  const state=progress(p.events,history)
  return {jobId:id,createdAt:entry.createdAt,scoreSha256:entry.scoreSha256,kind:entry.kind,
    ...state,workspace:p.dir,history:history?.slice(-64)}
}

export function listJobs(base){
  const root=path.join(base,'jobs')
  if(!fs.existsSync(root)) return []
  safeDir(root)
  return fs.readdirSync(root).filter(name=>uuidPattern.test(name)).slice(0,32).map(id=>{
    try{return inspectJob(base,id)}catch{return {jobId:id,stage:'UNKNOWN',retained:true}}
  })
}

function releaseScratch(root,wav){
  safeDir(root)
  const folders=fs.readdirSync(root)
  if(folders.length){
    if(!wav||folders.length!==1||!/^guitarpro8-[a-zA-Z0-9]{6}$/.test(folders[0])) return false
    const dir=safeDir(path.join(root,folders[0]))
    const entries=fs.readdirSync(dir)
    if(entries.length!==1||entries[0]!=='tmp.raw') return false
    const raw=path.join(dir,'tmp.raw')
    const stamp=()=>{
      const s=ordinary(raw,256*1024**2)
      return [s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs].join('/')
    }
    const before=stamp(),fd=fs.openSync(raw,'r')
    try{if(!matchesGpRaw(wav,fd)) return false}finally{fs.closeSync(fd)}
    safeDir(dir)
    if(stamp()!==before||fs.readdirSync(dir).length!==1) return false
    fs.unlinkSync(raw)
    fs.rmdirSync(dir)
  }
  fs.rmdirSync(root)
  return true
}

// No recursive deletion, no globs. Only release the session when its controller
// proved it never opened the score or confirmed the owning process exited.
export function release(p,bytes,state){
  if(!['closed','notStarted'].includes(state.disposition)) return false
  try{
    safeDir(p.dir)
    const meta=readJson(p.receipt)
    if(meta.id!==path.basename(p.dir)||meta.scoreSha256!==hash(bytes)) return false
    const expected=[p.receipt,p.events,p.copy,p.file]
    if(meta.scratch===true&&p.scratch===path.join(p.dir,'gp-temp')) expected.push(p.scratch)
    const entries=fs.readdirSync(p.dir).map(file=>path.join(p.dir,file))
    if(entries.some(f=>!expected.includes(f))) return false
    for(const f of entries) if(f!==p.scratch) ordinary(f)
    ordinary(p.copy,16*1024**2)
    if(!fs.readFileSync(p.copy).equals(bytes)) return false
    let wav
    if(entries.includes(p.file)){
      if(!state.wavVerified||!state.audioSha256||state.disposition!=='closed') return false
      ordinary(p.file,128*1024**2)
      wav=fs.readFileSync(p.file)
      if(hash(wav)!==state.audioSha256) return false
    }
    if(entries.includes(p.scratch)&&!releaseScratch(p.scratch,wav)) return false
    for(const file of [p.file,p.copy,p.events,p.receipt]) if(entries.includes(file)) fs.unlinkSync(file)
    fs.rmdirSync(p.dir)
    return true
  }catch{return false}
}

export function signalCancel(base,id){
  const p=paths(base,id)
  safeDir(p.parent,true)
  fs.writeFileSync(p.cancel,id,{flag:'wx',mode:0o600})
}
export function clearSignal(base,id){
  try{
    const p=paths(base,id)
    safeDir(p.parent)
    ordinary(p.cancel,36)
    if(fs.readFileSync(p.cancel,'utf8')===id) fs.unlinkSync(p.cancel)
  }catch{ /* never delete an unrecognised marker */ }
}

function stageError(result,state){
  const code=state.code||(result.error?.code==='ETIMEDOUT'?'GP8_EXPORT_TIMEOUT':'GP8_CONTROLLER_FAILED')
  const description=state.reason||result.error?.message||result.stderr?.slice(-500)||'Desktop export failed'
  return fault(code,description,{stage:state.failedAt||state.stage||'START_CONTROLLER',attempts:state.attempts||0,
    actualFormat:state.format,expectedFormat:'WAV',retryable:!!state.retryable})
}

export function desktopSession({exe,base,bytes,options={},kind='full',recover,consume,originHash,controller=path.join(import.meta.dirname,'gp8.ps1')}){
  if(modePolicy()==='offline'||options.desktopMode==='offline')
    throw fault('DESKTOP_OFFLINE','Desktop operation disabled. Use cached audio or an explicit preview.')
  if(!exe||process.platform!=='win32') throw fault('GP8_UNAVAILABLE','Windows Guitar Pro 8 is required')
  const stopAt=Number(process.env.GP8_DEADLINE_MS)||Date.now()+190000
  const budget=Math.min(155000,stopAt-Date.now()-30000)
  if(budget<5000) throw fault('DEADLINE_EXCEEDED','Insufficient time left to safely launch the desktop controller')
  if(recover) originHash=recover.proof?.originHash
  const id=recover?.jobId||process.env.GP8_JOB_ID||randomUUID()
  const p=paths(base,id)
  const resume=recover?.action
  if(resume){
    const j=inspectJob(base,id)
    if(!recover.proof||j.scoreSha256!==recover.proof.sha||j.kind!==recover.proof.kind||
       j.pid!==recover.proof.pid||j.born!==recover.proof.born||j.hwnd!==recover.proof.hwnd)
      throw fault('GP8_UNKNOWN_SESSION','Session identity changed. Inspect the retained window manually.')
    ordinary(p.copy,16*1024**2)
    bytes=fs.readFileSync(p.copy)
    if(hash(bytes)!==j.scoreSha256) throw fault('GP8_SCORE_CHANGED','Retained copy changed. Leaving it untouched.')
    if(!['cancel_export','close_clean_copy'].includes(resume)&&j.kind!=='full')
      throw Error('Cancel the retained batch and repeat gp_audition')
    if(fs.existsSync(p.file)) throw Error('A partial WAV exists. Leaving this session untouched.')
  }else{
    safeDir(p.parent,true)
    if(fs.existsSync(p.cancel)) throw fault('CANCELLED','Cancelled before launch')
    fs.mkdirSync(p.dir,{mode:0o700})
    const record={schema:1,id,kind,scoreSha256:hash(bytes),createdAt:new Date().toISOString(),scratch:true}
    fs.writeFileSync(p.receipt,JSON.stringify(record),{flag:'wx'})
    fs.writeFileSync(p.copy,bytes,{flag:'wx'})
    fs.mkdirSync(p.scratch,{mode:0o700})
  }
  let state={},error,done=false
  try{
    const wait=options.idleWaitMs??Number(process.env.GP8_IDLE_WAIT_MS||20000)
    const args=['-NoProfile','-NonInteractive','-File',controller,exe,p.copy,p.file,
      '-Action',resume||'export','-Policy',options.desktopMode||modePolicy(),
      '-IdleWaitMs',String(Number.isSafeInteger(wait)&&wait>=0&&wait<=60000?wait:20000),
      '-TimeoutMs',String(budget),'-Events',p.events,'-CancelFile',p.cancel,'-SourceHash',hash(bytes)]
    if(resume) args.push('-ResumePid',String(recover.proof.pid),'-Born',recover.proof.born,'-ResumeHandle',recover.proof.hwnd)
    // Only this export and its children inherit the per-job temporary root.
    // A recovered GP8 already has the environment it started with.
    const env={...process.env,NO_COLOR:'1'}
    if(!resume) env.TEMP=env.TMP=p.scratch
    const result=spawnSync(shell(),args,{timeout:budget+15000,windowsHide:true,encoding:'utf8',env})
    state=progress(p.events)
    if(!resume&&result.error?.code==='ENOENT') state={disposition:'notStarted',code:'POWERSHELL_MISSING'}
    if(result.error||result.status!==0||!state.success){
      if(state.code==='CANCELLED'&&state.completedWav&&state.disposition==='closed'){
        try{
          ordinary(p.file,128*1024**2)
          const data=fs.readFileSync(p.file)
          analyzeWav(data,{durationMs:1})
          if(hash(data)===state.completedWav){
            state.audioSha256=state.completedWav
            state.wavVerified=true
          }
        }catch{ /* Retain unverified output. */ }
      }
      throw stageError(result,state)
    }
    ordinary(p.copy,16*1024**2)
    if(!fs.readFileSync(p.copy).equals(bytes)) throw fault('GP8_SCORE_CHANGED','Temporary score changed during GP8 export. Discarding the WAV.')
    if(state.cancelled){done=true;return {jobId:id,cancelled:true,closed:state.disposition==='closed'}}
    ordinary(p.file,128*1024**2)
    const data=fs.readFileSync(p.file)
    if(data.length<44||data.readUInt32LE(4)+8!==data.length) throw fault('WAV_INVALID','Incomplete desktop WAV')
    state.audioSha256=hash(data)
    const value=consume(data,bytes)
    value.controller={beforeFormat:state.beforeFormat,format:state.format,attempts:state.attempts,elapsedMs:state.elapsedMs,window:state.disposition,exportFolder:state.exportFolder}
    state.wavVerified=true
    done=true
    return value
  }catch(e){
    error=e
    e.diagnostic??={code:'GP8_VALIDATION_FAILED',stage:'VALIDATE_WAV'}
    throw e
  }finally{
    const released=release(p,bytes,state)
    if(error){
      const d=error.diagnostic
      Object.assign(d,{jobId:id,retained:!released,windowState:state.disposition||'unknown'})
      if(!released&&state.disposition==='retained'&&state.pid&&state.hwnd&&state.born&&
         state.code!=='GP8_SCORE_CHANGED'&&state.code!=='GP8_UNKNOWN_DIALOG'){
        error.proof={originHash,pid:state.pid,hwnd:state.hwnd,born:state.born,sha:hash(bytes),kind}
      }
    }else if(done&&!released){
      // Cache is valid even if the user kept the test window open.
      options.retainedJob=id
    }
  }
}
