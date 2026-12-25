param([string]$exe,[string]$score,[string]$file)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class GPWin {
[StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size, Tick; }
[DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
[DllImport("kernel32.dll")] static extern uint GetTickCount();
public static uint IdleMilliseconds() {
    var info = new LastInput { Size = (uint)Marshal.SizeOf(typeof(LastInput)) };
    if (!GetLastInputInfo(ref info)) throw new InvalidOperationException("Cannot verify desktop inactivity");
    return unchecked(GetTickCount() - info.Tick);
}
[DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w,System.Text.StringBuilder text,int size);
[DllImport("user32.dll")] public static extern bool IsChild(IntPtr parent,IntPtr child);
public static bool MatchesScore(IntPtr w,int expectedPid,string title) {
    int pid;
    var text = new System.Text.StringBuilder(title.Length + 2);
    return GetWindowThreadProcessId(w,out pid) != 0 && pid == expectedPid &&
        GetWindowText(w,text,text.Capacity) == title.Length && text.ToString() == title;
}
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
# Do not launch over active typing. This checks only the time of the last input.
function Wait-GPIdle {
 for($i=0;$i -lt 25;$i++){
   if([GPWin]::IdleMilliseconds() -ge 1200){return}
   Start-Sleep -Milliseconds 200
 }
 throw 'Desktop is busy. Pause keyboard and mouse input before retrying GP8 export.'
}
# Keep the original HWND even while a modal dialog is active.
function Assert-GPScore($popup=0){
 if($proc.HasExited -or ![GPWin]::MatchesScore($main,$proc.Id,$title)){
   throw 'GP8 score changed or closed during export. Check the temporary score and retry.'
 }
 if($popup -and [GPWin]::GetLastActivePopup($main) -ne $popup){
   throw 'GP8 dialog changed during export'
 }
}
function Click-GP($e,$target=0){
 Assert-GPScore $target
 if(!$e -or $e.Current.ProcessId -ne $proc.Id -or !$e.Current.IsEnabled){throw 'Unavailable control'}
 $r=$e.Current.BoundingRectangle
 $pt=([long]($r.Y+$r.Height/2) -shl 32) + [long]($r.X+$r.Width/2)
 $h=if($target){$target}else{[GPWin]::WindowFromPoint($pt)}
 $owner=0
 $null=[GPWin]::GetWindowThreadProcessId($h,[ref]$owner)
 if($owner -ne $proc.Id){throw "GP window covered: $owner at $r"}
 if(![GPWin]::ScreenToClient($h,[ref]$pt)){throw 'GP control moved'}
 $xy=($pt -band 65535) + (($pt -shr 32) -shl 16)
 if(![GPWin]::PostMessage($h,513,1,$xy) -or ![GPWin]::PostMessage($h,514,0,$xy)){throw 'GP click failed'}
 Start-Sleep -Milliseconds 110
}

function Wait-GPWav {
 $last=0
 for($i=0;$i -lt 300;$i++){
   Start-Sleep -Milliseconds 200
   Assert-GPScore
   if(Test-Path -LiteralPath $file){
     try{$f=[IO.File]::Open($file,'Open','Read','None')}catch{continue}
     $size=$f.Length
     $f.Dispose()
     if($size -gt 44 -and $size -eq $last -and [GPWin]::GetLastActivePopup($main) -eq $main){
       Assert-GPScore $main
       Write-Output "Saved $size"
       return
     }
     $last=$size
   }
 }
 throw 'WAV export timeout'
}

function Export-GPAudio {
 Wait-GPIdle
 if(Get-Process GuitarPro -ErrorAction SilentlyContinue){throw 'Close Guitar Pro before desktop export'}
 if(Test-Path -LiteralPath $file){throw 'Output already exists'}
 $main=[IntPtr]::Zero
 $title=[IO.Path]::GetFileNameWithoutExtension($score)+' - Guitar Pro 8'
 $proc=Start-Process -FilePath $exe -ArgumentList '--open',('"'+$score+'"') -WindowStyle Normal -PassThru
 try{
   for($i=0;$i -lt 75;$i++){
     Start-Sleep -Milliseconds 200
     $proc.Refresh()
     if($proc.HasExited){throw 'GP8 exited before opening the temporary score'}
     if($proc.MainWindowTitle -ceq $title){$main=$proc.MainWindowHandle;break}
   }
   if($main -eq [IntPtr]::Zero){throw 'Score window not confirmed'}
   Assert-GPScore $main
   Invoke-GPDialog
 }finally{
   # Leave edited scores, other windows and open dialogs untouched.
   if($main -ne [IntPtr]::Zero -and !$proc.HasExited -and [GPWin]::MatchesScore($main,$proc.Id,$title) -and [GPWin]::GetLastActivePopup($main) -eq $main){
     $null=[GPWin]::PostMessage($main,0x10,0,0)
     $null=$proc.WaitForExit(3000)
   }
 }
}
function Invoke-GPDialog {
 Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
 $u=[Windows.Automation.AutomationElement]
 $all=[Windows.Automation.Condition]::TrueCondition
 # Show without forcing activation or changing the stacking order.
 $null=[GPWin]::SetWindowPos($main,[IntPtr]::Zero,120,80,1080,760,0x54)
 Start-Sleep -Milliseconds 250
 $w=$u::FromHandle($main)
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
 function Expand-Menu($item){Assert-GPScore; $item.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Expand();Start-Sleep -Milliseconds 140}
 $items=$w.FindAll('Descendants',$all)
 if($items[1].Current.Name -notmatch '^(文档|File)$'){throw 'Menu unavailable'}
 Expand-Menu $items[1]
 Expand-Menu (Get-Action '导出|匯出|Export')
 Click-GP (Get-Action '^音频|^Audio')
 for($j=0;$j -lt 40;$j++){
   Start-Sleep -Milliseconds 120
   Assert-GPScore
   $hw=[GPWin]::GetLastActivePopup($main)
   if($hw -eq $main){continue}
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
   Assert-GPScore
   $new=[GPWin]::GetLastActivePopup($main)
   if($new -ne $hw -and $new -ne $main){break}
 }
 $save=$u::FromHandle($new)
 Start-Sleep -Milliseconds 250
 if($save.Current.ProcessId -ne $proc.Id -or $save.Current.ClassName -ne '#32770' -or $save.Current.Name -notmatch 'WAV'){throw "Expected WAV save dialog, got $($save.Current.Name)"}
 $controls=$save.FindAll('Descendants',$all)
 $edit=$controls|Where-Object {$_.Current.AutomationId -eq '1001' -and $_.Current.ClassName -eq 'Edit'}
 if(!$edit.Current.NativeWindowHandle -or $edit.Current.ProcessId -ne $proc.Id){throw 'Missing filename field'}
 $eh=[IntPtr]$edit.Current.NativeWindowHandle
 $button=$controls|Where-Object {$_.Current.AutomationId -eq '1' -and $_.Current.ClassName -eq 'Button'}
 if(!$button.Current.NativeWindowHandle -or $button.Current.ProcessId -ne $proc.Id){throw 'Missing Save button'}
 $bh=[IntPtr]$button.Current.NativeWindowHandle
 if(![GPWin]::IsChild($new,$eh) -or ![GPWin]::IsChild($new,$bh)){throw 'Unexpected save controls'}
 Assert-GPScore $new
 $null=[GPWin]::SendMessage($eh,12,0,$file)
 $buf=[Text.StringBuilder]::new(1024)
 $null=[GPWin]::SendMessage($eh,13,1024,$buf)
 if($buf.ToString() -cne $file -or (Test-Path -LiteralPath $file)){throw 'Output path not confirmed'}
 Assert-GPScore $new
 if(![GPWin]::PostMessage($bh,245,0,0)){throw 'Save failed'}
 Wait-GPWav
}

# Keep independent MCP workers from starting overlapping UI sessions.
$lock=[Threading.Mutex]::new($false,'Local\GuitarProMcpDesktopExport')
try{
 try { $owned=$lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
 if(!$owned){throw 'GP8 desktop export already in progress'}
 Export-GPAudio
}finally{
 if($owned){$lock.ReleaseMutex()}
 $lock.Dispose()
}
