import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export const languages = Object.freeze(['zh-CN', 'en']);
export const defaultLanguage = languages[0];
export const isLanguage = value => languages.includes(value);
export const localize = (language, chinese, english) => language === 'en' ? english : chinese;

export function languageFile(env = process.env) {
  const path = env.WX_BRIDGE_LANGUAGE_FILE ?? join(env.LOCALAPPDATA || homedir(), 'Weixin-Bridge', 'language.json');
  if (!isAbsolute(path)) throw new Error('invalid_language_file');
  return path;
}

export function readLanguage(env = process.env) {
  const path = languageFile(env);
  let raw;
  try { raw = readFileSync(path, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return defaultLanguage;
    throw new Error('language_file_unreadable');
  }
  let settings;
  try { settings = JSON.parse(raw.replace(/^\uFEFF/u, '')); }
  catch { throw new Error('invalid_language_settings'); }
  if (!isLanguage(settings?.language)) throw new Error('invalid_language_settings');
  return settings.language;
}
