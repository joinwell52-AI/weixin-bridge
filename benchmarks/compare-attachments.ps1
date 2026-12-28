# PowerShell 7. Run from a checkout with dependencies installed.
$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
$previous = $env:WX_QUEUE_SNAPSHOTS
try {
  $dest = "outputs/queue-$([guid]::NewGuid().ToString('N'))"
  New-Item -ItemType Directory -Path "$dest/base/benchmarks" -Force | Out-Null
  git archive --format=tar "--output=$dest/base.tar" v0.3.9 core adapters examples package.json
  if ($LASTEXITCODE) { throw 'Cannot export v0.3.9' }
  tar -xf "$dest/base.tar" -C "$dest/base"
  if ($LASTEXITCODE) { throw 'Cannot unpack baseline' }
  $bench = 'benchmarks/attachment-queue.mjs'
  Copy-Item -LiteralPath $bench -Destination "$dest/base/$bench"
  foreach ($variant in 'old','new') {
    $env:WX_QUEUE_SNAPSHOTS = if ($variant -eq 'old') {'0'} else {'1'}
    $entry = if ($variant -eq 'old') {"$dest/base/$bench"} else {$bench}
    foreach ($size in 8388608,8388608,8388608,1048575,1048576,1048577) {
      node $entry $size | Add-Content -Encoding utf8 "$dest/$variant.jsonl"
      if ($LASTEXITCODE) { throw "Failed $variant $size" }
    }
  }
  $env:WX_QUEUE_SNAPSHOTS = '0'
  node "$dest/base/$bench" 1048576 --upgrade | Set-Content -Encoding utf8 "$dest/upgrade.jsonl"
  if ($LASTEXITCODE) { throw 'Upgrade test failed' }
  Write-Output (Resolve-Path $dest).Path
} finally {
  $env:WX_QUEUE_SNAPSHOTS = $previous
  Pop-Location
}
