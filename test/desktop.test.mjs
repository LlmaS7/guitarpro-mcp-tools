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

// Exercise the actual bounded selector loop, even on headless CI. The fake
// UIA provider can expose a list late or claim success while staying on MP3.
test('format controller reads back WAV and retries stale choices',t=>{
  const setup=checks.slice(0,checks.indexOf('class GPWin {'))
  const code=setup+String.raw`
function Start-Sleep {}
function Write-GPState([string]$stage) { $script:job.stage=$stage }
function Check-GPInput {}
function Read-GPFormat { return $script:format }
function Expand-GPFormat { $script:expands++ }
function Get-GPWavOption {
  $script:lookups++
  if($script:lookups -gt 8){ return 'entry' }
}
function Wait-GPFormat { return ($script:format -ceq 'WAV') }
function Set-GPWavOption($element,[int]$attempt) {
  $script:clicks++
  if($case -eq 'second' -and $attempt -eq 2){ $script:format='WAV' }
}
foreach($case in 'ready','second','never'){
  $script:job=[ordered]@{attempts=0}
  $script:clicks=$script:expands=$script:lookups=0
  $script:format=if($case -eq 'ready'){'WAV'}else{'MP3'}
  try{Select-GPWav}catch{if($case -ne 'never'){throw}}
  "$case $script:format $script:clicks $($script:job.attempts) $($script:job.code)"
}
`
  const run=spawnSync(process.env.GP8_PWSH||(process.platform==='win32'?'powershell.exe':'pwsh'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],
    {encoding:'utf8',cwd:path.join(import.meta.dirname,'..'),windowsHide:true,timeout:25000})
  if(run.error?.code==='ENOENT'&&process.platform!=='win32') return t.skip('PowerShell not installed')
  assert.ifError(run.error)
  assert.equal(run.status,0,run.stderr)
  const rows=run.stdout.trim().split(/\r?\n/).map(x=>x.trim())
  assert.deepEqual(rows,['ready WAV 0 0','second WAV 2 2','never MP3 3 3 GP8_FORMAT_SELECTION_FAILED'])
})

test('only the new, verified single-tab job folder can receive WM_CLOSE',t=>{
  // Windows PowerShell expands 8.3 paths in DirectoryInfo.FullName. Build
  // the fixture from the same long path so the exact ownership checks apply.
  const home=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'gp-folder-'))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const id='12345678-1234-4abc-9abc-123456789012',dir=path.join(home,'jobs',id)
  fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(dir,'session.json'),JSON.stringify({schema:1,id,scoreSha256:'a'.repeat(64)}))
  const setup=checks.slice(0,checks.indexOf('class GPWin {'))
  const code=setup+String.raw`
class GPWin {
  static [long[]]$frames=@(7)
  static [bool]$single=$true
  static [int]$closed=0
  static [long[]] FolderFrames(){ return [GPWin]::frames }
  static [int] InputMarker(){ return 10 }
  static [bool] SingleFolder([long]$w,[int]$owner){return $w -eq 9 -and $owner -eq 42 -and [GPWin]::single}
  static [bool] IsWindow([long]$w){return $false}
  static [bool] PostMessage([long]$w,[int]$m,[int]$a,[int]$b){
    if($w -ne 9 -or $m -ne 16){throw 'unexpected message'}
    [GPWin]::closed++
    return $true
  }
}
function Read-GPFolder($handle,$dir,$budget){
  if(!$handle){return @{frames=@(8)}}
  if($handle -ne 9 -or $dir -cne $env:TEST_DIR){throw 'wrong window or job path'}
  return $script:answer
}
function Start-Sleep {}
$script:job=@{}
$script:inputMark=10
$policy='nonIntrusive'
$SourceHash='a'*64
$id=Split-Path $env:TEST_DIR -Leaf
$file=Join-Path $env:TEST_DIR "$id.gp8.wav"
$score=Join-Path $env:TEST_DIR "$id.gp"
$Events=Join-Path $env:TEST_DIR 'events.jsonl'
$env:GP8_CLOSE_EXPORT_FOLDER='0'
Start-GPFolderWatch
if($script:folderWatch -or $script:job.exportFolder -ne 'disabled'){throw 'disabled'}
$env:GP8_CLOSE_EXPORT_FOLDER='1'
$SourceHash='b'*64
Start-GPFolderWatch
if($script:folderWatch){throw 'manifest mismatch'}
$SourceHash='a'*64
$Events=Join-Path $env:TEST_DIR 'other.jsonl'
Start-GPFolderWatch
if($script:folderWatch){throw 'unexpected event path'}
$Events=Join-Path $env:TEST_DIR 'events.jsonl'
Start-GPFolderWatch
if(!$script:folderWatch -or 7 -notin $script:folderWatch.frames -or 8 -notin $script:folderWatch.frames){throw 'missing snapshot'}
[GPWin]::frames=@(7,8,9,10)
if((Close-GPExportFolder) -ne 'ambiguous'){throw 'multiple new windows'}
[GPWin]::frames=@(7,8,9)
foreach($script:answer in 'multipleTabs','unverifiedTabs','otherFolder','changed','timeout','unverified'){
  if((Close-GPExportFolder) -ne $script:answer){throw $script:answer}
}
$script:answer=42
$script:folderWatch.mark=11
if((Close-GPExportFolder) -ne 'userActivity'){throw 'user input'}
$script:folderWatch.mark=10
[GPWin]::single=$false
if((Close-GPExportFolder) -ne 'changed'){throw 'late tab'}
[GPWin]::single=$true
if([GPWin]::closed -ne 0 -or (Close-GPExportFolder) -ne 'closed' -or [GPWin]::closed -ne 1){throw 'wrong close count'}
'verified'
`
  const run=spawnSync(process.env.GP8_PWSH||(process.platform==='win32'?'powershell.exe':'pwsh'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],
    {encoding:'utf8',cwd:path.join(import.meta.dirname,'..'),windowsHide:true,env:{...process.env,TEST_DIR:dir},timeout:25000})
  if(run.error?.code==='ENOENT'&&process.platform!=='win32') return t.skip('PowerShell not installed')
  assert.ifError(run.error)
  assert.equal(run.status,0,run.stderr)
  assert.equal(run.stdout.trim(),'verified')
})
