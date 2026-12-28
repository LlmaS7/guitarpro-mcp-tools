// Each worker has an immutable project. Only controls within this stdio server
// receive the recovery capability. An on-disk job ID is never enough.
import {fork} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {storage,pickRoot} from './workspace.mjs'
import {fault,inspectJob,signalCancel,clearSignal} from './jobs.mjs'
import {audioSession,deliveryPlan} from './audio-delivery.mjs'

const audio=audioSession()

export async function project(server){
  let root
  if(!process.env.GP8_HOME&&!process.env.GP8_WORKSPACE&&server.getClientCapabilities()?.roots){
    try{root=pickRoot((await server.listRoots({},{timeout:2500})).roots)}catch{ /* explicit fallback */ }
  }
  const env={...process.env}
  delete env.GP8_CLIENT_ROOT
  if(root) env.GP8_CLIENT_ROOT=root
  return {env,base:storage(env).base}
}
const toError=(e,d)=>Object.assign(Error(e),{diagnostic:d})
const queued=new Map(),sessions=new Map(),active=new Set(),scheduled=new Set(),failures=new Map()
let pending=Promise.resolve(),waiting=0,busy=0
function snapshot(job){
  const {jobId,status,submittedAt,startedAt,completedAt,error}=job
  let progress
  if(status==='running'||status==='cancelling'){
    try{
      const {stage,bytes,elapsedMs,attempts,format}=inspectJob(job.base,jobId)
      progress={stage,bytes,elapsedMs,attempts,format}
    }catch{ /* preparing or already cleaned */ }
  }
  return {jobId,status,submittedAt,startedAt,completedAt,progress,error}
}
function execute(job){
  const {name,args,controller,desktop,env,base,jobId}=job
  const signal=controller.signal
  if(signal.aborted) throw fault('CANCELLED','Job cancelled before launch')
  if(busy>=4) throw fault('SERVER_BUSY','Busy. Retry after an active operation finishes')
  busy++
  active.add(job)
  job.startedAt=Date.now()
  const deadline=job.startedAt+(desktop?190000:45000)
  const signalId=name==='gp_recover'?args.jobId:jobId
  job.status='running'
  return new Promise((resolve,reject)=>{
    const session=sessions.get(args.jobId)
    const proof=session?.base===base?session.proof:undefined
    const worker=fork(new URL('worker.mjs',import.meta.url),[],{silent:true,windowsHide:true,
      env:{...env,GP8_JOB_ID:jobId,GP8_DEADLINE_MS:String(deadline)},execArgv:['--max-old-space-size=384']})
    worker.stdout.resume()
    worker.stderr.resume()
    let stopped=false,expired=false,hard,reply
    const abort=()=>{
      if(stopped) return
      stopped=true
      job.status='cancelling'
      if(desktop){
        try{signalCancel(base,signalId)}catch{ /* controller still has its own deadline */ }
        // A native controller owns its window until it confirms close or retention.
        // Let it finish even if the calling client already timed out.
        hard=setTimeout(()=>worker.kill(),Math.max(5000,deadline-Date.now()+5000))
      }else worker.kill()
    }
    const timer=setTimeout(()=>{expired=true;abort()},Math.max(1,deadline-Date.now()))
    signal.addEventListener('abort',abort,{once:true})
    worker.once('error',e=>{reply={error:e.message}})
    worker.once('message',r=>{reply=r})
    worker.once('close',code=>{
      clearTimeout(timer)
      clearTimeout(hard)
      signal.removeEventListener('abort',abort)
      if(desktop&&stopped) clearSignal(base,signalId)
      if(reply?.diagnostic?.jobId&&reply.error){
        if(failures.size>=32) failures.delete(failures.keys().next().value)
        failures.set(reply.diagnostic.jobId,{base,diagnostic:{...reply.diagnostic,
          message:reply.error.slice(0,500),recordedAt:new Date().toISOString()}})
      }
      if(reply?.proof&&reply?.diagnostic?.jobId){
        if(sessions.size>=32) sessions.delete(sessions.keys().next().value)
        sessions.set(reply.diagnostic.jobId,{base,proof:reply.proof})
      }
      if(stopped) return reject(fault(expired?'DEADLINE_EXCEEDED':'CANCELLED',expired?'Operation timed out':'Operation cancelled',
        {jobId:signalId,...reply?.diagnostic,code:expired?'DEADLINE_EXCEEDED':'CANCELLED'}))
      if(!reply) return reject(fault('WORKER_STOPPED','Worker stopped ('+code+')',{jobId}))
      if(reply.error) return reject(toError(reply.error,reply.diagnostic))
      if(name==='gp_recover'&&args.action!=='inspect'&&args.action!=='collect_diagnostics'&&!args.dryRun){
        sessions.delete(args.jobId)
        failures.delete(args.jobId)
      }
      if(name==='gp_status'){
        reply.data.queueLength=waiting
        reply.data.asyncJobs=[...queued.values()].filter(x=>x.base===base).map(snapshot)
        const status=reply.data
        const running=[...active].find(x=>x!==job&&x.desktop&&x.base===base)
        for(const row of status.jobs){
          const entry=sessions.get(row.jobId)
          row.authorizedSession=entry?.base===base&&entry.proof.sha===row.scoreSha256&&entry.proof.born===row.born&&
            entry.proof.hwnd===row.hwnd&&entry.proof.pid===row.pid
        }
        const row=status.jobs.find(j=>j.live&&j.authorizedSession)
        const d=status.desktop
        d.ready=d.installed&&d.running===false&&!running&&d.policy!=='offline'
        d.ownership=d.running===null?'unknown':d.running===false?'none':row?'retained_by_session':
          status.jobs.some(j=>j.live)?'workspace_job':'unverified_window'
        d.recoverable=!!row
        status.recentFailures=[...failures.values()].filter(item=>item.base===base).slice(-8)
          .map(({diagnostic})=>diagnostic)
        status.render={activeJob:running?.jobId,queueLength:waiting,
          progress:running?snapshot(running).progress:undefined}
        if(row) d.retained={jobId:row.jobId,stage:row.failedAt||row.stage,lastFormat:row.format,attempts:row.attempts}
      }
      resolve(reply.data)
    })
    worker.send({name,args,proof})
  }).finally(()=>{busy--;active.delete(job)})
}

