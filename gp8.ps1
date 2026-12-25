param([string]$exe,[string]$score,[string]$file)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
# Keep independent MCP workers from starting overlapping UI sessions.
$lock=[Threading.Mutex]::new($false,'Local\GuitarProMcpDesktopExport')
try { $owned=$lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
if(!$owned){throw 'GP8 desktop export already in progress'}
if(Get-Process GuitarPro -ErrorAction SilentlyContinue){throw 'Close Guitar Pro before desktop export'}
if(Test-Path -LiteralPath $file){throw 'Output already exists'}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class GPWin {
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr w,IntPtr z,int x,int y,int cx,int cy,uint flags);
[DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h,int m,int a,string s);
[DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h,int m,int a,System.Text.StringBuilder s);
[DllImport("user32.dll")] public static extern IntPtr GetLastActivePopup(IntPtr w);
[DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(long pt);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr w,out int pid);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr w,int m,int a,int b);
[DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr w,ref long pt);
}
'@
function Click-GP($e,$target=0){
 if(!$e -or $e.Current.ProcessId -ne $proc.Id -or !$e.Current.IsEnabled){throw 'Unavailable control'}
 $r=$e.Current.BoundingRectangle
 $pt=([long]($r.Y+$r.Height/2) -shl 32) + [long]($r.X+$r.Width/2)
 $h=if($target){$target}else{[GPWin]::WindowFromPoint($pt)}
 $owner=0
 $null=[GPWin]::GetWindowThreadProcessId($h,[ref]$owner)
 if($owner -ne $proc.Id){throw "GP window covered: $owner at $r"}
 $null=[GPWin]::ScreenToClient($h,[ref]$pt)
 $xy=($pt -band 65535) + (($pt -shr 32) -shl 16)
 $null=[GPWin]::PostMessage($h,513,1,$xy)
 $null=[GPWin]::PostMessage($h,514,0,$xy)
 Start-Sleep -Milliseconds 110
}

$proc=Start-Process -FilePath $exe -ArgumentList '--open',('"'+$score+'"') -WindowStyle Normal -PassThru
$title=[IO.Path]::GetFileNameWithoutExtension($score)+' - Guitar Pro 8'
try{
 for($i=0;$i -lt 75;$i++){
   Start-Sleep -Milliseconds 200
   $proc.Refresh()
   if($proc.MainWindowTitle -eq $title){break}
 }
 if($proc.MainWindowTitle -ne $title){throw 'Score window not confirmed'}
 Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
 $u=[Windows.Automation.AutomationElement]
 $all=[Windows.Automation.Condition]::TrueCondition
 $null=[GPWin]::SetWindowPos($proc.MainWindowHandle,[IntPtr]::Zero,120,80,1080,760,64)
 Start-Sleep -Milliseconds 250
 $w=$u::FromHandle($proc.MainWindowHandle)
 Start-Sleep -Milliseconds 420
 function Get-Action($pat){
   for($j=0;$j -lt 8;$j++){
     $hit=$w.FindAll('Descendants',$all) | Select-Object -First 40 | Where-Object {$_.Current.Name -match $pat} | Select-Object -First 1
     if($hit){return $hit}
     if($j -eq 4 -and $pat.StartsWith('导出')){Expand-Menu $items[1]}
     Start-Sleep -Milliseconds 180
   }
   throw "Missing $pat"
 }
function Expand-Menu($item){$item.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Expand();Start-Sleep -Milliseconds 140}
$items=$w.FindAll('Descendants',$all)
if($items[1].Current.Name -notmatch '^(文档|File)$'){throw 'Menu unavailable'}
 Expand-Menu $items[1]
 Expand-Menu (Get-Action '导出|匯出|Export')
 Click-GP (Get-Action '^音频|^Audio')
 for($j=0;$j -lt 40;$j++){
   Start-Sleep -Milliseconds 120
   $hw=[GPWin]::GetLastActivePopup($proc.MainWindowHandle)
   if($hw -eq $proc.MainWindowHandle){continue}
   $dlg=$u::FromHandle($hw)
   if($dlg.Current.ClassName -eq 'gp::gui::AudioExportDialog'){break}
 }
 if($dlg.Current.ProcessId -ne $proc.Id -or $dlg.Current.ClassName -ne 'gp::gui::AudioExportDialog'){throw 'Expected audio export dialog'}
 $els=$dlg.FindAll('Descendants',$all)
$combo=$els|Where-Object {$_.Current.AutomationId -like '*.fileTypesComboBox'}
$wav=$els|Where-Object {$_.Current.Name -eq 'WAV'}

 function Read-Value($element){$element.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value}
 if((Read-Value $combo) -ne 'WAV'){ Click-GP $combo $hw; Click-GP $wav }
 if((Read-Value $combo) -ne 'WAV'){throw 'Could not select WAV'}
 foreach($switch in $els){
   if($switch.Current.ClassName -eq 'am::gui::SwitchBox' -and !$switch.Current.IsOffscreen){
     $labels=$switch.FindAll('Descendants',$all) | Where-Object {$_.Current.Name -eq 'On'}
     if($labels){throw 'Disable extra export options in GP8 first'}
   }
 }
 Click-GP ($els|Where-Object {$_.Current.Name -match '^(导出|Export)$'}) $hw
 for($j=0;$j -lt 24;$j++){
   Start-Sleep -Milliseconds 250
   $new=[GPWin]::GetLastActivePopup($proc.MainWindowHandle)
   if($new -ne $hw -and $new -ne $proc.MainWindowHandle){break}
 }
 $save=$u::FromHandle($new)
 Start-Sleep -Milliseconds 250
 if($save.Current.ProcessId -ne $proc.Id -or $save.Current.ClassName -ne '#32770' -or $save.Current.Name -notmatch 'WAV'){throw "Expected WAV save dialog, got $($save.Current.Name)"}
 $controls=$save.FindAll('Descendants',$all)
 $edit=$controls|Where-Object {$_.Current.AutomationId -eq '1001' -and $_.Current.ClassName -eq 'Edit'}
 $eh=[IntPtr]$edit.Current.NativeWindowHandle
 if(!$eh -or $edit.Current.ProcessId -ne $proc.Id){throw 'Missing filename field'}
 $null=[GPWin]::SendMessage($eh,12,0,$file)
 $buf=[Text.StringBuilder]::new(1024)
 $null=[GPWin]::SendMessage($eh,13,1024,$buf)
 if($buf.ToString() -ne $file){throw 'Output path not confirmed'}
 $button=$controls|Where-Object {$_.Current.AutomationId -eq '1' -and $_.Current.ClassName -eq 'Button'}
 if(!$button.Current.NativeWindowHandle -or $button.Current.ProcessId -ne $proc.Id){throw 'Missing Save button'}
 $null=[GPWin]::PostMessage([IntPtr]$button.Current.NativeWindowHandle,245,0,0)
 for($i=0;$i -lt 300;$i++){
   Start-Sleep -Milliseconds 200
   if(Test-Path -LiteralPath $file){
     try{$f=[IO.File]::Open($file,'Open','Read','None')}catch{continue}
     $size=$f.Length
     $f.Dispose()
     if($size -gt 44 -and $size -eq $last){Write-Output "Saved $size";exit 0}
     $last=$size
   }
 }
 throw 'WAV export timeout'
}finally{
 $proc.Refresh()
 if(!$proc.HasExited -and $proc.MainWindowTitle -eq $title -and [GPWin]::GetLastActivePopup($proc.MainWindowHandle) -eq $proc.MainWindowHandle){$null=$proc.CloseMainWindow(); $null=$proc.WaitForExit(3000)}
}
