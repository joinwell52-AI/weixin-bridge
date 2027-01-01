param(
  [Parameter(Mandatory=$true)][ValidateSet('guide','join','register','pause','exit','resume','listen','status','take','reply','receipt','defer')][string]$Action,
  [string]$HostId,
  [string]$ProfileDir,
  [string]$Label,[string]$Id,[string]$Text,[string]$SkipId
)
$ErrorActionPreference='Stop'
$OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'dot-profile.ps1')
$ProfileDir=Resolve-DotBridgeProfile $ProfileDir
if(!$env:CODEX_THREAD_ID){throw 'missing_conversation_id'}
$entry=Join-Path $PSScriptRoot 'dot-host.ps1'
if(!$HostId -or $Action -eq 'join'){
  $raw=& node.exe (Join-Path $PSScriptRoot 'dot-direct.mjs') session-host $ProfileDir $env:CODEX_THREAD_ID
  if($LASTEXITCODE){throw 'session_lookup_failed'}
  $session=$raw | ConvertFrom-Json
  if(!$HostId){$HostId=$session.host}
  if($session.existing -and $HostId -cne $session.host){throw 'host_conflict'}
}
$opts=@{HostId=$HostId;ConversationId=$env:CODEX_THREAD_ID;ProfileDir=$ProfileDir}
if($Action -eq 'guide'){& $entry @opts -Action guide -Id $Id;return}
if($Action -eq 'join'){
  if($session.existing){
    $null=& $entry @opts -Action resume
  }else{
    if(!$Label){throw 'missing_label'}
    $null=& $entry @opts -Action register -Label $Label
  }
  & $entry @opts -Action status
  return
}
if($Action -eq 'register'){
  & $entry @opts -Action register -Label $Label
  return
}
if($Action -in @('status','exit','pause','resume')){& $entry @opts -Action $Action;return}
if($Action -ne 'listen'){
  if($Id -cnotmatch '^[0-9a-f]{32}$'){throw 'invalid_nonce'}
  & $entry @opts -Action $Action -Id $Id -Text $Text
  return
}
if($SkipId -and $SkipId -cnotmatch '^[0-9a-f]{32}$'){throw 'invalid_skip_id'}
$backoff=@(2,5,10,30)
$attempt=0
while($true){
  try{
    $raw=& $entry @opts -Action listen -Id 110
    $attempt=0
  }catch{
    if($_.Exception.Message -ne 'dot_transient'){throw}
    Start-Sleep -Seconds $backoff[[Math]::Min($attempt,3)]
    $attempt++
    continue
  }
  $event=($raw -join '') | ConvertFrom-Json
  if($null -eq $event){continue}
  if($event.nonce -cnotmatch '^[0-9a-f]{32}$'){throw 'invalid_wait_result'}
  if($SkipId -and $event.nonce -ceq $SkipId){
    $null=& $entry @opts -Action defer -Id $SkipId
    continue
  }
  $raw
  return
}
