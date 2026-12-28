param(
 [string]$exe,[string]$score,[string]$file,
 [ValidateSet('open','export','resume','retry_format','cancel_export','close_clean_copy')][string]$Action='export',
 [ValidateSet('unattended','nonIntrusive','interactive')][string]$Policy='unattended',
 [ValidateRange(0,60000)][int]$IdleWaitMs=20000,
 [ValidateRange(5000,155000)][int]$TimeoutMs=155000,
 [string]$Events,[string]$CancelFile,[string]$SourceHash,
 [int]$ResumePid,[string]$Born,[string]$ResumeHandle
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class GPWin {
[StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size, Tick; }
[DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
[DllImport("kernel32.dll")] static extern uint GetTickCount();
public static uint InputMarker() {
    var info = new LastInput { Size = (uint)Marshal.SizeOf(typeof(LastInput)) };
    if (!GetLastInputInfo(ref info)) throw new InvalidOperationException("Cannot verify desktop inactivity");
    return info.Tick;
}
public static uint IdleMilliseconds() {return unchecked(GetTickCount()-InputMarker());}
[DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
[DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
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
[DllImport("user32.dll")] public static extern bool IsWindow(IntPtr w);
[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
[DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,System.Text.StringBuilder text,int length);
delegate bool Visitor(IntPtr h,IntPtr unused);
[DllImport("user32.dll")] static extern bool EnumWindows(Visitor visit,IntPtr unused);
[DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h,Visitor visit,IntPtr unused);
static bool HasClass(IntPtr h,string name) {
    var text=new System.Text.StringBuilder(64);
    return GetClassName(h,text,text.Capacity)>0 && text.ToString()==name;
}
// Windows 11 can pre-create hidden, unregistered Explorer frames. Track visible
// frames (including minimized windows) and separately protect registered views.
public static long[] FolderFrames() {
    var frames=new System.Collections.Generic.List<long>();
    if (!EnumWindows((w,p)=>{if(IsWindowVisible(w) && HasClass(w,"CabinetWClass")) frames.Add(w.ToInt64()); return true;},IntPtr.Zero))
        throw new InvalidOperationException("Cannot enumerate folder frames");
    return frames.ToArray();
}
public static bool SingleFolder(IntPtr h,int owner) {
    int pid,tabs=0;
    EnumChildWindows(h,(w,p)=>{if(HasClass(w,"ShellTabWindowClass")) tabs++; return true;},IntPtr.Zero);
    return tabs==1 && HasClass(h,"CabinetWClass") && GetAncestor(h,2)==h &&
        GetWindowThreadProcessId(h,out pid)!=0 && pid==owner;
}
[DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr w,ref long pt);
[StructLayout(LayoutKind.Sequential)] struct Rect { public int Left,Top,Right,Bottom; }
[DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
public static bool Contains(IntPtr w,double x,double y){
    Rect rect;
    return GetWindowRect(w,out rect) && x>=rect.Left && y>=rect.Top && x<rect.Right && y<rect.Bottom;
}
}
'@

# Write a bounded, append-only sequence of stage snapshots. The final record
# distinguishes a safe close from an unverified window, including on failure.
function Write-GPState([string]$stage){
 if(!$script:job){ return }
 $script:job.stage=$stage
 $script:job.elapsedMs=$script:timer.ElapsedMilliseconds
 if($Events){
   $line=($script:job | ConvertTo-Json -Compress)+[Environment]::NewLine
   [IO.File]::AppendAllText($Events,$line,[Text.UTF8Encoding]::new($false))
 }
}
function Fail-GP([string]$code,[string]$reason,[bool]$retry=$false){
 if($script:job){
   $script:job.code=$code
   $script:job.retryable=$retry
 }
 throw $reason
}
function Test-GPStop {
 if(!$script:job){ return }
 if($CancelFile -and !$script:cleaning -and (Test-Path -LiteralPath $CancelFile)){
   Fail-GP 'CANCELLED' 'Operation cancelled'
 }
 if($script:timer.ElapsedMilliseconds -gt $TimeoutMs){
   Fail-GP 'GP8_EXPORT_TIMEOUT' 'Desktop operation exceeded its time budget'
 }
}
function Wait-GPIdle {
 if($Policy -eq 'unattended'){return}
 $watch=[Diagnostics.Stopwatch]::StartNew()
 do {
   Test-GPStop
   if([GPWin]::IdleMilliseconds() -ge 1200){return}
   if($watch.ElapsedMilliseconds -ge $IdleWaitMs){break}
   Start-Sleep -Milliseconds 150
 }while($true)
 Fail-GP 'DESKTOP_BUSY' 'Desktop is busy. No control was activated.' $true
}
function Assert-GPScore($popup=0){
 if($proc.HasExited -or ![GPWin]::MatchesScore($main,$proc.Id,$title)){
   Fail-GP 'GP8_SCORE_CHANGED' 'GP8 score changed or closed. Check the temporary score.'
 }
 if($popup -and [GPWin]::GetLastActivePopup($main) -ne $popup){
   Fail-GP 'GP8_DIALOG_CHANGED' 'GP8 dialog changed during export'
 }
}
function Check-GPInput($popup=0){
 Test-GPStop
 Assert-GPScore $popup
 if(!$script:job -or $Policy -eq 'unattended'){return}
 if([GPWin]::InputMarker() -ne $script:inputMark){
   $stage=$script:job.stage
   $active=[GPWin]::GetLastActivePopup($main)
   Write-GPState 'WAIT_IDLE'
   Wait-GPIdle
   Assert-GPScore $popup
   if($active -ne [GPWin]::GetLastActivePopup($main)){
     Fail-GP 'DESKTOP_INTERRUPTED' "Window changed during user activity in $stage" $true
   }
   Test-GPFile
   $script:inputMark=[GPWin]::InputMarker()
   $script:job.inputPauses=1+[int]$script:job.inputPauses
   Write-GPState $stage
 }
}
function Assert-GPControl($control){
 # Qt may mark a menu item Offscreen even while its popup is visible.
 # For menus validate the actual hit window separately in Click-GP.
 $menu=$control -and $control.Current.ControlType -eq [Windows.Automation.ControlType]::MenuItem
 if(!$control -or $control.Current.ProcessId -ne $proc.Id -or !$control.Current.IsEnabled -or (!$menu -and $control.Current.IsOffscreen)){
   Fail-GP 'GP8_CONTROL_UNAVAILABLE' "Control unavailable in $($script:job.stage) (enabled=$($control.Current.IsEnabled), hidden=$($control.Current.IsOffscreen))" $true
 }
}
function Click-GP($e,$target=0,[switch]$ListItem){
 Check-GPInput $target
 Assert-GPControl $e
 $r=$e.Current.BoundingRectangle
 if($r.IsEmpty -or $r.Width -lt 1 -or $r.Height -lt 1){
   Fail-GP 'GP8_CONTROL_UNAVAILABLE' 'Control has no usable bounds' $true
 }
 $pt=([long]($r.Y+$r.Height/2) -shl 32) + (([long]($r.X+$r.Width/2)) -band 4294967295L)
 $h=[GPWin]::WindowFromPoint($pt)
 $owner=0
 $null=[GPWin]::GetWindowThreadProcessId($h,[ref]$owner)
 $root=[GPWin]::GetAncestor($h,2)
 if($owner -ne $proc.Id -and (!$target -or $Policy -eq 'nonIntrusive')){
   Fail-GP 'GP8_WINDOW_COVERED' 'GP window covered. No click sent.' $true
 }
 if($target){
   # The named dialog may be behind a different app during recovery.
   # Never address that covering window. Send only to our verified HWND.
   if(($owner -eq $proc.Id -and $root -ne $target) -or
      ![GPWin]::Contains($target,$r.X+$r.Width/2,$r.Y+$r.Height/2) -or
      [GPWin]::GetAncestor($target,3) -ne $main){
     Fail-GP 'GP8_DIALOG_CHANGED' 'Click target is no longer the export dialog'
   }
   $h=$target
 }elseif([GPWin]::GetAncestor($h,3) -ne $main){
   # Qt can create ownerless top-level QMenus and combo popups. Prove
   # the target by its live UIA element at the centre of the control.
   $hit=$u::FromPoint([Windows.Point]::new($r.X+$r.Width/2,$r.Y+$r.Height/2))
   if(!$hit -or $hit.Current.ProcessId -ne $proc.Id -or $hit.Current.Name -cne $e.Current.Name -or
      $hit.Current.ControlType -ne $e.Current.ControlType -or !$r.Equals($hit.Current.BoundingRectangle)){
     Fail-GP 'GP8_UNKNOWN_DIALOG' "Unrelated popup at target point ($($hit.Current.ControlType.ProgrammaticName))"
   }
 }
 if($ListItem -and ($root -eq $main -or $root -eq $hw)){
   Fail-GP 'GP8_CONTROL_UNAVAILABLE' 'Format list is not open' $true
 }
 if(![GPWin]::ScreenToClient($h,[ref]$pt)){Fail-GP 'GP8_WINDOW_MOVED' 'GP control moved' $true}
 $xy=($pt -band 65535) + (($pt -shr 32) -shl 16)
 Check-GPInput $target
 Assert-GPControl $e
 if(!$r.Equals($e.Current.BoundingRectangle)){Fail-GP 'GP8_WINDOW_MOVED' 'GP control moved' $true}
 if(![GPWin]::PostMessage($h,513,1,$xy) -or ![GPWin]::PostMessage($h,514,0,$xy)){
   Fail-GP 'GP8_CLICK_FAILED' 'GP click failed'
 }
}
function Test-GPFile {
 if($SourceHash -and (Get-FileHash -LiteralPath $score -Algorithm SHA256).Hash -ine $SourceHash){
   Fail-GP 'GP8_SCORE_CHANGED' 'Temporary score contents changed'
 }
}

# This guard is only armed for a controller-owned jobs/<uuid>/<uuid>.gp8.wav.
# The target must be a new standalone frame. Never send keys or quit Explorer.
function Start-GPFolderWatch {
 $script:folderWatch=$null
 $script:job.exportFolder='disabled'
 if($env:GP8_CLOSE_EXPORT_FOLDER -eq '0'){return}
 $script:job.exportFolder='unverified'
 try{
   $dir=[IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($file))
   $id=$dir.Name
   if($dir.Parent.Name -ine 'jobs' -or $id -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' -or
      $file -cne [IO.Path]::Combine($dir.FullName,"$id.gp8.wav") -or $score -cne [IO.Path]::Combine($dir.FullName,"$id.gp") -or
      $Events -cne [IO.Path]::Combine($dir.FullName,'events.jsonl') -or !$SourceHash -or
      ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)){return}
   $record=Get-Content -LiteralPath ([IO.Path]::Combine($dir.FullName,'session.json')) -Raw | ConvertFrom-Json
   if($record.schema -ne 1 -or $record.id -cne $id -or $record.scoreSha256 -cne $SourceHash){return}
   $prior=Read-GPFolder 0 '' 900
   if($prior -isnot [hashtable]){return}
   $script:folderWatch=@{dir=$dir.FullName;frames=$prior.frames+[GPWin]::FolderFrames();mark=$script:inputMark}
 }catch{ return }
}

# COM/UIA can stall when Explorer is busy. The time-limited reader can only
# inspect the candidate, even if it finishes after the controller gives up.
function Read-GPFolder([long]$handle,[string]$dir,[int]$budget){
 $reader=[PowerShell]::Create()
 $null=$reader.AddScript({
   param($handle,$dir)
   $ErrorActionPreference='Stop'
   $shell=New-Object -ComObject Shell.Application
   if(!$handle){
     $frames=@($shell.Windows() | ForEach-Object {[long]$_.HWND})
     if(0 -in $frames){return 'unverified'}
     return @{frames=$frames}
   }
   $owner=0
   $null=[GPWin]::GetWindowThreadProcessId([IntPtr]$handle,[ref]$owner)
   if((Get-Process -Id $owner).Path -ine (Join-Path $env:windir explorer.exe)){return 'unverified'}
   $views=@($shell.Windows() | Where-Object {[long]$_.HWND -eq $handle})
   if($views.Count -gt 1){return 'multipleTabs'}
   if($views.Count -ne 1){return 'loading'}
   $view=$views[0]
   $current=$view.Document.Folder.Self.Path
   if(!$current){return 'loading'}
   if($current -ine $dir){return 'otherFolder'}
   if(![GPWin]::SingleFolder($handle,$owner)){return 'unverifiedTabs'}
   if([Environment]::OSVersion.Version.Build -ge 22621){
     $frame=[Windows.Automation.AutomationElement]::FromHandle($handle)
     $tabs=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::TabItem)
     if($frame.FindAll('Descendants',$tabs).Count -ne 1){return 'unverifiedTabs'}
   }
   if($view.Document.Folder.Self.Path -ine $dir -or [long]$view.HWND -ne $handle){return 'changed'}
   return $owner
 }).AddArgument($handle).AddArgument($dir)
 $request=$reader.BeginInvoke()
 if(!$request.AsyncWaitHandle.WaitOne($budget)){return 'timeout'}
 try{
   $result=$reader.EndInvoke($request)
   if($reader.HadErrors -or $result.Count -ne 1){return 'unverified'}
   return $result[0]
 }finally{$reader.Dispose()}
}
function Close-GPExportFolder {
 $watch=$script:folderWatch
 if(!$watch){return}
 $handle=0
 $elapsed=[Diagnostics.Stopwatch]::StartNew()
 do{
   $newFrames=@([GPWin]::FolderFrames() | Where-Object {$_ -notin $watch.frames})
   if($newFrames.Count -gt 1){return 'ambiguous'}
   if($newFrames.Count -eq 1){
     $handle=$newFrames[0]
     $owner=Read-GPFolder $handle $watch.dir 1200
     if($owner -ne 'loading'){break}
   }
   Start-Sleep -Milliseconds 80
 }while($elapsed.ElapsedMilliseconds -lt 600)
 if(!$handle){return 'notFound'}
 if($owner -isnot [int] -or $owner -le 0){return [string]$owner}
 $latest=@([GPWin]::FolderFrames() | Where-Object {$_ -notin $watch.frames})
 if($latest.Count -ne 1 -or $latest[0] -ne $handle){return 'changed'}
 if($Policy -ne 'unattended' -and $watch.mark -ne [GPWin]::InputMarker()){return 'userActivity'}
 if(![GPWin]::SingleFolder($handle,$owner)){return 'changed'}
 if(![GPWin]::PostMessage($handle,0x10,0,0)){return 'unconfirmed'}
 for($i=0;$i -lt 10;$i++){
   Start-Sleep -Milliseconds 40
   if(![GPWin]::IsWindow($handle)){return 'closed'}
 }
 return 'unconfirmed'
}

function Wait-GPWav {
 $last=0
 $stable=0
 $watch=[Diagnostics.Stopwatch]::StartNew()
 $heartbeat=0
 $cancelled=$false
 while($watch.ElapsedMilliseconds -lt 60000){
   Start-Sleep -Milliseconds 200
   Assert-GPScore
   if($script:job){
     if($CancelFile -and (Test-Path -LiteralPath $CancelFile)){$cancelled=$true}
     if($script:timer.ElapsedMilliseconds -gt $TimeoutMs){break}
     if($script:timer.ElapsedMilliseconds -gt $heartbeat){
       $script:job.bytes=$last
       Write-GPState 'EXPORTING'
       $heartbeat=$script:timer.ElapsedMilliseconds+2000
     }
   }
   if(!(Test-Path -LiteralPath $file)){continue}
   $size=(Get-Item -LiteralPath $file).Length
   if($size -ne $last){$last=$size;$stable=0;$watch.Restart();continue}
   if($size -le 44 -or [GPWin]::GetLastActivePopup($main) -ne $main){continue}
   try{$f=[IO.File]::Open($file,'Open','Read','None')}catch{continue}
   $f.Dispose()
   $stable++
   if($stable -ge 2){
     Assert-GPScore $main
     Test-GPFile
     if($script:folderWatch){
       try{$script:job.exportFolder=Close-GPExportFolder}catch{$script:job.exportFolder='unverified'}
     }
     if($cancelled){
       $script:job.completedWav=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
       Fail-GP 'CANCELLED' 'Export completed after cancellation. No audio published.'
     }
     Write-Output "Saved $size"
     return
   }
 }
 Fail-GP 'GP8_EXPORT_TIMEOUT' 'WAV export timeout. The output stopped growing or GP8 exceeded its deadline.'
}

function Get-GPCombo {
 $items=$dlg.FindAll('Descendants',$all)
 $matches1=@($items | Where-Object {$_.Current.AutomationId -like '*.fileTypesComboBox'})
 if($matches1.Count -ne 1){Fail-GP 'GP8_FORMAT_CONTROL_MISSING' 'Expected one audio format selector'}
 return $matches1[0]
}
function Read-GPFormat {
 $combo=Get-GPCombo
 $value=$combo.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value
 if($script:job){$script:job.format=$value}
 return $value
}
function Get-GPWavOption {
 # Qt may create a separate top-level popup *after* expanding the combo.
 # Use a fresh UIA query each time and only visible items owned by this GP window.
 $combo=Get-GPCombo
 $containers=@($combo)
 $popup=[GPWin]::GetLastActivePopup($main)
 if($popup -ne $hw -and $popup -ne $main){
   $other=$u::FromHandle($popup)
   if($other.Current.ProcessId -ne $proc.Id -or [GPWin]::GetAncestor($popup,3) -ne $main){
     Fail-GP 'GP8_UNKNOWN_DIALOG' 'Unexpected audio format popup'
   }
   $containers=@($other,$combo)
 }
 foreach($container in $containers){
   $items=$container.FindAll('Descendants',$all)
   $found=@($items|Where-Object {$_.Current.Name -ceq $desired -and !$_.Current.IsOffscreen -and
     $_.Current.IsEnabled -and $_.Current.ProcessId -eq $proc.Id -and !$_.Current.BoundingRectangle.IsEmpty})
   if($found.Count -eq 1){return $found[0]}
 }
}
function Expand-GPFormat([int]$attempt){
 Check-GPInput $hw
 $combo=Get-GPCombo
 Assert-GPControl $combo
 $exp=$null
 if($combo.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$exp)){
   if($exp.Current.ExpandCollapseState -eq 'Expanded'){return}
   if($attempt -eq 1){
     try{$exp.Expand();return}catch [InvalidOperationException]{}
   }
 }
 Click-GP $combo $hw
}
function Set-GPWavOption($element,[int]$attempt){
 Check-GPInput
 Assert-GPControl $element
 $sel=$null
 # Qt 5.15 can report a successful UIA Select() without committing the
 # selection. Prefer a verified, window-local click. Never send global keys.
 if($attempt -eq 2 -and $element.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern,[ref]$sel)){
   try{$sel.Select();return}catch [InvalidOperationException]{}
 }
 Click-GP $element -ListItem
}
function Wait-GPFormat([int]$count){
 for($i=0;$i -lt $count;$i++){
   Check-GPInput
   if((Read-GPFormat) -ceq $desired -and [GPWin]::GetLastActivePopup($main) -eq $hw){return $true}
   Start-Sleep -Milliseconds 75
 }
 return $false
}
function Select-GPWav([string]$desired='WAV'){
 Check-GPInput $hw
 $initial=Read-GPFormat
 if($script:job){$script:job.beforeFormat=$initial}
 if($initial -ceq $desired){return}
 for($attempt=1;$attempt -le 3;$attempt++){
   if($script:job){$script:job.attempts=$attempt}
   Write-GPState 'SELECT_WAV'
   try{
     if(Wait-GPFormat 1){return}
     $option=$null
     if($attempt -gt 1){$option=Get-GPWavOption}
     if(!$option){
       Expand-GPFormat $attempt
       # The popup shadow can cover the actual list during Windows' open animation.
       Start-Sleep -Milliseconds 320
     }
     for($k=0;$k -lt 25;$k++){
       Start-Sleep -Milliseconds 80
       Check-GPInput
       $option=Get-GPWavOption
       if($option){break}
     }
     if(!$option){continue}
     if($script:job){$script:job.wavOptionFound=$true}
     Set-GPWavOption $option $attempt
     if(Wait-GPFormat 12){return}
   }catch [System.Windows.Automation.ElementNotAvailableException]{
     # Stale automation element. Start the next attempt with a new lookup.
     continue
   }
 }
 Fail-GP 'GP8_FORMAT_SELECTION_FAILED' 'Could not select WAV after three verified attempts' $true
}
function Get-GPAction($pat){
 for($j=0;$j -lt 10;$j++){
   Check-GPInput
   $items=$w.FindAll('Descendants',$all) | Select-Object -First 55
   $found=@($items|Where-Object {$_.Current.Name -match $pat})
   $hit=$found | Where-Object {$_.Current.IsEnabled} | Select-Object -First 1
   if($hit){return $hit}
   if($j -eq 4 -and $pat.StartsWith('导出')){Expand-GPMenu (Get-GPAction '^(文档|File|檔案)$')}
   Start-Sleep -Milliseconds 120
 }
 Fail-GP 'GP8_MENU_MISSING' "Missing enabled GP8 menu $pat. Found: $(($found|ForEach-Object {$_.Current.Name}) -join ', ')"
}
function Expand-GPMenu($item){
 Check-GPInput
 $item.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
 Start-Sleep -Milliseconds 140
}
function Get-GPDialog {
 for($j=0;$j -lt 40;$j++){
   Check-GPInput
   $h=[GPWin]::GetLastActivePopup($main)
   if($h -ne $main -and $h -ne 0){
     $d=$u::FromHandle($h)
     if($d.Current.ProcessId -eq $proc.Id -and $d.Current.ClassName -ceq 'gp::gui::AudioExportDialog'){
       return $h
     }
   }
   Start-Sleep -Milliseconds 120
 }
 Fail-GP 'GP8_UNKNOWN_DIALOG' 'Expected audio export dialog'
}
function Cancel-GPExport {
 Check-GPInput $hw
 if($dlg.Current.ClassName -cne 'gp::gui::AudioExportDialog' -or $dlg.Current.ProcessId -ne $proc.Id){
   Fail-GP 'GP8_UNKNOWN_DIALOG' 'Cannot confirm the export dialog'
 }
 $buttons=@($dlg.FindAll('Descendants',$all)|Where-Object {$_.Current.Name -match '^(取消|Cancel)$'})
 if($buttons.Count -ne 1){Fail-GP 'GP8_UNKNOWN_DIALOG' 'No unique cancel button'}
 Click-GP $buttons[0] $hw
 for($i=0;$i -lt 20;$i++){
   if([GPWin]::GetLastActivePopup($main) -eq $main){return}
   Start-Sleep -Milliseconds 100
 }
 Fail-GP 'GP8_DIALOG_CHANGED' 'Could not confirm cancellation'
}
function Invoke-GPDialog {
 Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
 $u=[Windows.Automation.AutomationElement]
 $all=[Windows.Automation.Condition]::TrueCondition
 if($Action -eq 'close_clean_copy'){
   Check-GPInput $main
   $script:job.cancelled=$true
   return
 }
 if($Action -eq 'export'){
   Write-GPState 'OPEN_EXPORT_DIALOG'
   Check-GPInput $main
   $flags=if($Policy -eq 'interactive'){0x40}else{0x54}
   $null=[GPWin]::SetWindowPos($main,[IntPtr]::Zero,120,80,1080,760,$flags)
   Start-Sleep -Milliseconds 650
   $w=$u::FromHandle($main)
   Expand-GPMenu (Get-GPAction '^(文档|File|檔案)$')
   Write-GPState 'EXPAND_EXPORT_MENU'
   Expand-GPMenu (Get-GPAction '导出|匯出|Export')
   Write-GPState 'OPEN_AUDIO'
   $audio=Get-GPAction '^(音频|音訊|Audio)(\s|\.|…|$)'
   Check-GPInput
   Assert-GPControl $audio
   # Invoking this menu via UIA blocks until the modal dialog closes.
   Click-GP $audio
 }
 # A failed synchronous UIA call may block all further UIA lookups.
 # An explicit cancellation may target just the owned Audio Export
 # window when all native identity checks match, never a Save dialog.
 if($Action -eq 'cancel_export'){
   $child=[GPWin]::GetLastActivePopup($main)
   Check-GPInput $child
   $known=$false
   foreach($caption in @('音频导出','音訊匯出','Audio Export','Export Audio')){
     if([GPWin]::MatchesScore($child,$proc.Id,$caption+' - Guitar Pro 8')){$known=$true;break}
   }
   if(!$known -or $child -eq $main -or [GPWin]::GetAncestor($child,3) -ne $main){
     Fail-GP 'GP8_UNKNOWN_DIALOG' 'Cannot verify an owned audio export dialog'
   }
   Test-GPFile
   Check-GPInput $child
   $null=[GPWin]::PostMessage($child,0x10,0,0)
   for($i=0;$i -lt 30;$i++){
     if([GPWin]::GetLastActivePopup($main) -eq $main){$script:job.cancelled=$true;return}
     Start-Sleep -Milliseconds 100
   }
   Fail-GP 'GP8_DIALOG_CHANGED' 'Cancellation could not be confirmed'
 }
 Write-GPState 'VERIFY_AUDIO_DIALOG'
 $hw=Get-GPDialog
 $dlg=$u::FromHandle($hw)
 if($Action -ne 'export' -and $Policy -ne 'nonIntrusive'){
   Check-GPInput $hw
   $null=[GPWin]::SetWindowPos($hw,[IntPtr]::Zero,0,0,0,0,0x13)
   Start-Sleep -Milliseconds 250
 }
 Write-GPState 'SELECT_WAV'
 try{Select-GPWav}catch{
   $exception=$_
   # Cancel only a positively identified, unmodified dialog that we opened.
   if($script:job.code -in @('CANCELLED','GP8_FORMAT_SELECTION_FAILED') -and $Action -eq 'export' -and
      [GPWin]::GetLastActivePopup($main) -eq $hw -and ($Policy -eq 'unattended' -or [GPWin]::InputMarker() -eq $script:inputMark)){
     $script:cleaning=$true
     try{Cancel-GPExport}catch{}finally{$script:cleaning=$false}
   }
   throw $exception
 }
 Write-GPState 'VERIFY_EXPORT_OPTIONS'
 Check-GPInput $hw
 if((Read-GPFormat) -cne 'WAV'){Fail-GP 'GP8_FORMAT_SELECTION_FAILED' 'WAV selection changed before export'}
 $els=$dlg.FindAll('Descendants',$all)
 foreach($switch in $els){
   if($switch.Current.ClassName -eq 'am::gui::SwitchBox' -and !$switch.Current.IsOffscreen){
     $labels=$switch.FindAll('Descendants',$all) | Where-Object {$_.Current.Name -eq 'On'}
     if($labels){Fail-GP 'GP8_EXTRA_OPTIONS' 'Disable extra export options in GP8 first'}
   }
 }
 Write-GPState 'OPEN_SAVE_DIALOG'
 $buttons=@($els|Where-Object {$_.Current.Name -match '^(导出|匯出|Export)$'})
 if($buttons.Count -ne 1){Fail-GP 'GP8_UNKNOWN_DIALOG' 'Expected one export button'}
 Click-GP $buttons[0] $hw
 for($j=0;$j -lt 40;$j++){
   Start-Sleep -Milliseconds 150
   Check-GPInput
   $new=[GPWin]::GetLastActivePopup($main)
   if($new -ne $hw -and $new -ne $main -and $new -ne 0){break}
 }
 if(!$new -or $new -eq $hw -or $new -eq $main){Fail-GP 'GP8_UNKNOWN_DIALOG' 'Missing save dialog'}
 Write-GPState 'VERIFY_OUTPUT_PATH'
 $save=$u::FromHandle($new)
 Start-Sleep -Milliseconds 250
 if($save.Current.ProcessId -ne $proc.Id -or $save.Current.ClassName -ne '#32770' -or $save.Current.Name -notmatch 'WAV'){Fail-GP 'GP8_UNKNOWN_DIALOG' 'Expected WAV save dialog'}
 $controls=$save.FindAll('Descendants',$all)
 $edit=$controls|Where-Object {$_.Current.AutomationId -eq '1001' -and $_.Current.ClassName -eq 'Edit'}
 if(!$edit.Current.NativeWindowHandle -or $edit.Current.ProcessId -ne $proc.Id){throw 'Missing filename field'}
 $eh=[IntPtr]$edit.Current.NativeWindowHandle
 $button=$controls|Where-Object {$_.Current.AutomationId -eq '1' -and $_.Current.ClassName -eq 'Button'}
 if(!$button.Current.NativeWindowHandle -or $button.Current.ProcessId -ne $proc.Id){throw 'Missing Save button'}
 $bh=[IntPtr]$button.Current.NativeWindowHandle
 if(![GPWin]::IsChild($new,$eh) -or ![GPWin]::IsChild($new,$bh)){throw 'Unexpected save controls'}
 Check-GPInput $new
 $null=[GPWin]::SendMessage($eh,12,0,$file)
 $buf=[Text.StringBuilder]::new(1024)
 $null=[GPWin]::SendMessage($eh,13,1024,$buf)
 if($buf.ToString() -cne $file -or (Test-Path -LiteralPath $file)){throw 'Output path not confirmed'}
 Start-GPFolderWatch
 Check-GPInput $new
 if(![GPWin]::PostMessage($bh,245,0,0)){throw 'Save failed'}
 Write-GPState 'EXPORTING'
 Wait-GPWav
}

function Export-GPAudio {
 Write-GPState 'WAIT_IDLE'
 Wait-GPIdle
 if($script:job -and $Policy -ne 'unattended'){$script:inputMark=[GPWin]::InputMarker()}
 $reopen=$Action -and $Action -notin @('open','export')
 if(!$reopen -and (Get-Process GuitarPro -ErrorAction SilentlyContinue)){
   Fail-GP 'GP8_USER_INSTANCE' 'Close Guitar Pro before desktop export or inspect a retained MCP job'
 }
 if(Test-Path -LiteralPath $file){Fail-GP 'GP8_OUTPUT_EXISTS' 'Output already exists'}
 $main=[IntPtr]::Zero
 $title=[IO.Path]::GetFileNameWithoutExtension($score)+' - Guitar Pro 8'
 $canClose=$false
 Test-GPFile
 if($reopen){
   $proc=Get-Process -Id $ResumePid -ErrorAction Stop
   $main=[IntPtr]([long]$ResumeHandle)
   if($proc.StartTime.ToUniversalTime().Ticks.ToString() -cne $Born -or $proc.Path -ine $exe){
     Fail-GP 'GP8_UNKNOWN_SESSION' 'GP8 process identity changed'
   }
   Assert-GPScore
 }else{
   Test-GPStop
   if($script:job){
     if($Policy -ne 'unattended' -and [GPWin]::InputMarker() -ne $script:inputMark){Fail-GP 'DESKTOP_BUSY' 'User resumed activity before launch' $true}
     $script:job.disposition='unknown'
   }
   Write-GPState 'LAUNCH_GP8'
   $proc=Start-Process -FilePath $exe -ArgumentList '--open',('"'+$score+'"') -WindowStyle Normal -PassThru
   Write-GPState 'VERIFY_SCORE'
   for($i=0;$i -lt 75;$i++){
     Start-Sleep -Milliseconds 200
     $proc.Refresh()
     if($proc.HasExited){
       if($script:job){$script:job.exitCode=$proc.ExitCode}
       Fail-GP 'GP8_EXITED' "GP8 exited before opening the temporary score (code $($proc.ExitCode))"
     }
     if($proc.MainWindowTitle -ceq $title){$main=$proc.MainWindowHandle;break}
   }
   if($main -eq [IntPtr]::Zero){Fail-GP 'GP8_SCORE_UNCONFIRMED' 'Score window not confirmed'}
   Assert-GPScore $main
 }
 if($script:job){
   $script:job.pid=$proc.Id
   $script:job.hwnd=$main.ToInt64().ToString()
   $script:job.born=$proc.StartTime.ToUniversalTime().Ticks.ToString()
   $script:job.disposition='retained'
   Write-GPState 'SCORE_CONFIRMED'
 }
 try{
   Invoke-GPDialog
   $canClose=$true
 }catch{
   if($script:job){$script:job.failedAt=$script:job.stage}
   $canClose=!$reopen -and (!$script:job -or $script:job.code -notin @('GP8_SCORE_CHANGED','GP8_UNKNOWN_DIALOG','GP8_DIALOG_CHANGED','DESKTOP_INTERRUPTED'))
   throw
 }finally{
   if($canClose -and !$proc.HasExited -and [GPWin]::MatchesScore($main,$proc.Id,$title) -and [GPWin]::GetLastActivePopup($main) -eq $main){
     Test-GPFile
     Write-GPState 'CLOSE_TEMP_SCORE'
     $null=[GPWin]::PostMessage($main,0x10,0,0)
     $null=$proc.WaitForExit(4500)
     if($script:job -and $proc.HasExited){$script:job.disposition='closed'}
   }
 }
 if($script:job -and $script:job.cancelled -and $script:job.disposition -ne 'closed'){
   Fail-GP 'GP8_CLOSE_UNCONFIRMED' 'Cannot confirm closure. Window retained.'
 }
}
# Serialize opening a score with exports across independent MCP workers.
$script:timer=[Diagnostics.Stopwatch]::StartNew()
$script:job=[ordered]@{stage='PREFLIGHT';disposition='notStarted';attempts=0;success=$false}
if($Action -notin @('open','export')){$script:job.disposition='retained'}
$lock=[Threading.Mutex]::new($false,'Local\GuitarProMcpDesktopExport')
$owned=$false
try{
 Write-GPState 'ACQUIRE_LOCK'
 try { $owned=$lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
 if(!$owned){Fail-GP 'GP8_JOB_ACTIVE' 'GP8 desktop export already in progress' $true}
 if($Action -eq 'open'){
   if(Get-Process GuitarPro -ErrorAction SilentlyContinue){Fail-GP 'GP8_USER_INSTANCE' 'GP8 is already open. No new window activated.'}
   Wait-GPIdle
   $app=Start-Process -FilePath $exe -ArgumentList '--open',('"'+$score+'"') -WindowStyle Normal -PassThru
   for($i=0;$i -lt 40;$i++){
     Start-Sleep -Milliseconds 200
     $app.Refresh()
     if($app.HasExited){break}
     if([GPWin]::MatchesScore($app.MainWindowHandle,$app.Id,([IO.Path]::GetFileNameWithoutExtension($score)+' - Guitar Pro 8'))){
       Write-Output "confirmed $($app.Id)"
       return
     }
   }
   Write-Output 'sent'
   return
 }
 Export-GPAudio
 $script:job.success=$true
 Write-GPState 'COMPLETED'
}catch{
 if(!$script:job.code){$script:job.code='GP8_CONTROLLER_FAILED'}
 if(!$script:job.failedAt){$script:job.failedAt=$script:job.stage}
 $script:job.reason=$_.Exception.Message
 Write-GPState 'FAILED'
 [Console]::Error.WriteLine($script:job.code+' '+$script:job.reason)
 exit 1
}finally{
 if($owned){$lock.ReleaseMutex()}
 $lock.Dispose()
}
