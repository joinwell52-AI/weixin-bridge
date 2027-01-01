#!/usr/bin/env node
import {configureReport} from '../../core/work-reports.mjs';
import { addTaskStatus, taskStatus } from './task-status.mjs';
import { productSource } from './products.mjs';
import { notificationProfile, readNotifications } from '../../core/notifications.mjs';
import { groupBudget } from '../../core/group-policy.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { validAlias, validPort, validSecret } from '../../core/config.mjs';
import { defaultLanguage, localize, readLanguage } from '../../core/language.mjs';
import { createChannelClient } from '../../core/http.mjs';
import { openStore } from '../store.mjs';
import { mediaRoot } from '../../core/media.mjs';
import { createPageClient } from '../codeflowmu/page-client.mjs';
import { createFormApi, createFormPublisher, resolveFormLinkTtl, resolveFormRelay } from './forms.mjs';
import {mobileDesk,loginDays} from '../../core/personal-apps.mjs';
import { fileUserKey } from './file-folder-grants.mjs';
import { createRelayProbe, keepOfficialRelay, validOfficialRelayTunnel } from './relay.mjs';
import { resolveFileLimits } from './my-files.mjs';
import { dissolveWorkbenchRoom, inviteRoomMember, managePersonalAssistant, roomAssistantName } from '../../core/room-state.mjs';
import { createFormsToolCaller, formatToolResult, listFormTools } from './forms-mcp.mjs';
import { conversationTargetKey, conversationState, readConversationProfile, validConversationTarget } from './config.mjs';
import packageInfo from '../../package.json' with { type: 'json' };

let language = defaultLanguage;
const t = (chinese, english) => localize(language, chinese, english);

const readLocal = path => readFileSync(path, 'utf8').replace(/^\uFEFF/u, '');
const readConfig = () => JSON.parse(readLocal(process.env.WX_FORM_CONFIG));
function boundConversationConfig(binding, activeConversation, defaultEnv) {
  const env = binding.conversationEnv ? parseEnv(readLocal(binding.conversationEnv)) : defaultEnv;
  if (!env?.WX_CONVERSATION_CONFIG || !activeConversation) return;
  const config = JSON.parse(readLocal(env.WX_CONVERSATION_CONFIG));
  if (config.account !== binding.account ||
      (config.conversation !== activeConversation && (binding.conversationEnv || config.conversation !== undefined)) ||
      !Array.isArray(config.targets) || !config.targets.every(validConversationTarget)) return;
  return { config: { ...config, conversation: activeConversation }, env };
}
const listen = async (server, port) => {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
};
const close = server => server?.listening && new Promise(resolve => server.close(resolve));

