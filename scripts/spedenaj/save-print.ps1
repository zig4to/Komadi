# Shrani odprto Bravovo okno Natisni (cilj: PDF) v datoteko: gumb Shrani in nato okno 'Shranjevanje kot'.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/spedenaj/save-print.ps1 -Title 'FADE TO BLACK' -Out '<polna pot>.pdf'
# Title = del naslova okna Brave. Obstojece datoteke ne prepise; tipkovnice in miske ne uporablja.
param([string]$Title,[string]$Out)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$A=[System.Windows.Automation.AutomationElement]; $T=[System.Windows.Automation.Condition]::TrueCondition
$Inv=[System.Windows.Automation.InvokePattern]::Pattern; $Val=[System.Windows.Automation.ValuePattern]::Pattern
if(Test-Path $Out){ throw "Datoteka ze obstaja: $Out" }
function Get-Named($root,$name,$type){ $root.FindAll('Descendants',$T) | Where-Object { $_.Current.Name -eq $name -and $_.Current.ControlType -eq $type } | Select-Object -First 1 }
$BT=[System.Windows.Automation.ControlType]::Button
$ids=(Get-Process brave).Id
$w=$null;$pane=$null
for($i=0;$i -lt 25 -and -not $pane;$i++){
  $w=$A::RootElement.FindAll('Children',$T) | Where-Object { $ids -contains $_.Current.ProcessId -and $_.Current.Name -match $Title } | Select-Object -First 1
  if($w){ $pane=$w.FindAll('Descendants',$T) | Where-Object { $_.Current.Name -eq 'Natisni' -and $_.Current.ClassName -eq 'RootView' } | Select-Object -First 1 }
  if(-not $pane){ Start-Sleep 1 }
}
if(-not $w){ throw 'okna s tem naslovom ni' }
if(-not $pane){ throw 'okna Natisni ni' }
$b=$null; for($i=0;$i -lt 10 -and -not $b;$i++){ $b=Get-Named $pane 'Shrani' $BT; if(-not $b){Start-Sleep 1} }
if(-not $b){ throw 'gumba Shrani ni (cilj ni PDF?)' }
$b.GetCurrentPattern($Inv).Invoke()
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Collections.Generic;using System.Runtime.InteropServices;
public static class W{
 public delegate bool P(IntPtr h,IntPtr l);
 [DllImport("user32.dll")]public static extern bool EnumWindows(P p,IntPtr l);
 [DllImport("user32.dll")]public static extern bool EnumChildWindows(IntPtr h,P p,IntPtr l);
 [DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")]public static extern int GetDlgCtrlID(IntPtr h);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,string l);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,StringBuilder l);
 [DllImport("user32.dll")]public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 public static string C(IntPtr h){var s=new StringBuilder(99);GetClassName(h,s,99);return s.ToString();}
 public static string N(IntPtr h){var s=new StringBuilder(300);GetWindowText(h,s,300);return s.ToString();}
 public static List<IntPtr> Top(){var r=new List<IntPtr>();EnumWindows((h,l)=>{r.Add(h);return true;},IntPtr.Zero);return r;}
 public static List<IntPtr> Kids(IntPtr p){var r=new List<IntPtr>();EnumChildWindows(p,(h,l)=>{r.Add(h);return true;},IntPtr.Zero);return r;}
}
'@
$ids=(Get-Process brave).Id
$d=$null
for($i=0;$i -lt 40 -and -not $d;$i++){ Start-Sleep 1
$d=[W]::Top() | Where-Object { $p=0; [void][W]::GetWindowThreadProcessId($_,[ref]$p); ($ids -contains $p) -and [W]::C($_) -eq '#32770' -and [W]::IsWindowVisible($_) -and [W]::N($_) -match 'Shranjevanje kot|Save' } | Select-Object -First 1 }
if(-not $d){ throw 'okna Shranjevanje kot ni' }
$k=[W]::Kids($d)
$e=$k | Where-Object { [W]::C($_) -eq 'Edit' -and [W]::GetDlgCtrlID($_) -eq 1001 } | Select-Object -First 1
$b=$k | Where-Object { [W]::C($_) -eq 'Button' -and [W]::GetDlgCtrlID($_) -eq 1 } | Select-Object -First 1
if(-not $e -or -not $b){ throw 'polja ali gumba ni' }
[void][W]::SendMessage($e,0x000C,[IntPtr]::Zero,$Out)
$s=New-Object Text.StringBuilder 600; [void][W]::SendMessage($e,0x000D,[IntPtr]600,$s)
if($s.ToString() -ne $Out){ throw "vpis ni uspel: $s" }
[void][W]::PostMessage($b,0x00F5,[IntPtr]::Zero,[IntPtr]::Zero)
for($i=0;$i -lt 15 -and -not (Test-Path $Out);$i++){ Start-Sleep 1 }
Start-Sleep 1
Get-Item $Out | Select-Object Name,Length
