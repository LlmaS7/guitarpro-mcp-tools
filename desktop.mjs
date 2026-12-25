import {spawn,execFile,execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {basename,join,isAbsolute} from 'node:path'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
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
export function desktopProbe(exe){
  if(!exe) return {installed:false,running:null}
  try{
    const shell=join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
    const count=execFileSync(shell,['-NoProfile','-NonInteractive','-Command',
      "[Diagnostics.Process]::GetProcessesByName('GuitarPro').Length"],
      {encoding:'utf8',windowsHide:true,timeout:3000}).trim()
    if(/^\d+$/.test(count)) return {installed:true,running:Number(count)>0}
  }catch{ /* A restricted environment can prevent the read-only process check. */ }
  return {installed:true,running:null}
}

export async function openDesktop(path){
  const exe=findExecutable()
  if(!exe || process.platform!=='win32') return {status:'unavailable',hint:'Set GP8_EXE on Windows'}
  try{
    const child=spawn(exe,['--open',path],{stdio:'ignore',detached:true,shell:false})
    await new Promise((ok,bad)=>{child.once('spawn',ok);child.once('error',bad)})
    child.unref()
    const name=basename(path,'.gp')
    for(let i=0;i<6;i++){
      await delay(600)
      const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process GuitarPro -ErrorAction SilentlyContinue | Where-Object {$_.Responding} | ForEach-Object {$_.MainWindowTitle}'],{windowsHide:true,timeout:2500}).catch(()=>({stdout:''}))
      if(stdout.split(/\r?\n/).some(line=>line.startsWith(name+' - Guitar Pro 8'))) return {status:'window_confirmed',pid:child.pid}
    }
    return {status:'sent_unconfirmed',exitCode:child.exitCode}
  }catch(e){return {status:'launch_failed',reason:e.message}}
}