function schedule(job){
  if(!job.desktop) return Promise.resolve().then(()=>execute(job))
  if(waiting>=16) return Promise.reject(fault('RENDER_QUEUE_FULL','Desktop queue is full'))
  waiting++
  // Workers recheck the cache after admission. Concurrent identical reuse
  // requests can therefore share one native export without sharing cancellation.
  scheduled.add(job)
  const task=pending.then(()=>{waiting--;scheduled.delete(job);return execute(job)})
  pending=task.catch(()=>{})
  return task
}
export async function invoke(server,name,args,signal){
  const {env,base}=await project(server)
  if(name==='gp_replay') return audio.replay(base,args)
  const plan=deliveryPlan(name,args)
  if(plan) args={...args,audio:plan.profile!=='analysis'}
  if(name==='gp_recover'&&['inspect','collect_diagnostics'].includes(args.action)){
    const previous=failures.get(args.jobId)
    if(previous?.base===base&&!previous.diagnostic.retained)
      return {job:previous.diagnostic,authorizedSession:false,released:true}
  }
  if(['gp_render_status','gp_render_result','gp_render_cancel'].includes(name)){
    const job=queued.get(args.jobId)
    if(!job||job.base!==base) throw fault('UNKNOWN_JOB','Unknown or expired job in this workspace')
    if(name==='gp_render_cancel'&&!job.completedAt){
      job.status=job.startedAt?'cancelling':'cancelled'
      if(!job.startedAt) job.completedAt=Date.now()
      job.controller.abort()
    }
    if(name==='gp_render_result'&&job.result) return {...snapshot(job),result:job.result}
    return snapshot(job)
  }
  const asyncJob=name==='gp_render_start'
  if(asyncJob) name='gp_render'
  const desktop=!args.dryRun&&(name==='gp_open'||args.open||
    (name==='gp_recover'&&!['inspect','collect_diagnostics'].includes(args.action))||
    (args.mode==='gp8'&&args.cache!=='only'&&args.desktopMode!=='offline'))
  const controller=new AbortController()
  const job={env,base,name,args,controller,desktop,jobId:randomUUID(),submittedAt:Date.now(),status:'queued'}
  if(asyncJob){
    for(const [id,j] of queued){
      if(j.completedAt&&(Date.now()-j.completedAt>3600000||queued.size>=32)) queued.delete(id)
    }
    if(queued.size>=32) throw fault('RENDER_QUEUE_FULL','Too many jobs')
    queued.set(job.jobId,job)
    schedule(job).then(value=>{
      job.result=value
      job.status='completed'
    },e=>{
      job.status=controller.signal.aborted?'cancelled':'failed'
      job.error={message:e.message,...e.diagnostic}
    }).finally(()=>{job.completedAt=Date.now();delete job.env})
    return snapshot(job)
  }
  const abort=()=>controller.abort()
  if(signal?.aborted) abort()
  signal?.addEventListener('abort',abort,{once:true})
  try{
    const result=await schedule(job)
    if(name==='gp_status') result.audioTransfer=audio.status(base)
    return audio.finish(base,result,plan)
  }
  finally{signal?.removeEventListener('abort',abort)}
}
export function shutdown(){
  for(const job of new Set([...scheduled,...active,...queued.values()])) if(!job.completedAt) job.controller.abort()
}