export async function serveFormPublisher(config, secret, { signal, onReady, conversationEnv, reviewDetail, readRoomArticle, onRelayFault } = {}) {
  if (!validPort(config.publicPort) || !isAbsolute(config.directory) || !isAbsolute(config.instantPageRoot) ||
      !Array.isArray(config.bindings) || !config.bindings.length || config.bindings.length > 20) {
    throw new Error('invalid_form_configuration');
  }
  if (config.publicPort === config.apiPort ||
      new Set(config.bindings.map(item => item.account)).size !== config.bindings.length) {
    throw new Error('invalid_form_configuration');
  }
  if (config.pageDataDirectory !== undefined &&
      (typeof config.pageDataDirectory !== 'string' || !isAbsolute(config.pageDataDirectory))) {
    throw new Error('invalid_form_page_data_directory');
  }
  const relay = resolveFormRelay(config);
  const formLinkTtlSeconds = resolveFormLinkTtl(config.formLinkTtlSeconds);
  const fileLimits = resolveFileLimits(config.fileLimits);
  const tunnel = config.relayMode === 1 ? config.officialRelayTunnel : undefined;
  if (tunnel !== undefined && !validOfficialRelayTunnel(tunnel)) throw new Error('invalid_form_relay_tunnel');
  const { createPageService } = await import(pathToFileURL(join(config.instantPageRoot, 'src/service.mjs')));
  mkdirSync(config.directory, { recursive: true, mode: 0o700 });
  const dataRoot = mediaRoot(config.directory);
  const filesPath = join(dataRoot, 'files');
  mkdirSync(filesPath, { recursive: true, mode: 0o700 });
  const filesRoot = mediaRoot(filesPath);
  if (relative(filesPath, filesRoot)) throw new Error('invalid_form_files_directory');
  const lock = new DatabaseSync(join(dataRoot, 'owner.sqlite'));
  const data = [];
  let pageRoot = dataRoot;
  let pageLock, store, publisher, api;
  const relayLifetime = new AbortController();
  let relayJob;
  try {
    lock.exec('BEGIN EXCLUSIVE');
    if (config.pageDataDirectory !== undefined) {
      mkdirSync(config.pageDataDirectory, { recursive: true, mode: 0o700 });
      pageRoot = mediaRoot(config.pageDataDirectory);
      if (relative(dataRoot, pageRoot)) {
        pageLock = new DatabaseSync(join(pageRoot, 'owner.sqlite'));
        pageLock.exec('BEGIN EXCLUSIVE');
      }
    }
    store = openStore(join(config.directory, 'forms.sqlite'));
    for (const item of config.bindings) {
      if (!validAlias(item.account) || ['.', '..'].includes(item.account) ||
          typeof item.channelEnv !== 'string' || !isAbsolute(item.channelEnv) ||
          (item.conversationEnv !== undefined && (typeof item.conversationEnv !== 'string' || !isAbsolute(item.conversationEnv)))) {
        throw new Error('invalid_form_binding');
      }
      const env = parseEnv(readFileSync(item.channelEnv, 'utf8').replace(/^\uFEFF/, ''));
      if (!validPort(env.WX_MCP_PORT) || !validSecret(env.WX_MCP_TOKEN) || !isAbsolute(env.WX_MCP_DATA_DIR)) {
        throw new Error('invalid_form_binding');
      }
      const directory = join(config.directory, item.account);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const contextFile = join(directory, 'context.json');
      const identity = { principal: item.account, workspace: 'weixin-codex', task: 'mobile-forms' };
      writeFileSync(contextFile, JSON.stringify({ ...identity, actions: {}, fields: {}, facts: {}, tables: {} }), { mode: 0o600 });
      const channelDbPath = join(env.WX_MCP_DATA_DIR, 'channel.sqlite');
      const db = new DatabaseSync(channelDbPath, { readOnly: true });
      const pageCapability = randomBytes(32).toString('base64url');
      const account = db.prepare('SELECT epoch,conversation,peer FROM accounts WHERE id=? AND active=1');
      let product = {};
      try {
        product = await productSource({ directory, epoch: account.get(item.account)?.epoch, identity, root: config.instantPageRoot });
      } catch { console.error('Invalid product catalog for ' + item.account + '. Other forms remain available.'); }
      const pageService = createPageService({ directory: join(pageRoot, item.account, 'pages'), contextFile, capability: pageCapability, productCatalog: product.productCatalog });
      const events = db.prepare("SELECT id FROM events WHERE epoch=? AND token<>'' ORDER BY seq DESC LIMIT 500");
      const eventContent = db.prepare('SELECT content FROM events WHERE epoch=? AND id=?');
      const binding = {
        ...product, id: item.account, pageService, identity, db, mediaDirectory: mediaRoot(directory),
        resultDirectory: join(pageRoot, item.account, 'results'),
        channel: createChannelClient({ port: env.WX_MCP_PORT, secret: env.WX_MCP_TOKEN }),
        allows: epoch => account.get(item.account)?.epoch === epoch,
        libraryKey(epoch) {
          const row = account.get(item.account);
          return row?.epoch === epoch && row.peer ? fileUserKey(row.peer) : undefined;
        },
        loginDays(epoch){return loginDays(env.WX_MCP_DATA_DIR,db,item.account,epoch)},
        desk(epoch,reportId){return mobileDesk(env.WX_MCP_DATA_DIR,db,item.account,epoch,reportId)},
        readNotifications(epoch,through) {
          const writer=new DatabaseSync(channelDbPath);
          try { return readNotifications(writer,item.account,epoch,through); }
          finally { writer.close(); }
        },
        workbenchProfile(epoch) {
          const row = account.get(item.account);
          if (row?.epoch !== epoch) return { conversations: [] };
          const linked = boundConversationConfig(item, row.conversation, conversationEnv);
          const notifications = notificationProfile(db,item.account,epoch);
          const profile = linked ? readConversationProfile(linked.config, linked.env, language) : { conversations: [] };
          const hasPreferences = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_preferences'").get();
          const preferredName = profile.preferredName ?? (hasPreferences
            ? db.prepare('SELECT preferred_name FROM chat_preferences WHERE epoch=?').get(epoch)?.preferred_name : undefined);
          const hasWindows = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='waiting_windows'").get();
          const hasChatRoutes = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_routes'").get();
          const hasActiveWindows = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='active_windows'").get();
          const hasRooms = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rooms'").get();
          const hasRoomMembers = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_members'").get();
          const hasRoomAssistants = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_assistants'").get();
          const hasPersonalAssistants = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_personal_assistants'").get();
          const hasReports=hasPersonalAssistants && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='report_grants'").get();
          const personalAiRoutes = hasPersonalAssistants ? db.prepare(`SELECT c.route_key AS id,
            COALESCE((SELECT r.label FROM chat_routes r WHERE r.epoch=? AND r.route_key=c.route_key
              ORDER BY last_seen_at DESC LIMIT 1),c.route_key) AS label
            FROM personal_route_chat_ids c JOIN personal_routes p ON p.route_key=c.route_key AND p.account_id=c.account_id
            WHERE c.account_id=? ORDER BY label LIMIT 30`).all(epoch, item.account) : [];
          const hasPersonalRoutes = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='personal_routes'").get();
          const now = Date.now();
          const waitingWindows = hasWindows
            ? db.prepare('SELECT label FROM waiting_windows WHERE epoch=? AND expires_at>? ORDER BY label LIMIT 20').all(epoch, now)
            : [];
          const allAccounts = db.prepare('SELECT id, epoch, conversation FROM accounts WHERE active=1 ORDER BY id').all();
          const members = allAccounts.map(acc => {
            const nick = hasPreferences
              ? db.prepare('SELECT preferred_name FROM chat_preferences WHERE epoch=?').get(acc.epoch)?.preferred_name
              : undefined;
            const cur = hasActiveWindows
              ? db.prepare('SELECT route_key, label FROM active_windows WHERE epoch=?').get(acc.epoch)
              : undefined;
            const activated = Boolean(db.prepare("SELECT 1 FROM events WHERE epoch=? AND token<>'' LIMIT 1").get(acc.epoch));
            return {
              account_id: acc.id,
              name: nick || acc.id,
              ...(nick && { preferred_name: nick }),
              ...(cur && { active_route: cur.route_key, active_label: cur.label }),
              activated
            };
          });
          const memberNameById = new Map(members.map(m => [m.account_id, m.name]));
          const hasProgress=db.prepare("SELECT 1 FROM sqlite_master WHERE name='group_progress'").get();
          const hasQueue=db.prepare("SELECT 1 FROM sqlite_master WHERE name='codex_queue_routes'").get();
          const rooms = (hasRooms && hasRoomMembers)
            ? db.prepare(`SELECT r.* FROM rooms r JOIN room_members m ON m.room_id=r.room_id
                WHERE m.account_id=? ORDER BY r.updated_at DESC,r.name LIMIT 30`).all(item.account).map(rm => {
              const rms = db.prepare('SELECT account_id, role FROM room_members WHERE room_id=? ORDER BY joined_at').all(rm.room_id);
              return {
                room_id: rm.room_id,
                ...(hasProgress && {
                  progress:JSON.parse(db.prepare('SELECT data FROM group_progress g JOIN room_members m USING(room_id) WHERE g.room_id=? AND m.account_id=? AND m.joined_at<=g.started').get(rm.room_id,item.account)?.data??'null'),
                  budget:groupBudget(db,epoch,db.prepare("SELECT id FROM events WHERE epoch=? AND token<>'' ORDER BY seq DESC LIMIT 1").get(epoch)?.id),
                  pending:db.prepare("SELECT count(*) n FROM deliveries d JOIN room_reply_deliveries r USING(delivery_id) WHERE d.epoch=? AND r.room_id=? AND d.state='queued'").get(epoch,rm.room_id).n
                }),
                route_key: rm.route_key,
                name: rm.name,
                owner_account_id: rm.owner_account_id,
                assistants: hasRoomAssistants
                  ? db.prepare('SELECT name FROM room_assistants WHERE room_id=? ORDER BY name').all(rm.room_id).map(a => a.name) : [],
                personal_assistants: hasPersonalAssistants ? db.prepare(`SELECT authorization_id,name,account_id,approved
                  FROM room_personal_assistants WHERE room_id=? AND (approved=1 OR account_id=? OR ?=1) ORDER BY name`)
                  .all(rm.room_id, item.account, Number(rm.owner_account_id === item.account)).map(a=>({...a,...(a.account_id===item.account&&{
                    route:db.prepare('SELECT route_key FROM room_personal_assistants WHERE authorization_id=?').get(a.authorization_id)?.route_key,
                    reporting:hasReports?db.prepare('SELECT review,files,daily FROM report_grants WHERE auth=? AND epoch=?').get(a.authorization_id,epoch)??null:null
                  }),queued:!!(hasQueue && db.prepare('SELECT 1 FROM codex_queue_routes q JOIN room_personal_assistants p USING(account_id,route_key) WHERE p.authorization_id=?').get(a.authorization_id))})) : [],
                is_owner: rm.owner_account_id === item.account,
                is_member: rms.some(m => m.account_id === item.account),
                members: rms.map(m => ({ account_id: m.account_id, name: memberNameById.get(m.account_id) ?? m.account_id, role: m.role, activated:members.find(a=>a.account_id===m.account_id)?.activated }))
              };
            })
            : [];
          if (!linked && hasChatRoutes) {
            const retained = db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='registered_chat_routes'").get();
            const routes = db.prepare(retained
              ? 'SELECT route_key,label,MAX(last_seen_at) AS last_seen_at, MAX(expires_at) AS until FROM registered_chat_routes WHERE epoch=? AND (expires_at>? OR retained) GROUP BY route_key ORDER BY label,route_key LIMIT 20'
              : 'SELECT route_key, label, MAX(last_seen_at) AS last_seen_at FROM chat_routes WHERE epoch=? AND expires_at>? GROUP BY route_key ORDER BY label, route_key LIMIT 20'
            ).all(epoch, now).filter(({ label }) => !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(label));
            const joinedRooms = rooms.filter(r => r.is_member);
            const roomKeys = new Set(joinedRooms.map(r => r.route_key));
            const merged = [
              ...joinedRooms.map(r => ({
                route_key: r.route_key,
                label: r.name + (language === 'en' ? ` (Group chat · ${r.members.length})` : `（群聊·${r.members.length}人）`),
                last_seen_at: now
              })),
              ...routes.filter(r => !r.route_key.startsWith('room:') && !roomKeys.has(r.route_key) &&
                (!hasPersonalRoutes || db.prepare('SELECT 1 FROM personal_routes WHERE route_key=? AND account_id=?').get(r.route_key, item.account)))
            ];
            const activeRow = hasActiveWindows
              ? db.prepare('SELECT route_key FROM active_windows WHERE epoch=?').get(epoch) : undefined;
            const activeKey = merged.some(r => r.route_key === activeRow?.route_key)
              ? activeRow.route_key
              : merged.filter(r => !r.route_key.startsWith('room:') && !(r.until <= now))
                .sort((a, b) => b.last_seen_at - a.last_seen_at)[0]?.route_key;
            const conversations = merged.map(({ route_key, label, until }) => ({
              name: route_key, label: until <= now ? label + (language === 'en' ? ' (offline)' : '（离线）') : label,
              selected: route_key === activeKey, listening: !(until <= now)
            }));
            if (hasQueue || hasWindows) {
              try { addTaskStatus(db,item.account,epoch,conversations,reviewDetail,now); }
              catch { /* Missing source must not break the rest of the workspace. */ }
            }
            return { ...profile, notifications, conversations, ...(preferredName && { preferredName }), waitingWindows,
              selfAccount: item.account, members, rooms, personalAiRoutes, canSelect: conversations.length > 0 };
          }
          if (linked) for (const chat of profile.conversations) {
            const target = linked.config.targets.find(t => t.name === chat.name);
            if (target && ['codex','codex-queue'].includes(target.kind))
              chat.taskStatus = taskStatus(item.account,epoch,conversationTargetKey(target));
          }
          return { ...profile, notifications, ...(preferredName && { preferredName }), waitingWindows,
            selfAccount: item.account, members, rooms, personalAiRoutes,
            canSelect: Boolean(linked && existsSync(conversationState(linked.config, linked.env).stateFile)) };
        },
        selectConversation(epoch, name) {
          const row = account.get(item.account);
          if (row?.epoch !== epoch) return false;
          const linked = boundConversationConfig(item, row.conversation, conversationEnv);
          if (linked) {
            if (!linked.config.targets.some(target => target.name === name)) return false;
            const { scope, stateFile } = conversationState(linked.config, linked.env);
            if (!existsSync(stateFile)) return false;
            const navigation = openStore(stateFile);
            try { navigation.put(scope, 'context', 'active', { name }); }
            finally { navigation.close(); }
            return true;
          }
          const hasChatRoutes = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_routes'").get();
          const hasActiveWindows = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='active_windows'").get();
          const hasRooms = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rooms'").get();
          const hasRoomMembers = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_members'").get();
          if (!hasActiveWindows) return false;
          let targetLabel;
          if (hasChatRoutes && !name.startsWith('room:')) {
            const hasPersonalRoutes = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='personal_routes'").get();
            if (hasPersonalRoutes && !db.prepare('SELECT 1 FROM personal_routes WHERE route_key=? AND account_id=?').get(name, item.account)) return false;
            const retained = db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='registered_chat_routes'").get();
            const route = db.prepare(retained
              ? 'SELECT route_key,label FROM registered_chat_routes WHERE epoch=? AND route_key=? AND (expires_at>? OR retained) ORDER BY last_seen_at DESC LIMIT 1'
              : 'SELECT route_key, label FROM chat_routes WHERE epoch=? AND route_key=? AND expires_at>? ORDER BY last_seen_at DESC LIMIT 1'
            ).get(epoch, name, Date.now());
            if (route) targetLabel = route.label;
          }
          if (!targetLabel && hasRooms && hasRoomMembers) {
            const room = db.prepare(
              'SELECT r.room_id, r.name FROM rooms r JOIN room_members m ON m.room_id=r.room_id WHERE r.route_key=? AND m.account_id=?'
            ).get(name, item.account);
            if (room) {
              const cnt = db.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_id=?').get(room.room_id)?.c ?? 1;
              targetLabel = room.name + (language === 'en' ? ` (Group chat · ${cnt})` : `（群聊·${cnt}人）`);
            }
          }
          if (!targetLabel) return false;
          const writer = new DatabaseSync(channelDbPath);
          try {
            writer.prepare(`INSERT INTO active_windows VALUES (?,?,?,?)
              ON CONFLICT(epoch) DO UPDATE SET route_key=excluded.route_key, label=excluded.label, updated_at=excluded.updated_at`)
              .run(epoch, name, targetLabel, Date.now());
          } finally { writer.close(); }
          return true;
        },
        manageRoom(epoch, payload) {
          const row = account.get(item.account);
          if (row?.epoch !== epoch || !payload || typeof payload !== 'object') return { ok: false, code: 'invalid_arguments' };
          const hasRooms = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rooms'").get();
          if (!hasRooms) return { ok: false, code: 'rooms_unavailable' };
          const now = Date.now();
          const cleanName = value => typeof value === 'string' && value.trim() && value.trim().length <= 60 &&
            !/[<>\x00-\x1f\x7f]/u.test(value) && !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(value) ? value.trim() : undefined;
          const writer = new DatabaseSync(channelDbPath);
          try {
            const room = typeof payload.room_id === 'string'
              ? writer.prepare('SELECT * FROM rooms WHERE room_id=?').get(payload.room_id) : undefined;
            if (!room) return { ok: false, code: 'room_not_found' };
            const member = writer.prepare('SELECT 1 FROM room_members WHERE room_id=? AND account_id=?');
            if (!member.get(room.room_id, item.account)) return { ok: false, code: 'room_not_found' };
            if(payload.action==='configure_report')return configureReport(writer,room,{id:item.account,epoch},payload);
            if (['register_personal_assistant', 'approve_personal_assistant', 'remove_personal_assistant'].includes(payload.action)) {
              return managePersonalAssistant(writer, room, { id: item.account, epoch }, payload);
            }
            if (payload.action === 'remind') {
              const targetId = typeof payload.account_id === 'string' && validAlias(payload.account_id) ? payload.account_id : undefined;
              const targetAcc = targetId && writer.prepare('SELECT * FROM accounts WHERE id=? AND active=1').get(targetId);
              if (!targetAcc) return { ok: false, code: 'member_not_found' };
              if (!member.get(room.room_id, targetId)) return { ok: false, code: 'member_not_found' };
              const lastEvt = writer.prepare("SELECT id FROM events WHERE epoch=? AND token<>'' ORDER BY seq DESC LIMIT 1").get(targetAcc.epoch);
              if (!lastEvt) return { ok: false, code: 'member_not_activated' };
              const senderNick = writer.prepare('SELECT preferred_name FROM chat_preferences WHERE epoch=?').get(epoch)?.preferred_name || item.account;
              const msg = language === 'en'
                ? `[${senderNick}] reminded you to join room “${room.name}”. Send “/sessions” then “select <n>” to enter.`
                : `[${senderNick}] 在群聊「${room.name}」喊你，回复「线路」再「选 序号」即可进入。`;
              writer.prepare('INSERT INTO deliveries VALUES (?,?,?,?,?,?,?,?,?,NULL)').run(
                randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'),
                targetAcc.id, targetAcc.conversation, targetAcc.epoch, '$binding',
                'room-remind-' + now + '-' + targetAcc.id, JSON.stringify({ type: 'text', text: msg }), lastEvt.id, 'queued'
              );
              return { ok: true };
            }
            if (room.owner_account_id !== item.account) return { ok: false, code: 'owner_required' };
            if (payload.action === 'dissolve') {
              writer.exec('BEGIN IMMEDIATE');
              try {
                const result = dissolveWorkbenchRoom(writer, room, { id: item.account, epoch }, payload.confirmation);
                writer.exec('COMMIT');
                return result;
              } catch (err) { writer.exec('ROLLBACK'); throw err; }
            }
            if (payload.action === 'update') {
              writer.exec('BEGIN IMMEDIATE');
              try {
                const nextName = payload.name !== undefined ? cleanName(payload.name) : room.name;
                if (!nextName) { writer.exec('ROLLBACK'); return { ok: false, code: 'invalid_room_name' }; }
                if (payload.assistants !== undefined) {
                  const names = payload.assistants;
                  if (!Array.isArray(names) || names.length > 8 || names.some(name => typeof name !== 'string' ||
                    !roomAssistantName.test(name) || ['小桥', 'xiaoqiao'].includes(name.toLowerCase())) ||
                    new Set(names.map(name => name.toLowerCase())).size !== names.length) {
                    writer.exec('ROLLBACK');
                    return { ok: false, code: 'invalid_room_assistants' };
                  }
                  const taken = writer.prepare('SELECT 1 FROM room_personal_assistants WHERE room_id=? AND name=?');
                  if (names.some(name => taken.get(room.room_id, name))) {
                    writer.exec('ROLLBACK');
                    return { ok: false, code: 'room_assistant_name_in_use' };
                  }
                  writer.prepare('DELETE FROM room_assistants WHERE room_id=?').run(room.room_id);
                  const add = writer.prepare('INSERT INTO room_assistants VALUES (?,?)');
                  for (const name of names) add.run(room.room_id, name);
                }
                writer.prepare("UPDATE rooms SET name=?, ai_mode='mention', updated_at=? WHERE room_id=?").run(nextName, now, room.room_id);
                if (typeof payload.add_member === 'string' && validAlias(payload.add_member)) {
                  const target = writer.prepare('SELECT * FROM accounts WHERE id=? AND active=1').get(payload.add_member);
                  if (target) inviteRoomMember(writer, room, target, language, now);
                }
                if (typeof payload.remove_member === 'string' && payload.remove_member !== room.owner_account_id) {
                  writer.prepare('DELETE FROM room_members WHERE room_id=? AND account_id=?').run(room.room_id, payload.remove_member);
                  writer.prepare('DELETE FROM room_invites WHERE room_id=? AND account_id=?').run(room.room_id, payload.remove_member);
                  writer.prepare('DELETE FROM room_personal_assistants WHERE room_id=? AND account_id=?').run(room.room_id, payload.remove_member);
                }
                const cnt = writer.prepare('SELECT COUNT(*) AS c FROM room_members WHERE room_id=?').get(room.room_id)?.c ?? 1;
                const label = nextName + (language === 'en' ? ` (Group chat · ${cnt})` : `（群聊·${cnt}人）`);
                writer.prepare('UPDATE active_windows SET label=?, updated_at=? WHERE route_key=?').run(label, now, room.route_key);
                writer.exec('COMMIT');
                return { ok: true };
              } catch (err) { writer.exec('ROLLBACK'); throw err; }
            }
            return { ok: false, code: 'unknown_action' };
          } finally { writer.close(); }
        },
        find(marker) {
          const row = account.get(item.account);
          if (!row) return [];
          return events.all(row.epoch).filter(({ id }) => createHash('sha256').update(id).digest('hex').slice(0,12) === marker)
            .map(({ id }) => {
              const content = JSON.parse(eventContent.get(row.epoch, id).content);
              return { ...row, id, text: content.text, attachments: content.attachments,
                group: Boolean(content.room_id || content.delegated_room || content.route_key?.startsWith('room:')) };
            });
        },
        readPackageRecords(packageId) {
          const contextsDir = join(pageRoot, item.account, 'pages', 'contexts');
          if (!existsSync(contextsDir)) return [];
          const records = [];
          for (const ctx of readdirSync(contextsDir)) {
            const recDir = join(contextsDir, ctx, 'work-packages', packageId, 'records');
            if (!existsSync(recDir)) continue;
            for (const entry of readdirSync(recDir)) {
              const file = join(recDir, entry, 'record.json');
              if (!existsSync(file)) continue;
              try { records.push(JSON.parse(readFileSync(file, 'utf8'))); } catch { /* Ignore unreadable record. */ }
            }
          }
          return records.sort((a, b) => String(b.submitted_at ?? '').localeCompare(String(a.submitted_at ?? '')));
        }
      };
      data.push(binding);
      binding.pages = createPageClient({
        entry: join(config.instantPageRoot, 'bin/mcp.mjs'), port: String(await pageService.listen()), capability: pageCapability
      });
    }
    const relayProbe=createRelayProbe();
    publisher = createFormPublisher({ reviewDetail, readRoomArticle, ...relay, secret, store, bindings: data, language, filesRoot,
      fileLimits, formLinkTtlSeconds, relayProbe,
      pdfDirectory: mediaRoot(config.directory), reportExportError: () => console.error(t('微信桥核对表副本写入失败。',
        'Weixin Bridge could not write a copy of the review form.')) });
    api = createFormApi({ publish: publisher.publish, publishFile: publisher.publishFile, openMyFiles: publisher.openMyFiles,
      openWorkbench: publisher.openWorkbench, saveMyFile: publisher.saveMyFile, readResult: publisher.readResult, secret });
    await listen(publisher.browser, config.publicPort);
    await listen(api, config.apiPort);
    if (tunnel) {
      relayJob = keepOfficialRelay(tunnel, config.publicPort, relayLifetime.signal, {
        onFault:onRelayFault,
        report:issue=>console.error(JSON.stringify({time:new Date().toISOString(),event:'ssh_relay_disconnected',pid:process.pid,...issue}))
      }).catch(()=>{
        console.error('ssh_relay_worker_failed');
        onRelayFault?.({reason:'ssh_relay_worker_failed'});
      });
    }
    console.log(t('微信桥表单发布服务已就绪。', 'The Weixin Bridge form service is ready.'));
    onReady?.(formLinkTtlSeconds, publisher.saveOutput, tunnel ? ()=>relayProbe.ensure(relay.origin) : undefined, publisher.readOutput);
    if (signal) {
      try { await once(signal, 'abort', { signal }); }
      catch (error) { if (!signal.aborted) throw error; }
    } else await new Promise(resolve => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  } finally {
    relayLifetime.abort();
    await relayJob;
    await Promise.all([close(api), close(publisher?.browser)]);
    await publisher?.idle();
    for (const { db, pageService } of data) {
      await pageService.close().catch(() => {});
      db.close();
    }
    store?.close();
    pageLock?.close();
    lock.close();
  }
}

async function stdio(config, secret) {
  const server = new Server({ name: 'weixin-forms', version: packageInfo.version }, { capabilities: { tools: {} } });
  const tools = listFormTools(language);
  const callForm = createFormsToolCaller({ apiPort: config.apiPort, secret, language });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const { result, isError } = await callForm(params.name, params.arguments ?? {});
    return formatToolResult(result, isError);
  });
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) try {
  language = readLanguage();
  const config = readConfig();
  const secret = process.env.WX_FORM_CAPABILITY;
  if (!validPort(config.apiPort) || !validSecret(secret)) throw new Error('invalid_form_configuration');
  if (process.argv[2] === 'serve') await serveFormPublisher(config, secret);
  else await stdio(config, secret);
} catch (err) {
  const code = /^(?:invalid_form_[a-z_]+|EADDRINUSE)$/u.test(err?.message ?? '') ? err.message : 'startup_failed';
  console.error(t('微信桥表单服务启动失败：', 'The Weixin Bridge form service could not start: ') + code);
  process.exitCode = 1;
}
