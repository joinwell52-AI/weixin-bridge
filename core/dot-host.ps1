param(
  [Parameter(Mandatory=$true)][ValidateSet('listen','guide','register','pause','exit','resume','status','wait','defer','take','reply','receipt')][string]$Action,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-z][a-z0-9_-]{0,47}$')][string]$HostId,
  [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9_.:-]{4,160}$')][string]$ConversationId,
  [Parameter(Mandatory=$true)][string]$ProfileDir,
  [string]$Id='110',[string]$Text,[string]$Label
)
$ErrorActionPreference='Stop'
$OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if($Action -eq 'register'){
  if(!$Label){throw 'missing_label'}
  $Id=$Label
}
if($Action -eq 'reply' -and !$Text){throw 'missing_text'}
if(!(Test-Path -LiteralPath (Join-Path $ProfileDir 'channel.sqlite'))){throw 'missing_profile'}
$hash=[Security.Cryptography.SHA256]::Create()
try{$tag=[BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes("$HostId/$ConversationId"))).Replace('-','')}finally{$hash.Dispose()}
$file=Join-Path $ProfileDir "dot-host-$tag.dpapi"
if($Action -in @('guide','register') -and ![IO.File]::Exists($file)){
  $bytes=New-Object byte[] 32
  $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
  try{$rng.GetBytes($bytes)}finally{$rng.Dispose()}
  $key=[BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
  $sealed=ConvertFrom-SecureString (ConvertTo-SecureString $key -AsPlainText -Force)
  $stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{$buf=[Text.Encoding]::ASCII.GetBytes($sealed);$stream.Write($buf,0,$buf.Length)}finally{$stream.Dispose()}
}
if(![IO.File]::Exists($file)){throw 'missing_host_credential'}
$secure=ConvertTo-SecureString ([IO.File]::ReadAllText($file))
$cli=Join-Path $PSScriptRoot 'dot-direct.mjs'
$old=$env:WXBR_DOT_HOST_SECRET
try{
  $env:WXBR_DOT_HOST_SECRET=[System.Net.NetworkCredential]::new('',$secure).Password
  if($Action -eq 'reply'){$Text | & node.exe $cli $Action $ProfileDir $Id $HostId $ConversationId}
  else{ & node.exe $cli $Action $ProfileDir $Id $HostId $ConversationId }
  if($LASTEXITCODE -eq 75){throw 'dot_transient'}
  if($LASTEXITCODE){throw 'dot_host_command_failed'}
}finally{$env:WXBR_DOT_HOST_SECRET=$old;$secure.Dispose()}
