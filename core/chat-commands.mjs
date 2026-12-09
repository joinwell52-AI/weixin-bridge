import { localize } from './language.mjs';

export const workbenchCommand = /^(?:(?:打开)?(?:微信桥|我的)?工作台(?:呢|在哪(?:里)?)?|\/workbench|open workspace)[？?。！.!]?$/iu;
export const welcomeCommand = /^(?:(?:发(?:一下|一次)?\s*)?欢迎语(?:呢)?|\/welcome)[？?。！.!]?$/iu;
export const helpCommand = /^(?:帮助|使用说明|微信桥(?:帮助|(?:使用)?说明)|\/help)[？?。！.!]?$/iu;
export const sessionsCommand = /^(?:会话列表|(?:我的)?对话列表|(?:我的)?线路(?:列表|呢|在哪(?:里)?)?|\/sessions)[？?。！.!]?$/iu;
export const myFilesCommand = /^(?:(?:打开)?我的文件|\/files|my files)[？?。！.!]?$/iu;

export function preferredNameCommand(text) {
  const name = (/^(?:请?叫我|我叫)\s*(.+)$/u.exec(text) ?? /^(?:please )?call me\s+(.+)$/iu.exec(text))?.[1]
    ?.trim().replace(/[！!。？?]+$/u, '').trim();
  return name && /^[\p{L}\p{M}\p{N} ·.'-]{1,24}$/u.test(name) && !/\bwww\./iu.test(name) ? name : undefined;
}

export function chatCommand(text) {
  if (typeof text !== 'string') return;
  text = text.trim();
  if (workbenchCommand.test(text)) return 'workbench';
  if (myFilesCommand.test(text)) return 'files';
  if (welcomeCommand.test(text)) return 'welcome';
  if (helpCommand.test(text)) return 'help';
  if (sessionsCommand.test(text)) return 'sessions';
  if (preferredNameCommand(text)) return 'preferred_name';
}

export function namePrompt(language) {
  return localize(language, '我该怎么称呼你？可以回复「叫我小林」。', 'What should I call you? You can reply “Call me Alex”.');
}

export function remarkTip(language) {
  return localize(language, '想给我换个备注名，可以点这条微信会话右上角的设置，再点「…」里的「备注名」。',
    'To give me a different display name, open this chat’s settings in WeChat and edit my remark name.');
}
