import { localize } from './language.mjs';

export const workbenchCommand = /^(?:(?:打开)?(?:微信桥|我的)?工作台(?:呢|在哪(?:里)?)?|\/workbench|open workspace)[？?。！.!]?$/iu;
export const welcomeCommand = /^(?:(?:发(?:一下|一次)?\s*)?欢迎语(?:呢)?|\/welcome)[？?。！.!]?$/iu;
export const helpCommand = /^(?:帮助|使用说明|微信桥(?:帮助|(?:使用)?说明)|\/help)[？?。！.!]?$/iu;
export const sessionsCommand = /^(?:会话列表|(?:我的)?对话列表|(?:我的)?线路(?:列表|呢|在哪(?:里)?)?|\/sessions)[？?。！.!]?$/iu;
export const myFilesCommand = /^(?:(?:打开)?我的文件|\/files|my files)[？?。！.!]?$/iu;

export function preferredNameCommand(text) {
  const name = (/^(?:请?叫我|我叫|称呼)\s*(.+)$/u.exec(text) ?? /^(?:please )?call me\s+(.+)$/iu.exec(text))?.[1]
    ?.trim().replace(/[！!。？?]+$/u, '').trim();
  return name && /^[\p{L}\p{M}\p{N} ·.'-]{1,24}$/u.test(name) && !/\bwww\./iu.test(name) ? name : undefined;
}

export function selectSessionCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim().replace(/[！!。？?]+$/u, '').trim();
  const num = /^(?:(?:我选|选择|选|切换到|切到|切换|线路)\s*([1-9]\d*)|(?:\/?select|\/?switch(?:\s+to)?)\s+([1-9]\d*))$/iu.exec(trimmed);
  if (num) {
    const index = Number(num[1] ?? num[2]);
    if (Number.isSafeInteger(index) && index >= 1 && index <= 100) return { index };
  }
  const named = /^(?:(?:切换到|切到|切换线路到|切换)\s+(.+)|(?:\/?select|\/?switch(?:\s+to)?)\s+(.+))$/iu.exec(trimmed);
  const query = (named?.[1] ?? named?.[2])?.trim();
  if (query && query.length <= 80 && !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(query)) return { query };
}

export function disconnectSessionCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim().replace(/[！!。？?]+$/u, '').trim();
  const num = /^(?:(?:停掉|停止|断开|关闭|移除|删除)(?:线路)?\s*([1-9]\d*)|(?:\/?stop|\/?disconnect|\/?close)\s+([1-9]\d*))$/iu.exec(trimmed);
  if (num) {
    const index = Number(num[1] ?? num[2]);
    if (Number.isSafeInteger(index) && index >= 1 && index <= 100) return { index };
  }
  const named = /^(?:(?:停掉|停止|断开|关闭|移除|删除)(?:线路)?\s+(.+)|(?:\/?stop|\/?disconnect|\/?close)\s+(.+))$/iu.exec(trimmed);
  const query = (named?.[1] ?? named?.[2])?.trim();
  if (query && query.length <= 80 && !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(query)) return { query };
}

const safeRoomArg = value => {
  const cleaned = value?.trim().replace(/[！!。？?]+$/u, '').trim();
  return cleaned && cleaned.length <= 60 && !/[<>\x00-\x1f\x7f]/u.test(cleaned) &&
    !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(cleaned) ? cleaned : undefined;
};

export function createRoomCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim().replace(/[！!。？?]+$/u, '').trim();
  if (/^(?:建房|创建房间|\/room\s+create)$/iu.test(trimmed)) return { name: undefined };
  const m = /^(?:(?:建房|创建房间)\s*(.+)|\/room\s+create\s+(.+))$/iu.exec(trimmed);
  const name = safeRoomArg(m?.[1] ?? m?.[2]);
  return name ? { name } : undefined;
}

export function inviteMemberCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim();
  const m = /^(?:拉人\s*(.+)|\/invite\s+(.+))$/iu.exec(trimmed);
  const target = safeRoomArg(m?.[1] ?? m?.[2]);
  return target ? { target } : undefined;
}

export function joinRoomCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim();
  const m = /^(?:(?:进房|加入房间)\s*(.+)|\/join\s+(.+))$/iu.exec(trimmed);
  const name = safeRoomArg(m?.[1] ?? m?.[2]);
  return name ? { name } : undefined;
}

export const leaveRoomCommand = /^(?:退房|退出房间|\/leave)[？?。！.!]?$/iu;
export const dissolveRoomCommand = /^(?:解散房间|\/dissolve)[？?。！.!]?$/iu;
export const membersCommand = /^(?:成员(?:列表)?|\/members)[？?。！.!]?$/iu;

export function renameRoomCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim();
  const m = /^(?:(?:改房名|修改房名)\s*(.+)|\/rename\s+(.+))$/iu.exec(trimmed);
  const name = safeRoomArg(m?.[1] ?? m?.[2]);
  return name ? { name } : undefined;
}

export function aiMentioned(text) {
  return typeof text === 'string' && /(?:^|\s)@(?:小桥|xiaoqiao)(?:$|\s|[,，。:：!！?？])/iu.test(text);
}

export function chatCommand(text) {
  if (typeof text !== 'string') return;
  text = text.trim();
  if (workbenchCommand.test(text)) return 'workbench';
  if (myFilesCommand.test(text)) return 'files';
  if (welcomeCommand.test(text)) return 'welcome';
  if (helpCommand.test(text)) return 'help';
  if (sessionsCommand.test(text)) return 'sessions';
  if (membersCommand.test(text)) return 'members';
  if (leaveRoomCommand.test(text)) return 'leave_room';
  if (dissolveRoomCommand.test(text)) return 'dissolve_room';
  if (createRoomCommand(text)) return 'create_room';
  if (inviteMemberCommand(text)) return 'invite_member';
  if (joinRoomCommand(text)) return 'join_room';
  if (renameRoomCommand(text)) return 'rename_room';
  if (selectSessionCommand(text)) return 'select_session';
  if (disconnectSessionCommand(text)) return 'disconnect_session';
  if (preferredNameCommand(text)) return 'preferred_name';
}

export function namePrompt(language) {
  return localize(language, '我该怎么称呼你？可以回复「叫我小林」。', 'What should I call you? You can reply “Call me Alex”.');
}

export function remarkTip(language) {
  return localize(language, '想给我换个备注名，可以点这条微信会话右上角的设置，再点「…」里的「备注名」。',
    'To give me a different display name, open this chat’s settings in WeChat and edit my remark name.');
}
