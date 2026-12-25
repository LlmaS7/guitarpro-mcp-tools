import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Parse the real script and compile its interop declarations. Run only its
// functions, with a fake process, clock and windows. No desktop access or lock.
const checks=String.raw`
$ErrorActionPreference='Stop'
$tokens=$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path gp8.ps1),[ref]$tokens,[ref]$errors)
if($errors){throw $errors[0]}
foreach($s in $ast.EndBlock.Statements){
  if($s -is [Management.Automation.Language.FunctionDefinitionAst]){
    . ([scriptblock]::Create($s.Extent.Text))
  }elseif($s.Extent.Text.StartsWith('Add-Type -TypeDefinition')){
    . ([scriptblock]::Create($s.Extent.Text.Replace('class GPWin','class GPBindings')))
  }
}
class GPWin {
  static [int]$idle=1200
  static [bool]$clean=$true
  static [int]$popup=10
  static [int]$closed=0
  static [int] IdleMilliseconds(){ return [GPWin]::idle }
  static [bool] MatchesScore([intptr]$w,[int]$owner,[string]$name){
    return [GPWin]::clean -and $w -eq [intptr]10 -and $owner -eq 42 -and $name -ceq 'copy - Guitar Pro 8'
  }
  static [intptr] GetLastActivePopup([intptr]$w){ return [GPWin]::popup }
  static [bool] PostMessage([intptr]$w,[int]$msg,[int]$a,[int]$b){
    if($w -ne [intptr]10 -or $msg -ne 16){throw 'Wrong close target'}
    [GPWin]::closed++
    return $true
  }
}
function Start-Sleep { }
function Get-Process { if($running){return $true} }
function Start-Process {
  $script:started++
  $p=[pscustomobject]@{Id=42;HasExited=$false;MainWindowHandle=[intptr]10;MainWindowTitle='copy - Guitar Pro 8'}
  $p | Add-Member ScriptMethod Refresh {}
  $p | Add-Member ScriptMethod WaitForExit {}
  return $p
}
function Invoke-GPDialog {
  $file=$env:TEST_WAV
  if($case -eq 'edit'){[GPWin]::clean=$false}
  if($case -eq 'popup'){[GPWin]::popup=20; Assert-GPScore ([intptr]30)}
  if($case -eq 'exit'){$proc.HasExited=$true}
  Wait-GPWav
}
$score='copy.gp'
$file=$env:TEST_WAV+'.missing'
$started=0
foreach($case in 'typing','running','edit','popup','exit','ok'){
  [GPWin]::idle=if($case -eq 'typing'){10}else{1200}
  [GPWin]::clean=$true
  [GPWin]::popup=10
  $running=$case -eq 'running'
  try{$result=Export-GPAudio}catch{$result=$_.Exception.Message}
  "$case $started $([GPWin]::closed) $result"
}
`

test('GP8 desktop guards refuse busy, edited, redirected and closed sessions',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'gp-desktop-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const file=path.join(home,'sample.wav')
  fs.writeFileSync(file,Buffer.alloc(50))
  const shell=process.env.GP8_PWSH||(process.platform==='win32'?'powershell.exe':'pwsh')
  const run=spawnSync(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(checks,'utf16le').toString('base64')],
    {encoding:'utf8',cwd:path.join(import.meta.dirname,'..'),windowsHide:true,env:{...process.env,TEST_WAV:file},timeout:25000})
  if(run.error?.code==='ENOENT'&&process.platform!=='win32') return t.skip('PowerShell not installed')
  assert.ifError(run.error)
  assert.equal(run.status,0,run.stderr)
  const lines=run.stdout.trim().split(/\r?\n/)
  assert.match(lines[0],/^typing 0 0 Desktop is busy/)
  assert.match(lines[1],/^running 0 0 Close Guitar Pro/)
  assert.match(lines[2],/^edit 1 0 GP8 score changed/)
  assert.match(lines[3],/^popup 2 0 GP8 dialog changed/)
  assert.match(lines[4],/^exit 3 0 GP8 score changed/)
  assert.equal(lines[5],'ok 4 1 Saved 50')
})
