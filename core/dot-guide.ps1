param(
  [string]$ProfileDir,
  [ValidateSet('join','groups','exit')][string]$Intent='join',
  [string]$Label,[ValidatePattern('^[0-9a-f]{32}$')][string]$Step,[int]$Choice,
  [switch]$Main
)
$ErrorActionPreference='Stop'
$OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'dot-profile.ps1')
$ProfileDir=Resolve-DotBridgeProfile $ProfileDir
if(!(Test-Path -LiteralPath (Join-Path $ProfileDir 'channel.sqlite'))){throw 'missing_profile'}
if($Step){$payload=@{step=$Step;choice=$Choice}}
elseif($Choice){throw 'missing_step'}
else{$payload=@{intent=$Intent;label=$Label}}
$id=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($payload | ConvertTo-Json -Compress)))
if($Main){
  & node.exe (Join-Path $PSScriptRoot 'dot-direct.mjs') guide $ProfileDir $id
  if($LASTEXITCODE){throw 'guide_failed'}
}else{
  & (Join-Path $PSScriptRoot 'dot-session.ps1') -ProfileDir $ProfileDir -Action guide -Id $id
}
