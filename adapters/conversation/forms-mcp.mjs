import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { parseEnv } from 'node:util';
import { validPort, validSecret } from '../../core/config.mjs';
import { defaultLanguage } from '../../core/language.mjs';
import { listFormTools } from './forms.mjs';
import { callFormApi } from './forms-client.mjs';
import { relayUnavailableText } from './relay.mjs';

export { listFormTools };

export const formToolRoutes = new Map([
  ['weixin_create_form', '/v1/forms'],
  ['weixin_get_form_result', '/v1/forms/result'],
  ['weixin_share_file_link', '/v1/files/share'],
  ['weixin_open_my_files', '/v1/files/open'],
  ['weixin_save_my_file', '/v1/files/save'],
  ['weixin_open_workbench', '/v1/workbench/open']
]);

const stripBom = text => text.replace(/^\uFEFF/u, '');

export function readFormsConnectionFromSettings(settings = {}) {
  const { WX_FORM_CONFIG, WX_FORM_CAPABILITY } = settings;
  if (!WX_FORM_CONFIG && !WX_FORM_CAPABILITY) return undefined;
  if (typeof WX_FORM_CONFIG !== 'string' || !WX_FORM_CONFIG) throw new Error('invalid_forms_config_path');
  if (!validSecret(WX_FORM_CAPABILITY)) throw new Error('invalid_forms_capability');
  let raw;
  try { raw = readFileSync(WX_FORM_CONFIG, 'utf8'); }
  catch { throw new Error('forms_config_unreadable'); }
  let config;
  try { config = JSON.parse(stripBom(raw)); }
  catch { throw new Error('invalid_forms_config_json'); }
  if (!validPort(config?.apiPort)) throw new Error('invalid_forms_api_port');
  return { apiPort: Number(config.apiPort), secret: WX_FORM_CAPABILITY };
}

export function readFormsConnection(envFile) {
  if (typeof envFile !== 'string' || envFile.includes('\0') || !isAbsolute(envFile)) {
    throw new Error('invalid_forms_env_path');
  }
  let raw;
  try { raw = readFileSync(envFile, 'utf8'); }
  catch { throw new Error('forms_env_unreadable'); }
  let settings;
  try { settings = parseEnv(stripBom(raw)); }
  catch { throw new Error('invalid_forms_env'); }
  const connection = readFormsConnectionFromSettings(settings);
  if (!connection) throw new Error('invalid_forms_env');
  return connection;
}

export function createFormsToolCaller({ apiPort, secret, language = defaultLanguage }) {
  return async (name, args = {}) => {
    const path = formToolRoutes.get(name);
    if (!path) return { result: { code: 'unknown_tool' }, isError: true };
    let result = { code: 'form_service_unavailable' }, isError = true;
    try {
      ({ data: result, isError } = await callFormApi(apiPort, secret, path, args));
      if (result?.code === 'relay_unavailable') result.message = relayUnavailableText(language);
    } catch {
      result = { code: 'form_service_unavailable' };
    }
    return { result, isError };
  };
}

export const formatToolResult = (output, isError) => ({
  content: [{ type: 'text', text: JSON.stringify(output) }],
  structuredContent: output,
  isError
});
