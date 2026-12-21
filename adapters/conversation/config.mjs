import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { defaultLanguage, localize } from '../../core/language.mjs';
import { openStore } from '../store.mjs';

const localKinds = new Set(['codex', 'codex-queue', 'cursor', 'acp']);
const absolute = value => typeof value === 'string' && !value.includes('\0') && isAbsolute(value);
const session = value => typeof value === 'string' && /^[^\s\x00-\x1f\x7f]{1,512}$/u.test(value);
export const validConversationName = value => typeof value === 'string' &&
  /^[\p{L}\p{N} _·.-]{1,60}$/u.test(value) && value === value.trim();

export const conversationScope = (account, conversation) =>
  createHash('sha256').update(JSON.stringify([account, conversation])).digest('hex');

export function conversationState({ account, conversation }, env = process.env) {
  const scope = conversationScope(account, conversation);
  const directory = resolve(env.WX_CONVERSATION_DATA_DIR ||
    join(env.LOCALAPPDATA || homedir(), 'Weixin-Bridge-Conversations', scope));
  return { scope, directory, stateFile: join(directory, 'conversation.sqlite') };
}

const hostNames = new Map([['codex', 'codex'], ['codex-queue', 'codex'], ['cursor', 'cursor'], ['acp', 'ACP'], ['http-session-events', 'HTTP']]);

export const conversationTargetKey = target => createHash('sha256')
  .update(JSON.stringify(target.kind === 'http-session-events'
    ? [target.kind, new URL(target.endpoint).href.replace(/\/$/u, ''), target.sessionId]
    : target.kind === 'current-window' ? [target.kind, target.sessionId, target.tokenEnv]
    : [target.kind, target.command, target.args ?? [], target.workspace, target.sessionId])).digest('hex');

export const windowQueueKey = target => 'window:' + conversationTargetKey(target);
export const isCurrentWindowListening = (store, scope, target) =>
  (store?.get(scope, 'window_presence', windowQueueKey(target)) ?? 0) >= Date.now() - 45_000;

export const conversationModelPattern = '^[A-Za-z0-9](?:[A-Za-z0-9._/ -]{0,98}[A-Za-z0-9._/-])?$';
const conversationModel = new RegExp(conversationModelPattern, 'u');
export const confirmedConversationModel = value => typeof value === 'string' && conversationModel.test(value) &&
  !/[\r\n]|\bwww\./iu.test(value) ? value : undefined;

export function conversationLabel(target, { assistantName, showHost, model, language = defaultLanguage } = {}) {
  const hostName = target.hostName ?? hostNames.get(target.kind);
  const host = showHost && assistantName && hostName ? hostName + '·' : '';
  const name = target.name ? localize(language, '对话 ', 'Chat ') + target.name : '';
  const title = assistantName ? [assistantName, name].filter(Boolean).join(' · ') : target.name;
  return '【' + host + title + (model ? ' · ' + model : '') + '】';
}

export function readConversationProfile(config, env = process.env, language = defaultLanguage) {
  const { scope, stateFile } = conversationState(config, env);
  const store = existsSync(stateFile) ? openStore(stateFile, { readOnly: true }) : undefined;
  try {
    const selected = store?.get(scope, 'context', 'active')?.name ?? config.initialTarget;
    const preferredName = store?.get(scope, 'context', 'preferred_name');
    return {
      ...(typeof preferredName === 'string' && preferredName.length <= 24 && { preferredName }),
      conversations: config.targets.map(target => {
        const { name, kind } = target;
        const model = config.showModel
          ? confirmedConversationModel(store?.get(scope, 'target_model', conversationTargetKey(target))) ??
            localize(language, '模型未确认', 'Model unconfirmed')
          : undefined;
        return { name, kind, selected: name === selected, label: conversationLabel(target, { ...config, language, model }),
          ...(kind === 'current-window' && { listening: isCurrentWindowListening(store, scope, target) }) };
      }) };
  } finally { store?.close(); }
}

function validHttpTarget(target) {
  const url = typeof target.endpoint === 'string' && target.endpoint.length <= 2048 ? URL.parse(target.endpoint) : undefined;
  return Boolean(url && !url.username && !url.password && !url.search && !url.hash &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) &&
    (target.hostManagesSessions === undefined || (typeof target.hostManagesSessions === 'boolean' &&
      (!target.hostManagesSessions || (url.protocol === 'http:' && ['127.0.0.1','[::1]','localhost'].includes(url.hostname))))) &&
    /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/u.test(target.sessionId) &&
    typeof target.tokenEnv === 'string' && /^WX_CONVERSATION_HTTP_[A-Z0-9_]+$/u.test(target.tokenEnv));
}

export function validConversationTarget(target) {
  if (!target || !validConversationName(target.name) || !session(target.sessionId) ||
      (target.hostName !== undefined && (!validConversationName(target.hostName) || /\bwww\./iu.test(target.hostName)))) return false;
  if(target.wechatApprovals!==undefined&&(!['acp','cursor','codex'].includes(target.kind)||
    typeof target.wechatApprovals!=='boolean'))return false;
  if (target.kind === 'http-session-events') return validHttpTarget(target);
  if (target.kind === 'current-window') {
    return /^[A-Za-z0-9_-]{1,128}$/u.test(target.sessionId) &&
      typeof target.tokenEnv === 'string' && /^WX_CONVERSATION_WINDOW_[A-Z0-9_]+$/u.test(target.tokenEnv);
  }
  return localKinds.has(target.kind) && absolute(target.command) && absolute(target.workspace) &&
    (target.args === undefined || (Array.isArray(target.args) && target.args.every(arg =>
      typeof arg === 'string' && !arg.includes('\0'))));
}

export function uniqueWindowTargets(targets) {
  const windows = targets.filter(target => target.kind === 'current-window');
  return new Set(windows.map(target => target.sessionId)).size === windows.length &&
    new Set(windows.map(target => target.tokenEnv)).size === windows.length;
}
