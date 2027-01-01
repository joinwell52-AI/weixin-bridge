function Resolve-DotBridgeProfile {
  param([string]$Directory)
  if(!$Directory){$Directory=$env:WX_MCP_DATA_DIR}
  if(!$Directory){
    $registry=Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-Hosts\hosts.sqlite'
    if(Test-Path -LiteralPath $registry){
      $Directory=& node.exe --input-type=module -e "import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(db.prepare('SELECT directory FROM config WHERE id=1').get()?.directory||'');db.close();" $registry
      if($LASTEXITCODE -or !$Directory){throw 'select_bridge_profile'}
    }else{$Directory=Join-Path $env:LOCALAPPDATA 'Weixin-Bridge-Setup'}
  }
  if(!(Test-Path -LiteralPath (Join-Path $Directory 'channel.sqlite'))){throw 'missing_profile'}
  return (Resolve-Path -LiteralPath $Directory).Path
}
