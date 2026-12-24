export const deskStyle = `
#deskPanel{padding:0;background:transparent;border:none;box-shadow:none}
#deskPanel [hidden]{display:none!important}#deskPanel select,#deskPanel input{font:inherit;min-width:0;max-width:100%;padding:8px;border-radius:8px;background:white;border:1px solid #c9d8db}
#deskPanel button{padding:7px 11px;white-space:normal;height:auto}
#deskPanel .toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
#deskPanel .deskBody{display:grid;grid-template-columns:minmax(0,1fr) 290px;align-items:start;gap:18px;margin-top:15px}
#deskPanel .preview{position:sticky;top:12px;border:6px solid white;border-radius:26px;padding:16px;background:#eef4f1;box-shadow:0 4px 26px #142c3610}
#deskPanel .preview div{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
#deskPanel .preview span{padding:8px 2px;text-align:center;border-radius:10px;background:white;font-size:12px;overflow-wrap:anywhere;white-space:pre-line}
#deskPanel .preview b{display:block;background:#104e40;border-radius:14px;color:white;padding:14px;font-size:14px;overflow-wrap:anywhere}
#deskPanel h3{font-size:14px;margin:16px 0 8px}
#deskPanel .entry{border:1px solid #dce6e4;background:white;border-radius:13px;padding:12px;margin-bottom:9px}
#deskPanel .entry input[type=text]{flex:1 1 128px}#deskPanel .entry .addr{width:100%;margin:9px 0 0}
#deskPanel .ops{margin-top:9px}#deskPanel .ops button{padding:4px 9px;font-size:12px}
#deskPanel .ops small{margin-right:auto;color:#136953}#deskPanel .ops .warn{color:#95511e}
#deskPanel .saveDesk{position:sticky;bottom:0;background:#f4f7f8;padding:12px 0}
#deskSave{background:#006758;color:white}#deskMsg{font-size:14px;overflow-wrap:anywhere}
#deskPanel summary{font-weight:600;cursor:pointer}#deskPanel details{margin-top:12px}
@media(max-width:740px){#deskPanel .deskBody{display:flex;flex-direction:column}#deskPanel .preview{position:static;width:100%}#deskPanel .deskBody>div{width:100%}}
`;
export const deskPanel = `<div id="deskPanel" hidden>
<h1>个人工作台</h1><p>按微信账号配置手机首页，保存后刷新生效。隐藏或移除入口不会撤销应用权限。</p>
<div class="toolbar"><label>编辑对象　<select id="deskAccount" aria-label="编辑对象"></select></label><small id="deskRole"></small></div>
<div id="deskEditor" hidden>
<div class="deskBody"><div>
<div class="toolbar"><select id="deskKind" aria-label="入口类型"><option value="web">HTTPS 网页 / PWA</option><option value="report">本机只读报告</option><option value="builtin">内置功能</option></select><select id="deskTarget" aria-label="选择功能"></select><button id="deskAdd">＋ 添加应用</button></div>
<p>填写可信的固定 HTTPS 首页。码流任务入口请在绑定聊天发「CFM工作台」。</p>
<details class="entry"><summary>报告来源与授权</summary><p>选择本机静态 HTML，最大 4 MiB。授权和撤销立即生效，已下载副本不受影响。</p>
<div id="deskSources"></div><button id="deskRegister">登记报告文件</button></details>
<div id="deskImport" hidden class="entry"></div><div id="deskRows"></div></div>
<aside class="preview" id="deskPreview"></aside></div>
</div>
<div class="saveDesk"><p role="status" id="deskMsg"></p><div class="toolbar" id="deskBar" hidden><button id="deskSave">保存修改</button><button id="deskUndo">撤销未保存修改</button><button id="deskRestore">补回默认入口</button></div></div></div>`;
export const deskScript =
  '(' +
  function () {
    const el = (id) => document.getElementById('desk' + id),
      accounts = el('Account'),
      kind = el('Kind'),
      target = el('Target');
    let meta,
      user,
      saved,
      items,
      dirty = false,
      pending = false;
    function node(parent, tag, value, cls) {
      const x = document.createElement(tag);
      if (value !== undefined) x.textContent = value;
      if (cls) x.className = cls;
      parent.append(x);
      return x;
    }
    function option(s, v, t) {
      const x = node(s, 'option', t);
      x.value = v;
    }
    function btn(p, label, click) {
      const b = node(p, 'button', label);
      b.type = 'button';
      b.onclick = click;
      return b;
    }
    function select(p, pairs, value, change) {
      const s = node(p, 'select');
      for (const [v, t] of pairs) option(s, v, t);
      s.value = value;
      s.onchange = () => change(s.value);
      return s;
    }
    function msg(text) {
      el('Msg').textContent = text;
    }
    function changed(redraw = true) {
      dirty = true;
      msg('有未保存的修改');
      if (redraw) draw();
      else preview();
    }
    function state(x) {
      if (x.kind === 'report' && !saved.sources.find((s) => s.id === x.sourceId)?.allowed) return '未授权';
      if (!x.enabled) return '已隐藏';
      const old = saved.items.find((y) => y.id === x.id);
      if (old?.enabled && old.url === x.url && saved.states[x.id]) return saved.states[x.id];
      return '已显示';
    }
    const groups = [
      ['work', '常用工作'],
      ['apps', '我的应用'],
    ];
    function preview() {
      const p = el('Preview');
      p.replaceChildren();
      node(p, 'p', '手机首页预览');
      node(p, 'b', (user.name || user.id) + '的工作台');
      for (const [g, title] of groups) {
        const shown = items.filter((x) => x.group === g && state(x) === '已显示');
        if (!shown.length) continue;
        node(p, 'h3', title);
        const box = node(p, 'div');
        for (const x of shown)
          node(
            box,
            'span',
            x.icon +
              '\n' +
              (x.label || '未命名') +
              (x.url && URL.canParse(x.url) ? '\n' + new URL(x.url).hostname : ''),
          );
      }
      node(p, 'p', '群聊和通知按实际可用状态显示。');
    }
    function types() {
      target.replaceChildren();
      target.hidden = kind.value === 'web';
      if (kind.value === 'report')
        for (const s of saved.sources.filter((s) => s.allowed)) option(target, s.id, s.label);
      if (kind.value === 'builtin') for (const x of meta.defaults) option(target, x.id, x.label);
    }
    function draw() {
      types();
      preview();
      const rows = el('Rows');
      rows.replaceChildren();
      const imp = el('Import');
      imp.hidden = !saved.legacyCount;
      imp.replaceChildren();
      if (saved.legacyCount > 0) {
        node(imp, 'h3', '导入旧版入口 · ' + saved.legacyCount + ' 项');
        const granted = [
          ['', '请选择报告'],
          ...saved.sources.filter((s) => s.allowed).map((s) => [s.id, s.label]),
        ];
        node(imp, 'p', '请先登记并授权两个来源，再确认此微信是原用户。');
        node(imp, 'label', '推广看板 ');
        const board = select(imp, granted, '', () => {});
        node(imp, 'label', ' 微信晨报 ');
        const brief = select(imp, granted, '', () => {});
        btn(imp, '导入到 ' + user.id, () => {
          if (dirty || !board.value || !brief.value || board.value === brief.value)
            return msg('请先撤销未保存的改动，并选择两个不同的报告。');
          if (confirm('确认原用户为 ' + user.name + '（' + user.id + '）并导入旧版配置？'))
            request('import', {
              confirm: user.id,
              board: board.value,
              brief: brief.value,
              revision: saved.revision,
            });
        });
      } else if (saved.legacyCount < 0) node(imp, 'p', '旧版清单损坏，未导入。');
      const sources = el('Sources');
      sources.replaceChildren();
      for (const s of saved.sources) {
        const line = node(sources, 'div', undefined, 'toolbar');
        node(line, 'p', s.label + ' · ' + s.file);
        btn(line, s.allowed ? '撤销授权' : '授权', () => {
          if (confirm((s.allowed ? '撤销' : '授予') + ' ' + user.id + ' 对「' + s.label + '」的访问权限？'))
            request('grant', { sourceId: s.id, allow: !s.allowed });
        });
      }
      for (const [g, title] of groups) {
        const list = items.filter((x) => x.group === g);
        if (!list.length) continue;
        node(rows, 'h3', title + ' · ' + list.length);
        list.forEach((x, i) => {
          const row = node(rows, 'div', undefined, 'entry'),
            bar = node(row, 'div', undefined, 'toolbar');
          select(
            bar,
            meta.icons.map((v) => [v, v]),
            x.icon,
            (v) => {
              x.icon = v;
              changed();
            },
          ).ariaLabel = '图标';
          const input = node(bar, 'input');
          input.type = 'text';
          input.ariaLabel = '应用名称';
          input.value = x.label;
          input.placeholder = '应用名称';
          input.oninput = () => {
            x.label = input.value;
            changed(false);
          };
          select(bar, groups, g, (v) => {
            x.group = v;
            changed();
          }).ariaLabel = '分组';
          if (x.kind === 'web') {
            const addr = node(row, 'input', undefined, 'addr');
            addr.ariaLabel = '固定地址';
            addr.placeholder = 'https://';
            addr.value = x.url;
            addr.oninput = () => {
              x.url = addr.value;
              changed(false);
            };
            addr.onchange = preview;
          }
          const ops = node(row, 'div', undefined, 'toolbar ops');
          node(
            ops,
            'small',
            { web: '网页', builtin: '内置', report: '报告' }[x.kind] + ' · ' + state(x),
            state(x) === '已显示' ? '' : 'warn',
          );
          for (const d of [-1, 1])
            btn(ops, d < 0 ? '上移' : '下移', () => {
              const m = items.indexOf(x),
                n = items.indexOf(list[i + d]);
              [items[m], items[n]] = [items[n], items[m]];
              changed();
            }).disabled = !list[i + d];
          btn(ops, x.enabled ? '隐藏' : '显示', () => {
            x.enabled = !x.enabled;
            changed();
          });
          if (x.kind !== 'builtin')
            btn(ops, '移除', () => {
              if (confirm('仅从当前首页移除，不删除应用和数据。')) {
                items = items.filter((y) => y !== x);
                changed();
              }
            });
        });
      }
    }
    async function request(action, extra = {}) {
      if (pending) return;
      pending = true;
      accounts.disabled = true;
      el('Editor').inert = true;
      el('Bar').inert = true;
      try {
        const data = await api('desk-' + action, { account: user.id, epoch: user.epoch, ...extra });
        if (action === 'list' || action === 'save' || action === 'import') {
          saved = data;
          items = structuredClone(data.items);
          dirty = false;
          msg(action === 'save' ? '已保存，请刷新手机工作台。' : '');
        } else {
          saved.sources = data.sources;
          saved.states = data.states;
          msg('来源已更新。首页修改需要另行保存。');
        }
        el('Editor').hidden = el('Bar').hidden = false;
        draw();
      } catch (e) {
        msg(e.message);
      } finally {
        pending = false;
        accounts.disabled = false;
        el('Editor').inert = false;
        el('Bar').inert = false;
      }
    }
    accounts.onchange = async () => {
      if (dirty && !confirm('放弃未保存的修改并切换账号？')) {
        accounts.value = user.id;
        return;
      }
      dirty = false;
      user = meta.accounts.find((x) => x.id === accounts.value);
      el('Editor').hidden = el('Bar').hidden = true;
      if (user) await request('list');
      else msg('请选择微信账号。');
    };
    kind.onchange = types;
    el('Add').onclick = () => {
      if (kind.value === 'builtin') {
        const x = items.find((x) => x.id === target.value);
        if (x) x.enabled = true;
        else items.push({ ...meta.defaults.find((x) => x.id === target.value) });
        changed();
        return;
      }
      if (kind.value === 'report' && (!target.value || items.some((x) => x.sourceId === target.value)))
        return msg('请先登记并授权尚未添加的报告。');
      const r = kind.value === 'report';
      items.unshift({
        id: crypto.randomUUID(),
        kind: kind.value,
        enabled: true,
        group: r ? 'work' : 'apps',
        ...(r
          ? { label: target.selectedOptions[0].textContent, sourceId: target.value, icon: '📊' }
          : { label: '', url: '', icon: '🌐' }),
      });
      changed();
      Array.from(el('Rows').querySelectorAll('input[type=text]'))
        .find((x) => !x.value)
        ?.focus();
    };
    el('Save').onclick = () => request('save', { items, revision: saved.revision });
    el('Undo').onclick = () => {
      items = structuredClone(saved.items);
      dirty = false;
      msg('已撤销');
      draw();
    };
    el('Restore').onclick = () => {
      for (const x of meta.defaults) if (!items.some((y) => y.id === x.id)) items.push({ ...x });
      changed();
    };
    el('Register').onclick = () => {
      const label = prompt('报告名称');
      if (label) request('register', { label });
    };
    window.addEventListener('beforeunload', (e) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
    el('Tab').onclick = async () => {
      switchTab('desk');
      if (pending) return;
      try {
        meta = await api('desk-accounts', {});
        el('Role').textContent = '主管理端 · 可编辑';
        accounts.replaceChildren();
        option(accounts, '', '请选择已绑定微信');
        for (const a of meta.accounts)
          option(
            accounts,
            a.id,
            (a.name || '未命名') +
              ' · ' +
              a.id +
              ' · ' +
              (a.state === 'online' ? '在线' : a.state === 'expired' ? '授权过期' : '离线'),
          );
        if (user && meta.accounts.some((a) => a.id === user.id && a.epoch === user.epoch)) {
          accounts.value = user.id;
          return;
        }
        user = undefined;
        el('Editor').hidden = el('Bar').hidden = true;
        if (meta.accounts.length === 1) {
          accounts.value = meta.accounts[0].id;
          await accounts.onchange();
        } else msg('请选择微信账号。');
      } catch (e) {
        accounts.replaceChildren();
        el('Editor').hidden = el('Bar').hidden = true;
        el('Role').textContent = '不可编辑';
        msg(e.message);
      }
    };
    if (location.hash === '#personal') el('Tab').click();
  }.toString() +
  ')();';
