param([Parameter(Mandatory=$true)][int]$OrcaPid,[Parameter(Mandatory=$true)][string]$Folder,[Parameter(Mandatory=$true)][string]$Report)
$ErrorActionPreference='Stop'; Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes
if(![Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0){throw 'No interactive Windows desktop'}
$real=Get-Item -LiteralPath $Folder; if(!$real.PSIsContainer){throw 'Fixture folder missing'}
$root=[System.Windows.Automation.AutomationElement]::RootElement; $condition=[System.Windows.Automation.Condition]::TrueCondition; $scope=[System.Windows.Automation.TreeScope]::Children; $desc=[System.Windows.Automation.TreeScope]::Descendants
$deadline=(Get-Date).AddSeconds(15); $dialog=$null; $windows=@()
while((Get-Date) -lt $deadline -and !$dialog){
 $windows=@($root.FindAll($scope,$condition) | Where-Object {$_.Current.ProcessId -eq $OrcaPid -and !$_.Current.IsOffscreen})
 $match=@($windows | Where-Object {$_.Current.ClassName -eq '#32770' -and $_.Current.Name -match '^(Open|Select Folder|Browse for Folder)$'})
 if($match.Count -eq 1){$dialog=$match[0]} elseif($match.Count -gt 1){throw 'Multiple actual folder dialogs'} else{Start-Sleep -Milliseconds 250}
}
$seen=@($windows | ForEach-Object {@{name=$_.Current.Name;class=$_.Current.ClassName;pid=$_.Current.ProcessId;offscreen=$_.Current.IsOffscreen}})
if(!$dialog){$seen|ConvertTo-Json -Depth 4|Set-Content -LiteralPath $Report -Encoding utf8;throw 'Actual Orca-owned native folder picker not visible; stop'}
$elements=@($dialog.FindAll($desc,$condition)); $rows=@($elements | ForEach-Object {@{name=$_.Current.Name;id=$_.Current.AutomationId;type=$_.Current.ControlType.ProgrammaticName;class=$_.Current.ClassName;enabled=$_.Current.IsEnabled;offscreen=$_.Current.IsOffscreen}})
@{window=$dialog.Current.Name;windows=$seen;controls=$rows}|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $Report -Encoding utf8
$edits=@($elements | Where-Object {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen -and $_.Current.Name -match '^(Folder:?|File name:?)$'})
$buttons=@($elements | Where-Object {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.IsEnabled -and !$_.Current.IsOffscreen -and $_.Current.Name -match '^(Select Folder|Open)$'})
if($edits.Count -ne 1 -or $buttons.Count -ne 1){throw 'Observed native picker controls ambiguous/missing; stop'}
$edit=$edits[0];$button=$buttons[0];$vp=$edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern);if($vp.Current.IsReadOnly){throw 'Native folder field read-only'}
$vp.SetValue($real.FullName);if($vp.Current.Value -ne $real.FullName){throw 'Actual folder picker path not established'}
$fieldLabel=$edit.Current.Name; $buttonLabel=$button.Current.Name; $windowLabel=$dialog.Current.Name
$invoke=$button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern);$invoke.Invoke()
@{path=$real.FullName;field=$fieldLabel;submit=$buttonLabel;window=$windowLabel}|ConvertTo-Json|Write-Output
