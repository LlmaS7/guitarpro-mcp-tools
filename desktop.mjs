import {execFile,execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join,isAbsolute} from 'node:path'
import {promisify} from 'node:util'
import {shell,modePolicy} from './jobs.mjs'
// Prefer an explicit full path. Windows registers the .gp open command on install.
export function findExecutable(){
  if(process.platform!=='win32') return undefined
  const override=process.env.GP8_EXE
  if(override) return isAbsolute(override)&&existsSync(override)?override:undefined
  const roots=[process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean)
  for(const root of roots){
    const candidate=join(root,'Guitar Pro 8','GuitarPro.exe')
    if(existsSync(candidate)) return candidate
  }
  try{
    const reg=join(process.env.SystemRoot||'C:\\Windows','System32','reg.exe')
    const out=execFileSync(reg,['query','HKCR\\Guitar Pro 8.AssocFile.gp\\shell\\open\\command','/ve'],
      {encoding:'utf8',windowsHide:true,timeout:1500,stdio:['ignore','pipe','pipe']})
    const candidate=out.match(/"([A-Z]:\\[^"\r\n]*\\GuitarPro\.exe)"/i)?.[1]
    if(candidate&&existsSync(candidate)) return candidate
  }catch{ /* Desktop integration is optional. */ }
}

// Advisory only. The actual exporter checks again while holding its desktop mutex.
export function desktopProbe(exe,jobs=[]){
  if(!exe) return {installed:false,running:null}
  try{
    const shell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
    const count=execFileSync(shell,['-NoProfile','-NonInteractive','-Command',
      "$windows=@([Diagnostics.Process]::GetProcessesByName('GuitarPro')|ForEach-Object {"+
      "$name=if($_.MainWindowTitle -cmatch '^([a-f0-9-]{36}) - Guitar Pro 8$'){$Matches[1]}else{$null};"+
      "@{pid=$_.Id;born=$_.StartTime.ToUniversalTime().Ticks.ToString();hwnd=$_.MainWindowHandle.ToInt64().ToString();id=$name}});"+
      "ConvertTo-Json -InputObject $windows -Compress"],
      {encoding:'utf8',windowsHide:true,timeout:3000}).trim()
    const windows=JSON.parse(count)
    if(!Array.isArray(windows)) throw Error('Process state unavailable')
    for(const j of jobs) j.live=windows.some(w=>w.id===j.jobId&&w.pid===j.pid&&w.born===j.born&&w.hwnd===j.hwnd)
    return {installed:true,running:windows.length>0,count:windows.length}
  }catch{ /* A restricted environment can prevent the read-only process check. */ }
  return {installed:true,running:null}
}

export async function openDesktop(file){
  const exe=findExecutable()
  if(!exe) return {status:'unavailable',hint:'Set GP8_EXE on Windows'}
  if(modePolicy()==='offline') return {status:'disabled'}
  try{
    const {stdout}=await promisify(execFile)(shell(),['-NoProfile','-NonInteractive','-File',
      join(import.meta.dirname,'gp8.ps1'),exe,file,'-Action','open','-Policy',modePolicy(),'-IdleWaitMs','10000'],
      {windowsHide:true,timeout:25000,encoding:'utf8'})
    const hit=stdout.trim().match(/^confirmed (\d+)$/)
    return hit?{status:'window_confirmed',pid:Number(hit[1])}:{status:'sent_unconfirmed'}
  }catch(e){return {status:'launch_failed',reason:(e.stderr||e.message).slice(0,512)}}
}
