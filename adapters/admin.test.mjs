import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const packageRoot = process.env.WX_TEST_PACKAGE_ROOT ?? fileURLToPath(new URL('../', import.meta.url));
const entry = join(packageRoot, 'adapters', 'admin-entry.mjs');
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const write = (path, value) => writeFile(path, JSON.stringify(value));
const free = 'https://test.trycloudflare.com';
const official = 'https://relay.example.test';

test('真实本机管理员 MCP 配置转发、授权域名、安全复制表单及指定项目目录', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'wxbr-admin-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const channelsFile = join(directory, 'channels.json');
  const formsFile = join(directory, 'forms.json');
  const projectFile = join(directory, 'bridge.json');
  const conversationFile = join(directory, 'conversation.json');
  const languageFile = join(directory, 'language.json');
  const root = join(directory, 'current');
  const target = join(directory, 'new');
  const project = join(directory, 'project');
  const envFile = join(directory, 'channel.env');
  const wxData = join(directory, 'channel-data');
  const npmPrefix = join(directory, 'npm');
  const presetFile = join(npmPrefix, process.platform === 'win32' ? 'node_modules' : 'lib/node_modules',
    '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js');
  const presetScript = join(directory, 'host-fixture.mjs');
  await mkdir(dirname(presetFile), { recursive: true });
  const probe = `import { createInterface } from 'node:readline';
const flags = process.argv.slice(2);
const failed = flags.includes('--fixture-no-list');
const auth = flags.includes('--fixture-auth-required');
const noResume = flags.includes('--fixture-no-resume');
const isResume = flags.includes('acp') && flags.includes('--profile');
if (process.env.WX_CONVERSATION_HTTP_ARK || process.env.WX_CONVERSATION_CONFIG) process.exit(2);
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { id, method, params } = JSON.parse(line);
  const reply = result => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
  const reject = code => console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: 'fixture-private-error' } }));
  if (method === 'initialize') {
    reply({ protocolVersion: 1, agentCapabilities: {
      loadSession: !isResume && !noResume,
      sessionCapabilities: { ...(isResume && !noResume && { resume: {} }), ...(!failed && { list: {} }) }
    } });
  } else if (method === 'session/list') {
    if (auth) {
      reject(-32000);
    } else {
      reply({ sessions: [{ sessionId: params.cursor === 'next' ? 'second-session' : 'real-session',
        cwd: process.cwd(), title: '会话标题' }, { sessionId: 'invalid id' }],
        ...(params.cursor !== 'next' && { nextCursor: 'next' }) });
    }
  } else if (method === (isResume ? 'session/resume' : 'session/load')) {
    if (auth) reject(-32000);
    else if (params.sessionId === 'missing-session' || params.cwd !== process.cwd()) reject(-32602);
    else reply({});
  } else process.exit(3);
}
`;
  await writeFile(presetFile, probe);
  await writeFile(presetScript, probe);
  const methods = [];
  const host = createServer((req, res) => {
    methods.push(req.method);
    if (req.headers.authorization !== 'Bearer test-cloud-key' || req.url.endsWith('/denied')) {
      res.writeHead(403).end();
    } else if (req.url.endsWith('/sesn-fixture')) {
      res.end(JSON.stringify({ id: 'sesn-fixture', status: 'idle' }));
    } else if (req.url.includes('/sesn-fixture/events?')) {
      res.end(JSON.stringify({ data: [] }));
    } else res.writeHead(404).end();
  });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  t.after(() => new Promise(resolve => host.close(resolve)));
  const secret = 'publisher-token-test-length-not-for-live-use';
  const other = 'other-host-token-test-length-not-for-live-use';
  const grant = (id, tokenEnv, account) => ({ id, tokenEnv, accounts: [account], origins: [free] });
  await write(channelsFile, { hosts: [grant('publisher', 'PUBLISHER_TOKEN', 'alpha'), grant('other', 'OTHER_TOKEN', 'beta')] });
  await writeFile(envFile, [
    'WX_MCP_DATA_DIR="' + wxData.replaceAll('\\', '/') + '"',
    'WX_MCP_PORT=18771', `WX_MCP_CONFIG="${channelsFile.replaceAll('\\', '/')}"`,
    `WX_MCP_TOKEN=${secret}`, `PUBLISHER_TOKEN=${secret}`, `OTHER_TOKEN=${other}`
  ].join('\n'));
  await write(formsFile, { publicOrigin: free, directory: root, bindings: [{ account: 'alpha', channelEnv: envFile }] });
  await write(projectFile, { binding: { workspace: 'delivery' }, hostUrl: 'http://127.0.0.1:8768/weixin/' });
  await write(conversationFile, { account: 'alpha', conversation: 'original', initialTarget: 'Codex', targets: [
    { name: 'Codex', kind: 'codex-queue', command: process.execPath, workspace: directory, sessionId: 'codex-existing' }
  ] });
  await mkdir(join(root, 'alpha', 'pages'), { recursive: true });
  await mkdir(join(root, 'alpha', 'results'));
  await mkdir(project);
  await mkdir(wxData);
  const wxDb = new DatabaseSync(join(wxData, 'channel.sqlite'));
  wxDb.exec("CREATE TABLE accounts (id TEXT, peer TEXT, active INTEGER); INSERT INTO accounts VALUES ('alpha','test-peer',1)");
  wxDb.close();
  await write(join(root, 'alpha', 'pages', 'answer.json'), { values: { item: 'saved' } });
  await write(join(root, 'alpha', 'results', '核对表.json'), { values: { item: 'saved' } });

  assert.equal(spawnSync(process.execPath, [entry], { timeout: 5000 }).status, 1);
  const client = new Client({ name: 'admin-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry, '--local-admin'],
    env: { WX_FORM_CONFIG: formsFile, CFM_WEIXIN_CONFIG: projectFile, WX_CONVERSATION_CONFIG: conversationFile,
      WX_CONVERSATION_DATA_DIR: directory, WX_BRIDGE_LANGUAGE_FILE: languageFile, NPM_CONFIG_PREFIX: npmPrefix,
      WX_CONVERSATION_HTTP_ARK: 'test-cloud-key' }, stderr: 'pipe' }));
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.equal(tools.length, 20);
  assert.equal(tools.find(tool => tool.name === 'weixin_admin_list_conversations').annotations.readOnlyHint, true);
  assert.equal(tools.find(tool => tool.name === 'weixin_admin_switch_conversation').annotations.readOnlyHint, false);
  const call = async (operation, args = {}, expected) => {
    const response = await client.callTool({ name: 'weixin_admin_' + operation, arguments: args });
    const data = response.structuredContent;
    assert.equal(response.isError, expected !== undefined, JSON.stringify(data));
    if (expected !== undefined) assert.equal(data.code, expected);
    assert.ok(!JSON.stringify(data).includes(secret));
    return data;
  };
  assert.equal((await call('get_settings')).forms.public_origin, free);
  assert.deepEqual((await call('get_settings')).forms.file_limits_mib, { max_file: 1024, per_user: 5120 });
  await call('set_file_limits', { max_file_mib: 64, quota_mib: 32 }, 'invalid_form_file_limits');
  assert.deepEqual((await call('set_file_limits', { max_file_mib: 64, quota_mib: 256 })).restart_required, ['forms']);
  assert.deepEqual((await call('get_settings')).forms.file_limits_mib, { max_file: 64, per_user: 256 });
  assert.equal((await call('get_settings')).forms.form_link_ttl_seconds, 3600);
  await call('set_form_link_ttl', { ttl_seconds: 0 }, 'invalid_form_link_ttl');
  assert.deepEqual((await call('set_form_link_ttl', { ttl_seconds: 86400 })).restart_required, ['forms']);
  assert.equal((await call('get_settings')).forms.form_link_ttl_seconds, 86400);
  assert.deepEqual((await call('set_form_link_ttl', { ttl_seconds: 86400 })).restart_required, []);
  const grantFolder = { account: 'alpha', name: '项目资料', directory: project };
  await call('grant_file_folder', { ...grantFolder, account: 'beta' }, 'account_not_configured');
  await call('grant_file_folder', { ...grantFolder, directory: wxData }, 'file_folder_protected');
  await call('grant_file_folder', { ...grantFolder, access: 'write' }, 'invalid_arguments');
  assert.deepEqual(await call('grant_file_folder', grantFolder),
    { account: 'alpha', name: '项目资料', access: 'read_only' });
  const folderDb = new DatabaseSync(join(root, 'forms.sqlite'), { readOnly: true });
  try {
    const stored = folderDb.prepare("SELECT data FROM records WHERE scope='weixin-file-folders' AND id=?");
    assert.equal(JSON.parse(stored.get('项目资料').data).directory, project);
    assert.deepEqual(await call('revoke_file_folder', { account: 'alpha', name: '项目资料' }),
      { account: 'alpha', name: '项目资料', revoked: true });
    assert.equal(JSON.parse(stored.get('项目资料').data), null);
  } finally { folderDb.close(); }
  assert.deepEqual(await call('list_conversations'), { account_id: 'alpha', current_target: 'Codex', state_available: false,
    targets: [{ name: 'Codex', kind: 'codex-queue', selected: true }] });
  await call('switch_conversation', { name: 'Codex' }, 'conversation_state_unavailable');
  await call('switch_conversation', { name: 'foreign' }, 'conversation_target_not_found');
  await call('switch_conversation', { name: 'Codex', account_id: 'beta' }, 'invalid_arguments');
  const windowRoute = { name: 'Cursor 当前窗口', session_id: 'cursor-panel', host_name: 'Cursor', token_env: 'WX_CONVERSATION_WINDOW_CURSOR' };
  const registeredWindow = await call('set_window_target', windowRoute);
  assert.deepEqual(registeredWindow.restart_required, ['conversation']);
  assert.equal(registeredWindow.credential_configured, false);
  assert.deepEqual((await call('set_window_target', windowRoute)).restart_required, []);
  await call('set_window_target', { ...windowRoute, name: '另一个 Cursor 窗口' }, 'window_target_in_use');
  assert.equal((await call('list_conversations')).targets.find(target => target.name === windowRoute.name).kind, 'current-window');
  assert.equal((await call('get_settings')).language, 'zh-CN');
  const tunnel = { host: 'relay.example.test', user: 'wxbr-relay', identity_file: envFile, known_hosts_file: channelsFile };
  await call('set_official_relay_tunnel', { ...tunnel, host: '-command' }, 'invalid_form_relay_tunnel');
  assert.deepEqual((await call('get_settings')).supported_languages, ['zh-CN', 'en']);
  assert.match(tools.find(tool => tool.name === 'weixin_admin_set_language').description, /设置/);
  await call('set_language', { language: 'fr' }, 'invalid_arguments');
  await assert.rejects(read(languageFile), { code: 'ENOENT' });
  assert.ok((await call('set_language', { language: 'en' })).restart_required.includes('conversation'));
  assert.deepEqual(await read(languageFile), { language: 'en' });
  assert.deepEqual(await call('set_language', { language: 'en' }), { language: 'en', restart_required: [] });
  assert.match((await client.listTools()).tools.find(tool => tool.name === 'weixin_admin_set_language').description, /Set the default language/);
  assert.equal((await call('get_settings')).language, 'en');
  const formsMcpConfig = join(directory, 'forms-mcp.json');
  await write(formsMcpConfig, { apiPort: 18791 });
  const catalog = async (path, env) => {
    const mcp = new Client({ name: 'language-catalog-test', version: '1.0.0' });
    try {
      await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [join(packageRoot, path)],
        env: { ...env, WX_BRIDGE_LANGUAGE_FILE: languageFile }, stderr: 'pipe' }));
      return (await mcp.listTools()).tools;
    } finally { await mcp.close(); }
  };
  const servers = [
    ['core/server.mjs', { WX_MCP_PORT: '18771', WX_MCP_TOKEN: secret }, 6],
    ['adapters/conversation/forms-entry.mjs', { WX_FORM_CONFIG: formsMcpConfig, WX_FORM_CAPABILITY: secret }, 6],
    ['weixin-mcp/server.mjs', { CFM_WEIXIN_PORT: '18772', CFM_WEIXIN_CAPABILITY: secret }, 8]
  ];
  const englishLists = await Promise.all(servers.map(([path, env]) => catalog(path, env)));
  await call('set_language', { language: 'zh-CN' });
  const chineseLists = await Promise.all(servers.map(([path, env]) => catalog(path, env)));
  for (const [index, [, , count]] of servers.entries()) {
    const english = englishLists[index], chinese = chineseLists[index];
    assert.equal(english.length, count);
    assert.deepEqual(english.map(tool => tool.name), chinese.map(tool => tool.name));
    assert.ok(english.every(tool => /^[A-Za-z]/u.test(tool.description)));
    assert.ok(chinese.every(tool => /\p{Script=Han}/u.test(tool.description)));
  }
  assert.equal((await call('get_settings')).language, 'zh-CN');
  await call('set_relay', { mode: 1 }, 'relay_origin_required');
  await call('set_relay', { mode: 1, origin: official }, 'origin_not_authorized');
  assert.equal((await read(formsFile)).relayMode, undefined);
  await call('allow_origin', { account: 'beta', origin: official }, 'account_not_configured');
  assert.deepEqual((await call('allow_origin', { account: 'alpha', origin: official })).restart_required, []);
  assert.deepEqual((await read(channelsFile)).hosts.map(host => host.origins), [[free, official], [free]]);
  assert.deepEqual((await call('set_relay', { mode: 1, origin: official })).restart_required, ['forms']);
  assert.equal((await call('get_settings')).forms.public_origin, official);
  assert.deepEqual((await call('set_official_relay_tunnel', tunnel)).restart_required, ['forms']);
  assert.equal((await call('get_settings')).forms.official_relay_managed, true);
  assert.equal((await read(formsFile)).officialRelayTunnel.host, tunnel.host);
  await call('set_relay', { mode: '0' }, 'invalid_arguments');
  await call('set_relay', { mode: 0, path: channelsFile }, 'invalid_arguments');
  assert.deepEqual((await call('set_relay', { mode: 0 })).restart_required, ['forms']);
  assert.equal((await call('get_settings')).forms.public_origin, free);

  await call('set_page_directory', { directory: 'relative/not-allowed' }, 'invalid_directory');
  const ownerPath = join(root, 'owner.sqlite');
  const owner = new DatabaseSync(ownerPath);
  try {
    owner.exec('BEGIN EXCLUSIVE');
    await call('set_page_directory', { directory: target }, 'stop_forms_for_directory_change');
  } finally { owner.close(); }
  assert.equal((await read(formsFile)).pageDataDirectory, undefined);
  const moved = await call('set_page_directory', { directory: target });
  assert.deepEqual(moved.restart_required, ['forms']);
  assert.equal(moved.copied_folders, 2);
  assert.deepEqual(await read(join(target, 'alpha', 'pages', 'answer.json')), { values: { item: 'saved' } });
  assert.deepEqual(await read(join(target, 'alpha', 'results', '核对表.json')), { values: { item: 'saved' } });
  assert.deepEqual(await read(join(root, 'alpha', 'pages', 'answer.json')), { values: { item: 'saved' } });
  await call('set_page_directory', { directory: root }, 'destination_in_use');
  assert.equal((await read(formsFile)).pageDataDirectory, moved.directory);
  assert.deepEqual((await call('set_page_directory', { directory: target })).restart_required, []);

  await call('set_project_directory', { directory: join(directory, 'missing') }, 'project_directory_not_found');
  assert.deepEqual((await call('set_project_directory', { directory: project })).restart_required, ['codeflowmu']);
  await call('set_task_window', { task_id: 'delivery' }, 'invalid_task_window');
  assert.deepEqual((await call('set_task_window', { task_id: 'TASK-delivery' })).restart_required, ['codeflowmu']);
  const settings = await call('get_settings');
  assert.equal(settings.codeflowmu.workspace, 'delivery');
  assert.equal(settings.codeflowmu.task_id, 'TASK-delivery');
  assert.equal(settings.codeflowmu.project_directory, (await read(projectFile)).projectDirectory);
  assert.equal((await read(projectFile)).hostUrl, 'http://127.0.0.1:8768/weixin/');

  const acp = { name: '研究项目', host_name: '示例 ACP', command: process.execPath, workspace: project,
    session_id: 'independent-session', args: [presetScript, 'fixture-launch-argument'] };
  await call('set_acp_target', { ...acp, workspace: 'relative/path' }, 'invalid_acp_target');
  await call('set_acp_target', { ...acp, name: 'Codex' }, 'target_name_in_use');
  assert.deepEqual((await call('set_acp_target', acp)).restart_required, ['conversation']);
  const conversation = (await read(conversationFile));
  assert.equal(conversation.initialTarget, 'Codex');
  assert.equal(conversation.targets[0].sessionId, 'codex-existing');
  const acpTarget = conversation.targets.find(target => target.name === acp.name);
  assert.equal(acpTarget.kind, 'acp');
  assert.deepEqual(acpTarget.args, acp.args);
  const acpChoice = (await call('get_settings')).conversation.targets.find(target => target.name === acp.name);
  assert.equal(acpChoice.session_id, acp.session_id);
  assert.equal(acpChoice.host_name, acp.host_name);
  assert.equal(acpChoice.args, undefined);
  assert.deepEqual((await call('set_acp_target', acp)).restart_required, []);
  const cloud = { name: '云端项目', endpoint: 'http://127.0.0.1:' + host.address().port + '/api/v3/', session_id: 'sesn-fixture',
    token_env: 'WX_CONVERSATION_HTTP_ARK', host_name: '云端宿主' };
  await call('set_http_target', { ...cloud, endpoint: 'http://harness.example.test' }, 'invalid_http_target');
  await call('set_http_target', { ...cloud, token_env: 'PATH' }, 'invalid_http_target');
  await call('set_http_target', { ...cloud, endpoint: 'https://user:password@harness.example.test/api' }, 'invalid_http_target');
  await call('set_http_target', { ...cloud, token_env: 'WX_CONVERSATION_HTTP_TEST_UNSET' }, 'http_host_credential_missing');
  await call('set_http_target', { ...cloud, session_id: 'denied' }, 'host_http_access_denied');
  await call('set_http_target', { ...cloud, session_id: 'missing' }, 'host_session_not_found');
  const readOnly = await call('set_http_target', { ...cloud, check_only: true });
  assert.equal(readOnly.connection_status, 'verified');
  assert.equal(readOnly.session_state, 'idle');
  assert.equal((await read(conversationFile)).targets.some(item => item.name === cloud.name), false);
  await call('set_http_target', { ...cloud, name: acp.name }, 'target_name_in_use');
  assert.deepEqual((await call('set_http_target', cloud)).restart_required, ['conversation']);
  assert.deepEqual((await call('set_http_target', cloud)).restart_required, []);
  assert.ok((await call('list_conversations')).targets.some(item => item.name === cloud.name && item.kind === 'http-session-events'));

  const scopeOf = account => createHash('sha256').update(JSON.stringify([account, 'original'])).digest('hex');
  const state = new DatabaseSync(join(directory, 'conversation.sqlite'));
  try {
    state.exec('CREATE TABLE records (scope TEXT, category TEXT, id TEXT, data TEXT, PRIMARY KEY(scope, category, id))');
    state.prepare("INSERT INTO records VALUES (?,'context','active',?)").run(scopeOf('beta'), '{"name":"Other account"}');
    assert.deepEqual(await call('switch_conversation', { name: acp.name }), { account_id: 'alpha', current_target: acp.name });
    const getSelection = account => JSON.parse(state.prepare("SELECT data FROM records WHERE scope=? AND category='context' AND id='active'")
      .get(scopeOf(account)).data).name;
    assert.equal(getSelection('alpha'), acp.name);
    assert.equal(getSelection('beta'), 'Other account');
    assert.deepEqual(await call('list_conversations'), { account_id: 'alpha', current_target: acp.name, state_available: true,
      targets: [{ name: 'Codex', kind: 'codex-queue', selected: false },
        { name: windowRoute.name, kind: 'current-window', selected: false }, { name: acp.name, kind: 'acp', selected: true },
        { name: cloud.name, kind: 'http-session-events', selected: false }] });
    state.prepare("UPDATE records SET data=? WHERE scope=? AND category='context' AND id='active'").run('{"name":"Codex"}', scopeOf('alpha'));
    assert.equal((await call('list_conversations')).current_target, 'Codex');
  } finally { state.close(); }

  const { presets } = await call('list_host_presets');
  assert.deepEqual(presets.map(item => item.id), ['claude-code', 'deepseek-harness', 'antigravity',
    'cursor-cli', 'opencode', 'github-copilot', 'volcengine-ark']);
  assert.equal(presets[0].installed, true);
  assert.equal(presets.at(-1).credential_configured, true);
  assert.doesNotMatch(JSON.stringify(presets), /test-cloud-key/u);
  const local = { workspace: project, command: presetScript };
  const page = await call('list_preset_sessions', { preset: 'deepseek-harness', ...local });
  assert.equal(page.session_method, 'session/resume');
  assert.equal(page.next_cursor, 'next');
  assert.deepEqual(page.sessions.map(({ session_id, title }) => ({ session_id, title })),
    [{ session_id: 'real-session', title: '会话标题' }]);
  const next = await call('list_preset_sessions', { preset: 'deepseek-harness', ...local, cursor: page.next_cursor });
  assert.equal(next.sessions[0].session_id, 'second-session');
  assert.equal(next.next_cursor, undefined);
  await call('list_preset_sessions', { preset: 'claude-code', ...local, args: ['--fixture-no-list'] },
    'host_session_listing_unavailable');
  await call('list_preset_sessions', { preset: 'claude-code', ...local, args: ['--fixture-auth-required'] },
    'host_login_required');
  await call('set_host_preset', { preset: 'unknown', name: '未知宿主', session_id: 'session' }, 'unknown_host_preset');
  await call('set_host_preset', { preset: 'antigravity', name: '找不到的入口', session_id: 'session',
    command: join(directory, 'missing.exe'), workspace: project }, 'host_launcher_not_found');

  const blocked = { preset: 'claude-code', name: '未连通', session_id: 'session', ...local };
  const unsupported = await call('set_host_preset', { ...blocked, args: ['--fixture-no-resume'] }, 'host_cannot_resume');
  assert.match(unsupported.message, /不支持恢复已有会话/u);
  const signIn = await call('set_host_preset', { ...blocked, args: ['--fixture-auth-required'] }, 'host_login_required');
  assert.match(signIn.message, /登录/u);
  assert.doesNotMatch(JSON.stringify(signIn), /fixture-private-error/u);
  await call('set_host_preset', { ...blocked, session_id: 'missing-session' }, 'host_session_access_failed');
  await call('set_language', { language: 'en' });
  const denied = await call('set_host_preset', { ...blocked, args: ['--fixture-auth-required'] }, 'host_login_required');
  assert.match(denied.message, /requires sign-in/u);
  await call('set_language', { language: 'zh-CN' });
  assert.equal((await read(conversationFile)).targets.some(item => item.name === blocked.name), false);

  const flags = new Map([
    ['claude-code', []], ['deepseek-harness', ['--profile', 'acp']],
    ['antigravity', ['acp']], ['cursor-cli', ['acp']], ['opencode', ['acp']], ['github-copilot', ['--acp', '--stdio']]
  ]);
  for (const [preset, args] of flags) {
    const input = { preset, name: preset, session_id: 'host-chat-' + preset, ...local };
    const result = await call('set_host_preset', input);
    assert.deepEqual(result.restart_required, ['conversation']);
    assert.equal(result.connection_status, 'verified');
    assert.equal(result.session_method, preset === 'deepseek-harness' ? 'session/resume' : 'session/load');
    const registered = (await read(conversationFile)).targets.find(item => item.name === input.name);
    assert.equal(registered.kind, 'acp');
    assert.equal(registered.command, process.execPath);
    assert.deepEqual(registered.args, [presetScript, ...args]);
    assert.equal(registered.hostName, presets.find(item => item.id === preset).host_name);
    assert.deepEqual((await call('set_host_preset', input)).restart_required, []);
  }
  const ark = await call('set_host_preset', { preset: 'volcengine-ark', name: '方舟托管会话', session_id: 'sesn-fixture', verify_connection: false });
  assert.deepEqual(ark.restart_required, ['conversation']);
  assert.equal(ark.connection_status, 'unverified');
  assert.equal(ark.endpoint, 'https://ark.cn-beijing.volces.com/api/v3');
  assert.equal(ark.token_env, 'WX_CONVERSATION_HTTP_ARK');
  assert.equal((await call('list_conversations')).targets.at(-1).kind, 'http-session-events');
  assert.equal((await read(conversationFile)).initialTarget, 'Codex');
  assert.ok(methods.length > 0 && methods.every(method => method === 'GET'));
});
