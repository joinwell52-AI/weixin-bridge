import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, basename, join, resolve, relative } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { defaultProfileDirectory, initializeFreshProfile, readDefaultProfile } from './setup.mjs';

const standard = /^Weixin-Bridge(?:-Setup|-Fresh-[\w-]+)?$/i;
function fail(userMessage) { throw Object.assign(new Error('host_management_failed'), {userMessage}); }
function transaction(file, fn) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
    const value = fn(db);
    db.exec('COMMIT');
    return value;
  } finally { db.close(); }
}

export function hostRegistry(env = process.env) {
  const requested = defaultProfileDirectory(env);
  const root = resolve(env.LOCALAPPDATA || homedir());
  // Explicit custom directories (including embedded integrations) stay isolated.
  const shared = !relative(root, dirname(requested)) && standard.test(basename(requested));
  const base = shared ? join(root,'Weixin-Bridge-Hosts') : requested;
  mkdirSync(base,{recursive:true,mode:0o700});
  const file = join(base,'hosts.sqlite');
  const candidates = () => shared ? readdirSync(root,{withFileTypes:true})
    .filter(e=>e.isDirectory() && standard.test(e.name) && existsSync(join(root,e.name,'channel.env')))
    .map(e=>join(root,e.name)) : [requested];
  const read = db => db.prepare('SELECT * FROM config WHERE id=1').get();
  const profile = transaction(file,db=>{
    db.exec(`CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY, directory TEXT, manager TEXT, revision INTEGER);
      CREATE TABLE IF NOT EXISTS hosts(name TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, host TEXT, pid INTEGER, seen INTEGER);`);
    if (!read(db)) {
      const dirs = candidates();
      db.prepare('INSERT INTO config VALUES(1,?,NULL,1)').run(dirs.length>1 ? null : dirs[0] || requested);
    }
    return read(db);
  });
  const directory = profile.directory;
  const session = randomUUID();
  let host, timer;
  function current(){
    return stillSelected(file,directory);
  }
  function check(db){
    const row=read(db);
    if(row.directory!==directory)fail('共享配置已更新，请重新加载微信桥 MCP。');
    return row;
  }
  function attach(name) {
    if(host) return;
    host=name;
    transaction(file,db=>{
      check(db);
      db.prepare('INSERT OR IGNORE INTO hosts VALUES(?)').run(host);
      db.prepare('UPDATE config SET manager=? WHERE manager IS NULL AND directory IS NOT NULL').run(host);
      db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(session,host,process.pid,Date.now());
    });
    timer=setInterval(()=>{
      try {transaction(file,db=>{
        db.prepare('DELETE FROM sessions WHERE seen<?').run(Date.now()-60000);
        if(read(db).directory!==directory){clearInterval(timer);db.prepare('DELETE FROM sessions WHERE id=?').run(session);return;}
        db.prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?,?)').run(session,host,process.pid,Date.now());
      });} catch { /* Retry next heartbeat. */ }
    },10000);
    timer.unref();
  }
  function close(){
    clearInterval(timer);
    if(host)transaction(file,db=>db.prepare('DELETE FROM sessions WHERE id=?').run(session));
  }
  function list(db){
    return db.prepare('SELECT name, EXISTS(SELECT 1 FROM sessions WHERE host=name AND seen>?) AS online FROM hosts ORDER BY name').all(Date.now()-35000);
  }
  function status(){
    return transaction(file,db=>{
      const row=check(db);
      return {...row,host,hosts:list(db),choices:directory?[]:candidates(),managerAccess:!!host && row.manager===host};
    });
  }
  function management(action,config={}){
    return transaction(file,db=>{
      const row=check(db);
      if(config.revision!==row.revision)fail('设置已经变化，请刷新后再确认。');
      if(action==='host-select' && !directory && candidates().includes(config.directory)){
        if(!readDefaultProfile({WX_MCP_DATA_DIR:config.directory}))fail('选择的旧配置无法读取。');
        db.prepare('UPDATE config SET directory=?,manager=?,revision=revision+1').run(config.directory,host||null);
        return {message:'已选定共享配置，请重新加载各宿主的微信桥 MCP。'};
      }
      if(!directory)fail('请先选择共享配置。');
      if(action==='host-transfer'){
        const hosts=list(db);
        if(row.manager!==host && hosts.some(h=>h.name===row.manager && h.online))fail('请从当前主管理端转移管理权。');
        if(!hosts.some(h=>h.name===config.target && h.online))fail('请选择在线宿主。');
        db.prepare('UPDATE config SET manager=?,revision=revision+1').run(config.target);
        return {message:'管理权已转移，微信绑定及线路不变。'};
      }
      fail('无效操作。');
    });
  }
  async function reset(config) {
    const before=status();
    if(!directory || !before.managerAccess || config?.confirm!=='初始化整个微信桥' || config.revision!==before.revision)
      fail('请在主管理端确认全局初始化。');
    const fresh=await initializeFreshProfile({WX_MCP_DATA_DIR:shared?directory:join(base,'profiles','default')});
    return transaction(file,db=>{
      const row=check(db);
      if(row.manager!==host || config.revision!==row.revision)fail('管理权已变化，未切换配置。');
      db.prepare('UPDATE config SET directory=?,revision=revision+1').run(fresh.profile_directory);
      return {message:'已创建空白配置，原数据保留。请重新加载所有宿主的微信桥 MCP 后扫码。',directory:fresh.profile_directory};
    });
  }
  // Route ownership is recorded at creation. Never infer it from a mutable chat title.
  function routes(windowId,scope){
    return transaction(file,control=>{
      check(control);
      if(!host || !directory || !existsSync(join(directory,'channel.sqlite')))return {count:0};
      return transaction(join(directory,'channel.sqlite'),db=>{
        const table=name=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
        if(!table('route_hosts'))return {count:0};
        const entries=db.prepare(`SELECT h.route_key, c.window_id, r.room_id FROM route_hosts h
          LEFT JOIN rooms r USING(route_key) LEFT JOIN room_route_chat_ids c USING(room_id)
          WHERE h.host=?`).all(host);
        const matching=entries.filter(e=>(e.window_id??e.route_key)===windowId);
        if(!scope)return {count:entries.length,chat:matching.length===1};
        const selected=scope==='host'?entries:scope==='chat'?matching:[];
        if(!selected.length)fail('没有可重置的本宿主线路。');
        for(const {route_key:key,room_id:room} of selected){
          db.prepare('INSERT OR IGNORE INTO stopped_routes VALUES(?)').run(key);
          if(room){
            if(table('codex_group_queues'))db.prepare('DELETE FROM codex_group_queues WHERE room_id=?').run(room);
            db.prepare('DELETE FROM room_route_chat_ids WHERE room_id=?').run(room);
          } else {
            for(const name of ['room_personal_assistants','personal_route_chat_ids','personal_routes'])
              db.prepare('DELETE FROM '+name+' WHERE route_key=?').run(key);
          }
          for(const name of ['chat_routes','waiting_windows','active_windows','route_hosts'])
            db.prepare('DELETE FROM '+name+' WHERE route_key=?').run(key);
        }
        return {message:'已重置 '+selected.length+' 条线路。保留账号、群聊及工作台数据。'};
      });
    });
  }
  return {directory,file,current,attach,close,status,management,reset,routes};

}

export function stillSelected(file,directory){
  if(!file)return true;
  const db=new DatabaseSync(file,{readOnly:true});
  try {db.exec('PRAGMA busy_timeout=3000');return db.prepare('SELECT directory FROM config WHERE id=1').get()?.directory===directory;}
  finally {db.close();}
}
