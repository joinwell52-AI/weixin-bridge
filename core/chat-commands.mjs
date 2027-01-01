import { localize } from './language.mjs';

export const noticesCommand = /^(?:(?:打开)?我的通知|\/notifications|my notifications)[？?。！.!]?$/iu;
const homeCommand = /^(?:(?:打开)?(?:微信桥|我的)?工作台(?:呢|在哪(?:里)?)?|\/workbench|open workspace)[？?。！.!]?$/iu;
export const workbenchCommand = { test: text => homeCommand.test(text) || noticesCommand.test(text) };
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
  const num = /^(?:(?:我选|选择|选|切换线路到|切换到|切到|切换|线路)\s*(\d+)|(?:\/?select|\/?switch(?:\s+to)?)\s+(\d+))$/iu.exec(trimmed);
  if (num) {
    const index = Number(num[1] ?? num[2]);
    return { index: Number.isSafeInteger(index) && index <= 100 ? index : 0 };
  }
  const named = /^(?:(?:切换到|切到|切换线路到|切换)\s+(.+)|(?:\/?select|\/?switch(?:\s+to)?)\s+(.+))$/iu.exec(trimmed);
  const query = (named?.[1] ?? named?.[2])?.trim();
  if (query && query.length <= 80 && !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(query)) return { query };
}

export function disconnectSessionCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim().replace(/[！!。？?]+$/u, '').trim();
  const num = /^(?:(?:停掉|停止|断开|关闭|移除|删除)(?:线路)?\s*(\d+)|(?:\/?stop|\/?disconnect|\/?close)\s+(\d+))$/iu.exec(trimmed);
  if (num) {
    const index = Number(num[1] ?? num[2]);
    return { index: Number.isSafeInteger(index) && index <= 100 ? index : 0 };
  }
  const named = /^(?:(?:停掉|停止|断开|关闭|移除|删除)(?:线路)?\s+(.+)|(?:\/?stop|\/?disconnect|\/?close)\s+(.+))$/iu.exec(trimmed);
  const query = (named?.[1] ?? named?.[2])?.trim();
  if (query && query.length <= 80 && !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(query)) return { query };
}

export const validGroupName = value => {
  const cleaned = typeof value === 'string' && value.trim().replace(/[！!。？?]+$/u, '').trim();
  return cleaned && cleaned.length <= 60 && !/[<>\x00-\x1f\x7f]/u.test(cleaned) &&
    !/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)/iu.test(cleaned) ? cleaned : undefined;
};
const safeRoomArg = validGroupName;

export function createRoomCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim().replace(/[！!。？?]+$/u, '').trim();
  if (/^(?:建群|新建群聊|创建群聊|建房|创建房间|\/(?:group|room)\s+create)$/iu.test(trimmed)) return { name: undefined };
  const m = /^(?:(?:建群|新建群聊|创建群聊|建房|创建房间)\s*(.+)|\/(?:group|room)\s+create\s+(.+))$/iu.exec(trimmed);
  const name = safeRoomArg(m?.[1] ?? m?.[2]);
  return name ? { name } : undefined;
}

export function inviteMemberCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim();
  const m = /^(?:(?:拉人|邀请入群)\s*(.+)|\/(?:group\s+)?invite\s+(.+))$/iu.exec(trimmed);
  const target = safeRoomArg(m?.[1] ?? m?.[2]);
  return target ? { target } : undefined;
}

export function joinRoomCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim();
  const m = /^(?:(?:加群|进群|加入群聊|进房|加入房间)\s*(.+)|\/(?:group\s+)?join\s+(.+))$/iu.exec(trimmed);
  const name = safeRoomArg(m?.[1] ?? m?.[2]);
  return name ? { name } : undefined;
}

export const leaveRoomCommand = /^(?:退群|退出群聊|退房|退出房间|\/(?:group\s+)?leave)[？?。！.!]?$/iu;
export const dissolveRoomCommand = /^(?:解散群聊|解散房间|\/(?:(?:group|room)\s+)?dissolve)[？?。！.!]?$/iu;
export const confirmDissolveCommand = /^(?:确认解散|\/(?:(?:group|room)\s+)?dissolve\s+confirm)[？?。！.!]?$/iu;
export const membersCommand = /^(?:(?:群)?成员(?:列表)?|\/(?:group\s+)?members)[？?。！.!]?$/iu;
export const groupHelpCommand = /^(?:群聊帮助|群(?:聊)?(?:有(?:哪些|什么)(?:命令|指令)|(?:命令|指令)(?:有?哪些|是什么|有哪些呢)?)|\/group(?:\s+help)?)[？?。！.!]?$/iu;

export function renameRoomCommand(text) {
  if (typeof text !== 'string') return;
  const trimmed = text.trim();
  const m = /^(?:(?:改群名|修改群名|改房名|修改房名)\s*(.+)|\/(?:(?:group|room)\s+)?rename\s+(.+))$/iu.exec(trimmed);
  const name = safeRoomArg(m?.[1] ?? m?.[2]);
  return name ? { name } : undefined;
}

export function collaborationQuestion(text) {
  if (typeof text !== 'string') return null;
  const match = /^\s*[@＠][\p{Zs}\t\u200b]*(?:协作|collab)(?=$|[\s,，:：!！?？])[\s,，:：]*/iu.exec(text);
  return match ? text.slice(match[0].length).trim() : null;
}

export function mentionsEveryone(text) {
  return /(?:^|\s)[@＠][\p{Zs}\t\u200b]*(?:所有|all)(?=$|\s|[,，。:：!！?？])/iu.test(text);
}

export function roomMentions(text, assistants) {
  if (typeof text !== 'string') return [];
  const names = new Map([['小桥', '小桥'], ['xiaoqiao', '小桥'],
    ...assistants.map(name => [name.toLowerCase(), name])]);
  if (collaborationQuestion(text) !== null) return ['小桥'];
  if (mentionsEveryone(text)) return [...new Set(names.values())];
  return [...new Set([...text.matchAll(/(?:^|\s)[@＠][\p{Zs}\t\u200b]*([\p{L}\p{M}\p{N}_-]+)(?=$|\s|[,，。:：!！?？])/gu)]
    .map(match => names.get(match[1].toLowerCase())).filter(Boolean))];
}

export function isRoomHelp(text) {
  return /^(?:[@＠][\p{Zs}\t\u200b]*(?:小桥|xiaoqiao)[\s,，:：]*(?:(?:群聊?)?(?:帮助|(?:命令|指令)(?:有?哪些|是什么)?|有(?:哪些|什么)(?:命令|指令))|help|commands?)?|(?:命令|指令)有?哪些)[？?。！.!]?$/iu.test(text.trim());
}

export function chatCommand(text) {
  if (typeof text !== 'string') return;
  text = text.trim();
  if (/^(?:登记我的(?:个人)?AI|确认登记(?:我的)?AI|取消登记(?:我的)?AI|批准AI|撤销AI|待审批AI|\/group\s+ai(?:\s|$))/iu.test(text)) return 'personal_ai';
  if (workbenchCommand.test(text)) return 'workbench';
  if (myFilesCommand.test(text)) return 'files';
  if (welcomeCommand.test(text)) return 'welcome';
  if (/^(?:投递记录|\/deliveries|(?:补发|\/resend)\s+[a-f0-9]{8})$/iu.test(text)) return 'delivery_history';
  if (/^(?:微信桥版本|\/bridge version)[？?。！.!]?$/iu.test(text)) return 'bridge_version';
  if (/^(?:更新微信桥|升级微信桥|\/bridge update)[。！!]?$/iu.test(text)) return 'bridge_update';
  if (helpCommand.test(text)) return 'help';
  if (/^(?:补看|补看群消息|\/group missed)$/iu.test(text)) return 'room_missed';
  if (/^(?:群聊记录|群聊问答|\/group history)(?:\s+[1-9]\d{0,3}){0,2}$/iu.test(text)) return 'room_history';
  if (/^(?:我的群聊|我的群|\/groups)[？?。！.!]?$/iu.test(text)) return 'my_groups';
  if (groupHelpCommand.test(text)) return 'group_help';
  if (sessionsCommand.test(text)) return 'sessions';
  if (/^(?:[@＠]\s*(?:小桥|xiaoqiao)\s*)?(?:群?AI\s*能力(?:列表)?|助手能力|\/(?:group\s+)?capabilities)[？?。！.!]?$/iu.test(text)) return 'ai_capabilities';
  if (/^(?:AI\s*能力详情|助手能力详情|\/capabilities\s+details)[？?。！.!]?$/iu.test(text)) return 'ai_capability_details';
  if (membersCommand.test(text)) return 'members';
  if (leaveRoomCommand.test(text)) return 'leave_room';
  if (dissolveRoomCommand.test(text)) return 'dissolve_room';
  if (confirmDissolveCommand.test(text)) return 'confirm_dissolve';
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
