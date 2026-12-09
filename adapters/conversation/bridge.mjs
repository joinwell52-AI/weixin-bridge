import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { defaultLanguage, localize } from '../../core/language.mjs';
import { confirmedConversationModel, conversationLabel, conversationScope, isCurrentWindowListening,
  conversationTargetKey as targetKey } from './config.mjs';
import { hostConnectionCode, hostConnectionMessage } from './connection-errors.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hashEvent = id => createHash('sha256').update(id).digest('hex').slice(0, 12);
const codexQueueNoticeDelay = 5000;
const sessionChoiceWindow = 5 * 60_000;
const archiveCommand = /^(?:(?:(?:把)?(?:刚才的|这个|这份)?(?:文件|附件|图片))?(?:保存|存)到我的文件(?:夹)?|save to my files|\/save-file)[。！.!]?$/iu;
const workbenchCommand = /^(?:(?:打开)?(?:微信桥|我的)?工作台(?:呢|在哪(?:里)?)?|\/workbench|open workspace)[？?。！.!]?$/iu;
const cfmWorkbenchCommand = /^(?:(?:打开\s*)?(?:(?:CFM|CodeFlowMu|我的)\s*)?工作台(?:呢|在哪(?:里)?)?|\/workbench|open workspace)[？?。！.!]?$/iu;
const cfmLineCommand = /^(?:(?:查看|切换)?(?:我的)?(?:线路|路线)(?:列表|呢|在哪(?:里)?)?|(?:我的)?对话列表|会话列表|任务列表|\/sessions|普通聊天|(?:我选|选择|选|切到)\s*[1-9]\d*)[？?。！.!]?$/iu;
const welcomeCommand = /^(?:发(?:一下|一次)?\s*)?欢迎语(?:呢)?[？?。！.!]?$/u;
const myFilesCommand = /^(?:(?:打开)?我的文件|\/files|my files)[。！.!]?$/iu;
const helpCommand = /^(?:帮助|使用说明|微信桥(?:帮助|(?:使用)?说明)|\/help)[。！.!]?$/iu;
const sessionsCommand = /^(?:会话列表|(?:我的)?对话列表|(?:我的)?线路(?:列表)?|\/sessions)[。！.!]?$/iu;
const permanentDeliveryErrors = ['not_found', 'not_bound', 'no_reply_context', 'invalid_content', 'invalid_arguments', 'origin_denied', 'conflict'];
const pendingDelivery = state => state === 'queued' || state === 'sending';

function mobileReply(output) {
  const links = new Map();
  const collect = (raw, label) => {
    const parsed = URL.parse(raw);
    if (links.size === 3 || parsed?.protocol !== 'https:' || parsed.username || parsed.password ||
        parsed.href.length > 2048 || links.has(parsed.href)) return;
    const title = label?.trim().slice(0, 160);
    links.set(parsed.href, { type: 'link', url: parsed.href,
      ...(title && !/:\/\/|\bwww\./i.test(title) && { title }) });
  };
  const text = String(output ?? '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(/\[([^\]\r\n]+)\]\((<[^<>\r\n]+>|[^()\s<>]+)\)/gu, (_match, label, target) => {
      const url = target.startsWith('<') ? target.slice(1, -1) : target;
      collect(url, label);
      return label;
    })
    .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)[^\s<>]*/gi, raw => {
      collect(raw.replace(/[),.;，。；）]+$/u, ''));
      return '';
    })
    .replace(/[ \t]+$/gm, '')
    .trim();
  return { text, links: [...links.values()] };
}

export function createConversationBridge({ store, channel, ask, account, conversation, targets, initialTarget,
  assistantName, welcomeMessage, askPreferredName = false, showHost = false, showModel = false, formShortcuts = {},
  language = defaultLanguage, saveMyFile, openMyFiles, openWorkbench, openHostWorkbench, openHostLine }) {
  const t = (chinese, english) => localize(language, chinese, english);
  const interrupted = t('上一轮中途断开。请先在电脑上核对原会话，再决定是否重发。',
    'The previous turn was interrupted. Check the original chat on your computer before resending.');
  const waitNotice = t('微信桥已收到，正在等待当前对话回复。', 'Weixin Bridge received your message and is waiting for the current chat to reply.');
  const attachmentNotice = t('微信桥已收到附件消息，正在等待当前对话处理。',
    'Weixin Bridge received your attachment and is waiting for the current chat to process it.');
  const queueNotice = t('这条消息正在排队，轮到后会在这里回复。', 'Your message is queued. I’ll reply here when it’s your turn.');
  const askName = t('我该怎么称呼你？可以回复「叫我小林」，以后也可以这样改称呼。',
    'What should I call you? Reply “Call me Alex” to set or change your name.');
  const botRemarkTip = t('想给我换个备注名，可以点这条微信会话右上角的设置，再点「…」里的「备注名」。',
    'To change my display name, open this chat’s settings in WeChat and edit my remark name.');
  const byName = new Map(targets.map(target => [target.name, target]));
  const sharesHostRoutes = targets.length > 1 && targets.some(target => target.hostManagesSessions === true);
  const forms = new Map(Object.entries(formShortcuts));
  const scope = conversationScope(account, conversation);
  const get = (category, id) => store.get(scope, category, id);
  const put = (category, id, value) => store.put(scope, category, id, value);
  const current = () => get('context', 'active')?.name ?? initialTarget;
  function recordQuickAction(id, text, name) {
    if (welcomeCommand.test(text)) {
      const preferredName = get('context','preferred_name');
      const greeting = preferredName
        ? t(preferredName + '，你好！我是' + (assistantName || '小桥') + '。很高兴再见到你。', 'Hi ' + preferredName + ', good to see you again.')
        : welcomeMessage || greetingText;
      put('message',id,{state:'reply',answer:[greeting,
        ...(askPreferredName && (!preferredName || !welcomeMessage) && !greeting.includes(askName) ? [askName] : []),
        ...(askPreferredName && !greeting.includes(botRemarkTip) ? [botRemarkTip] : [])].join('\n')});
      return true;
    }
    const target = byName.get(name);
    if(openHostLine&&target?.kind==='http-session-events'&&target.hostManagesSessions&&cfmLineCommand.test(text.normalize('NFKC'))){
      put('message',id,{state:'host_line',name,targetKey:targetKey(target),text});
      return true;
    }
    if (openHostWorkbench && cfmWorkbenchCommand.test(text) && target?.kind === 'http-session-events' &&
        /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/api\/connect\/weixin\/(?:ordinary|task|contact\/[a-f0-9]{32}\/chat)\/?$/iu.test(target.endpoint)) {
      put('message',id,{state:'host_workbench',name,targetKey:targetKey(target)});
      return true;
    }
    if (openWorkbench && workbenchCommand.test(text)) {
      put('message',id,{state:'workbench'});
      return true;
    }
    return false;
  }

  async function sendHostAction(id,item) {
    try {
      const target = byName.get(item.name);
      if (!target || targetKey(target)!==item.targetKey) throw new Error('workbench_target_changed');
      const requestId=hash([scope,id,item.state==='host_line'?'line':'workbench']);
      const output=item.state==='host_line' ? await openHostLine(target,requestId,item.text) : await openHostWorkbench(target,requestId);
      const {text,links} = mobileReply(output);
      put('message',id,{state:'reply',answer:links.length ? '' : text,links,workbenchLink:item.state==='host_workbench'});
    } catch {
      put('message',id,{state:'reply',answer:item.state==='host_line'
        ?t('线路暂时无法查询或切换，请稍后重试。','The route list or selection is unavailable. Try again shortly.')
        :t('小桥暂时打不开 CodeFlowMu 工作台。请检查这条线路是否仍连接。','I couldn’t open the CodeFlowMu workspace. Check whether this route is still connected.')});
    }
  }

  function showHelp(id) {
    const lines = [t('微信桥使用说明', 'Weixin Bridge guide')];
    if (openWorkbench) lines.push(t('「工作台」统一查看对话列表和我的文件。', '“/workbench” opens your conversations and My files in one place.'));
    lines.push(t('「对话列表」查看登记的对话，接着回复「我选2」可切到第 2 条。',
      '“/sessions” lists your registered conversations. Reply “I choose 2” to switch to the second.'));
    if (openMyFiles) lines.push(t('「我的文件」打开个人文件夹，可上传和下载。', '“/files” opens your personal folder to upload and download files.'));
    if (saveMyFile) lines.push(t('发附件后说「保存到我的文件」，微信桥会归档。', 'Send an attachment, then say “/save-file” to save it to My files.'));
    put('message', id, { state: 'reply', answer: lines.join('\n') });
  }

  function showSessions(id) {
    const names = [...byName.keys()];
    const choices = names.map((name, index) => {
      const target = byName.get(name);
      const status = target.kind !== 'current-window' ? '' : isCurrentWindowListening(store, scope, target)
        ? t(' · 已就绪', ' · Ready') : t(' · 未启动等待', ' · Waiting task inactive');
      return (index + 1) + '. ' + name + status;
    }).join('\n');
    put('context', 'session_choices', { names, expiresAt: Date.now() + sessionChoiceWindow });
    const taskHint = sharesHostRoutes
      ? t('\n进入 CodeFlowMu 后，发「任务列表」查看已授权任务。', '\nIn CodeFlowMu, send “任务列表” to list authorized tasks.')
      : '';
    put('message', id, { state: 'reply', answer: t(
      '当前对话：' + current() + '\n' + choices + '\n回复「我选」加序号，或发「切到 对话名」。',
      'Current chat: ' + current() + '\n' + choices + '\nReply “I choose” followed by the number, or send “/switch chat name”.'
    ) + taskHint });
  }

  function selectSession(id, selection) {
    if (!byName.has(selection)) {
      showSessions(id);
      return;
    }
    put('context', 'active', { name: selection });
    const target = byName.get(selection);
    const hint = target.kind === 'current-window' && !isCurrentWindowListening(store, scope, target)
      ? t('请先在该窗口启动微信等待。', 'Start waiting for WeChat in that window first.') : '';
    put('message', id, { state: 'reply', answer: t('已切到「' + selection + '」。', 'Switched to “' + selection + '”.') + hint });
  }
  const signature = (name, model) => conversationLabel(byName.get(name) ?? { name }, { assistantName, showHost, language, model });
  const greetingText = assistantName ? t('你好，我是' + assistantName + '。', 'Hi, I’m ' + assistantName + '.')
    : t('你好，微信桥已连接。', 'Hi, Weixin Bridge is connected.');
  const arrival = assistantName ? t(assistantName + '收到，稍后回复。', assistantName + ' received your message and will reply shortly.') : waitNotice;
  const attachmentArrival = assistantName ? t(assistantName + '收到附件，稍后回复。',
    assistantName + ' received your attachment and will reply shortly.') : attachmentNotice;
  const jobs = new Map();
  let bindingWelcomeState;
  const send = (id, requestId, content) => channel('weixin_send_message', {
    account_id: account, conversation_id: conversation, reply_to: id,
    request_id: requestId, content: typeof content === 'string' ? { type: 'text', text: content } : content
  });

  const saveDeliveries = (id, deliveries) => put('message', id, {
    state: deliveries.some(delivery => pendingDelivery(delivery.state)) ? 'delivering' : 'sent', deliveries
  });

  async function settleDeliveries(id, deliveries) {
    const updated = [];
    for (const delivery of deliveries) {
      if (!pendingDelivery(delivery.state)) {
        updated.push(delivery);
        continue;
      }
      try {
        const { state } = await channel('weixin_delivery_status', { account_id: account, delivery_id: delivery.id });
        updated.push({ ...delivery, state });
      } catch (error) {
        if (!permanentDeliveryErrors.includes(error.message)) throw error;
        updated.push({ ...delivery, state: 'unknown' });
      }
    }
    saveDeliveries(id, updated);
  }

  async function confirmWait(id, item, blocked) {
    let notice = get('wait_notice', id);
    if (item.receivedAt === undefined || notice === true || pendingDelivery(bindingWelcomeState)) return;
    if (typeof notice === 'string') notice = { message: notice, mentionsQueue: false };
    if (!notice) {
      let welcomeEvent = get('context', 'welcome_event');
      if (bindingWelcomeState !== 'accepted' && welcomeMessage && !welcomeEvent) {
        welcomeEvent = id;
        put('context', 'welcome_event', id);
      }
      const greeting = welcomeEvent === id && welcomeMessage;
      let message = greeting || (item.attachments?.length ? attachmentArrival : arrival);
      let showRemarkTip = Boolean(greeting && askPreferredName);
      // An iLink acceptance is not proof the phone displayed the unsolicited welcome.
      if (askPreferredName && !get('context', 'preferred_name')) {
        let promptEvent = get('context', 'name_prompt_event');
        if (!promptEvent) {
          promptEvent = id;
          put('context', 'name_prompt_event', id);
        }
        if (promptEvent === id) {
          message = (greeting || greetingText) +
            (item.attachments?.length ? '\n' + attachmentArrival : '') + '\n' + askName;
          showRemarkTip = true;
        }
      }
      if (showRemarkTip) message += '\n' + botRemarkTip;
      notice = { message: blocked ? message + '\n' + queueNotice : message, mentionsQueue: blocked };
      put('wait_notice', id, notice);
    }
    await sendNotice(id, 'wait', notice.message);
    if (notice.mentionsQueue) put('queue_notice', id, true);
    put('wait_notice', id, true);
  }

  async function sendNotice(id, suffix, message) {
    try {
      await send(id, hash([scope, id, suffix]), message);
    } catch (error) {
      if (!permanentDeliveryErrors.includes(error.message)) throw error;
    }
  }

  async function confirmQueue(id, job) {
    if (job?.waitingSince === undefined || Date.now() - job.waitingSince < codexQueueNoticeDelay ||
        get('queue_notice', id)) return;
    await sendNotice(id, 'queue', queueNotice);
    put('queue_notice', id, true);
  }

  async function prepareInput(id, item) {
    const references = [];
    let failures = 0;
    for (const attachment of item.attachments ?? []) {
      try {
        const file = await channel('weixin_download_attachment', {
          account_id: account, event_id: id, attachment_id: attachment.attachment_id
        });
        if (file.attachment_id !== attachment.attachment_id || file.type !== attachment.type ||
            typeof file.path !== 'string' || !isAbsolute(file.path) || /[\x00-\x1f\x7f]/u.test(file.path)) {
          throw new Error('invalid_attachment_result');
        }
        references.push((attachment.type === 'image' ? t('图片：', 'Image: ') : t('文件：', 'File: ')) + file.path);
      } catch {
        failures++;
      }
    }
    if (!item.text && !references.length) return null;
    if (failures) references.push(t(failures + ' 个附件下载失败。', 'Attachments that could not be downloaded: ' + failures));
    if (!references.length) return item.text;
    return [item.text, t('微信桥收到的本机附件，请读取后结合原对话处理。',
      'Weixin Bridge received these local attachments. Read them in the context of the original chat.'), ...references].filter(Boolean).join('\n');
  }

  async function sendPersonalLink(id, workbench) {
    try {
      const open = workbench ? openWorkbench : openMyFiles;
      const delivery = await open({ event: hashEvent(id), account_id: account });
      if (!delivery.delivery_id || delivery.state === 'failed') throw new Error('delivery_failed');
      saveDeliveries(id, [{ id: delivery.delivery_id, state: delivery.state }]);
    } catch {
      const answer = workbench
        ? t('暂时无法发出工作台入口。请稍后再发「工作台」。', 'Unable to send the workspace link. Try “/workbench” again shortly.')
        : t('暂时无法发出文件入口。请稍后再发「我的文件」。', 'Unable to send the files link. Try “/files” again shortly.');
      put('message', id, { state: 'reply', answer });
    }
  }

  async function archive(id, source) {
    let answer;
    try {
      const { name } = await saveMyFile({ event: hashEvent(source), account_id: account });
      if (typeof name !== 'string' || !name) throw new Error('invalid_archive_result');
      answer = t('已将「' + name + '」保存到「我的文件」。', 'Saved “' + name + '” to My files.');
    } catch (error) {
      switch (error.message) {
        case 'attachment_selection_required':
          answer = t('这条消息有多个附件。请单独发送要保存的附件，再发「保存到我的文件」。',
            'That message contains several attachments. Send the file separately and reply “Save to My files”.');
          break;
        case 'attachment_not_found':
        case 'original_wechat_event_not_found':
        case 'attachment_download_failed':
          answer = t('微信桥找不到或无法下载该附件，请重新发送后再保存。', 'Weixin Bridge could not fetch that attachment. Resend it and try again.');
          break;
        case 'files_quota_exceeded':
        case 'attachment_size_limit':
          answer = t('附件超过「我的文件」的单文件上限或剩余配额。', 'The attachment exceeds the file size or remaining storage limit.');
          break;
        default:
          answer = t('暂时无法保存附件，请稍后重试。', 'The attachment could not be saved. Please try again.');
      }
    }
    put('message', id, { state: 'reply', answer });
  }

  async function run(id, item, target, recover, job) {
    let answer;
    let model;
    let links;
    try {
      const cloud = target.kind === 'http-session-events';
      const hasCloudAttachment = cloud && item.attachments?.length;
      const input = recover && target.kind === 'current-window'
        ? item.hostQueued ? item.text ?? '' : await prepareInput(id, item)
        : recover || cloud ? item.text || null : await prepareInput(id, item);
      if (input === null) {
        answer = cloud ? t('这条云端对话支持文字消息，请补充文字后再发。',
          'This cloud chat accepts text messages. Send your request as text.')
          : t('附件下载失败，请在微信里重新发送。', 'The attachment could not be downloaded. Please resend it in WeChat.');
      } else {
        if (!recover) put('message', id, { ...item, state: 'running' });
        const onQueued = hostReceipt => put('message', id, { ...item, state: 'running', hostQueued: true,
          ...(hostReceipt && { hostReceipt }) });
        const onTurnState = state => {
          if (state === 'waiting' && get('message', id)?.hostQueued) job.waitingSince ??= Date.now();
          else delete job.waitingSince;
        };
        const onModel = showModel ? value => {
          model = confirmedConversationModel(value) ?? t('模型未确认', 'Model unconfirmed');
        } : undefined;
        const response = await ask(target, input, { eventId: id, recover, onQueued, onTurnState,
          sourceName: item.preferredName, hostReceipt: item.hostReceipt, onModel, language });
        if (model !== undefined) put('target_model', targetKey(target), confirmedConversationModel(model) ?? null);
        const mobile = mobileReply(response);
        links = mobile.links;
        answer = mobile.text || t('宿主已完成本轮，没有可发送的文字答复。', 'The host completed this turn without a text reply.');
        if (hasCloudAttachment) answer += '\n' + t('这条云端对话仅收到了文字。', 'The cloud chat received the text portion.');
      }
    } catch (error) {
      if (error.message === 'window_router_stopped') return;
      const connectionError = (target.kind === 'acp' || target.kind === 'cursor' || target.kind === 'http-session-events' ||
        target.kind === 'codex-queue') &&
        !recover && !get('message', id)?.hostQueued ? hostConnectionMessage(hostConnectionCode(error), language) : undefined;
      answer = error.message === 'host_window_offline'
        ? t('这个聊天窗口还没有开启微信等待，请在电脑上启动后再发。', 'This chat window is not waiting for WeChat. Start waiting in the window and try again.')
        : error.message === 'host_window_timeout'
        ? t('这个窗口未在本轮内返回答复，请在电脑上核对。', 'This window did not reply in time. Check the chat on your computer.')
        : error.message === 'host_session_busy'
        ? t('该宿主的会话正在运行，请等本轮结束后再发。', 'The host session is busy. Send your request after the current turn ends.')
        : error.message === 'host_session_interleaved'
          ? t('此会话同时收到其他来源的消息，本轮答复无法核对。', 'Messages from another client overlapped this turn. The reply could not be confirmed.')
          : error.message === 'host_thread_in_use'
        ? t('这段 Codex 对话正由另一个进程使用。请在电脑上释放该对话后重试。',
          'Another process is using this Codex chat. Release the chat on your computer and try again.')
        : connectionError ?? (recover ? interrupted : t('本轮未能确认结果。请在电脑上检查这段对话。', 'The reply could not be confirmed. Check the chat on your computer.'));
    }
    put('message', id, { ...item, state: 'reply', answer: (signature(item.name, model) + answer).slice(0, 4000),
      ...(links?.length && { links }) });
  }

  return {
    noteBindingWelcome: state => { bindingWelcomeState = state; },
    receive(event) {
      const id = event.event_id;
      if (event.account_id !== account || event.conversation_id !== conversation || !event.can_reply ||
          typeof id !== 'string' || get('message', id)) return;
      const text = event.content?.type === 'text' && typeof event.content.text === 'string' ? event.content.text.trim() : '';
      const attachments = (event.attachments ?? []).filter(attachment =>
        ['image', 'file'].includes(attachment.type) && typeof attachment.attachment_id === 'string');
      if (!text && !attachments.length) return;
      store.transaction(() => {
        const choices = get('context', 'session_choices');
        if (choices) put('context', 'session_choices', null);
        if (attachments.length) put('context', 'last_attachment_event', id);
        if (!attachments.length && helpCommand.test(text) && !forms.has(text)) {
          showHelp(id);
          return;
        }
        if (openMyFiles && !attachments.length && myFilesCommand.test(text) && !forms.has(text)) {
          put('message', id, { state: 'my_files' });
          return;
        }
        const hostManagesSessions = byName.get(current())?.hostManagesSessions === true;
        const named = !attachments.length && (/^切到\s*(.+)$/u.exec(text) ?? /^\/switch\s+(.+)$/iu.exec(text))?.[1];
        const numbered = !attachments.length && !forms.has(text) && choices?.expiresAt > Date.now() &&
          (/^我选\s*([1-9]\d?)$/u.exec(text) ?? /^i choose\s+([1-9]\d?)$/iu.exec(text))?.[1];
        const listsSessions = !attachments.length && sessionsCommand.test(text) &&
          (!forms.has(text) || text === '会话列表' || /^\/sessions$/iu.test(text));
        if (sharesHostRoutes && hostManagesSessions) {
          // The bridge owns the outer list. Once a task list is requested this snapshot has already been cleared.
          if (listsSessions) {
            showSessions(id);
            return;
          }
          if (byName.has(named) || numbered) {
            selectSession(id, byName.has(named) ? named : choices.names[Number(numbered) - 1]);
            return;
          }
        }
        if (!attachments.length && recordQuickAction(id, text, current())) return;
        if (archiveCommand.test(text)) {
          const source = get('context', 'last_attachment_event');
          if (saveMyFile && source) {
            put('message', id, { state: 'archive', source });
          } else {
            const answer = !saveMyFile
              ? t('微信桥的文件归档服务尚未接入。', 'Weixin Bridge file archiving is unavailable.')
              : t('请先在微信发送一个文件或图片，再发「保存到我的文件」。',
                'Send a file or image in WeChat, then reply “Save to My files”.');
            put('message', id, { state: 'reply', answer });
          }
          return;
        }
        let suppliedName;
        if (askPreferredName && !attachments.length) {
          suppliedName = (/^(?:请?叫我|我叫)\s*(.+)$/u.exec(text) ?? /^(?:please )?call me\s+(.+)$/iu.exec(text))?.[1]
            ?.trim().replace(/[！!。？?]+$/u, '').trim();
          const promptEvent = get('context', 'name_prompt_event');
          if (promptEvent && get('wait_notice', promptEvent) === true && !get('context', 'preferred_name') &&
              !get('context', 'name_prompt_answered') && !named && !numbered && !listsSessions && !forms.has(text)) {
            put('context', 'name_prompt_answered', true);
            if (/^(\p{Script=Han})\1$/u.test(text)) suppliedName ??= text;
          }
        }
        if (suppliedName && /^[\p{L}\p{M}\p{N} ·.'-]{1,24}$/u.test(suppliedName) && !/\bwww\./i.test(suppliedName)) {
          put('context', 'preferred_name', suppliedName);
          put('message', id, { state: 'reply', answer: t('好的，以后就叫你「' + suppliedName + '」。',
            'Got it. I’ll call you ' + suppliedName + '.') });
          return;
        }
        if (!hostManagesSessions && listsSessions) {
          showSessions(id);
          return;
        }
        if (!hostManagesSessions && (named || numbered)) {
          selectSession(id, named || choices.names[Number(numbered) - 1]);
          return;
        }
        const form = !attachments.length && forms.get(text);
        if (form) {
          const answer = form.expiresAt !== undefined && Date.now() >= form.expiresAt
            ? t('「' + form.title + '」的链接已过期。请发「重新打开' + text + '」，以便生成新链接。',
              'The link for “' + form.title + '” expired. Send “Reopen ' + text + '” to request a new link.')
            : { type: 'link', title: form.title, url: form.url };
          put('message', id, { state: 'reply', answer });
          return;
        }
        const name = current();
        const target = byName.get(name);
        if (!target) {
          showSessions(id);
          return;
        }
        put('message', id, { state: 'queued', name, targetKey: targetKey(target), text,
          ...(attachments.length && { attachments }), preferredName: get('context', 'preferred_name'), receivedAt: Date.now() });
      });
    },
    async tick() {
      const failures = [];
      for (let [id, item] of store.all(scope, 'message')) {
        if (item.state === 'sent') continue;
        if (item.state === 'delivering') {
          try { await settleDeliveries(id, item.deliveries); } catch (error) { failures.push(error); }
          continue;
        }
        if (item.state === 'queued' && !item.hostReceipt && !item.attachments?.length &&
            recordQuickAction(id,item.text,item.name)) item = get('message',id);
        const blocked = item.state === 'queued' && [...jobs.values()].some(job => job.key === item.targetKey);
        if (item.state === 'queued' || item.state === 'running') {
          try {
            await confirmWait(id, item, blocked);
            await confirmQueue(id, jobs.get(id));
          } catch (error) { failures.push(error); }
          item = get('message', id);
        }
        if (jobs.has(id)) continue;
        if (item.state === 'host_line' || item.state === 'host_workbench' || item.state === 'archive' || item.state === 'workbench' || item.state === 'my_files') {
          const completion = ['host_line','host_workbench'].includes(item.state) ? sendHostAction(id,item) : item.state === 'archive' ? archive(id, item.source) : sendPersonalLink(id, item.state === 'workbench');
          const job = { completion: completion.finally(() => jobs.delete(id)) };
          jobs.set(id, job);
          job.completion.catch(() => {});
          continue;
        }
        const target = byName.get(item.name);
        const recover = item.state === 'running';
        const canRecover = target?.kind === 'codex-queue' || target?.kind === 'current-window' ||
          (target?.kind === 'http-session-events' && item.hostReceipt);
        if (recover && !canRecover) {
          put('message', id, { state: 'reply', answer: signature(item.name) + interrupted });
          continue;
        }
        if (item.state === 'reply') {
          const deliveries = [];
          try {
            const append = receipt => deliveries.push({ id: receipt.delivery_id, state: receipt.state });
            if (item.answer) append(await send(id, hash([scope, id]), item.answer));
            for (const link of item.links ?? []) {
              try { append(await send(id, hash([scope, id, link.url]), link)); } catch (error) {
                if (!permanentDeliveryErrors.includes(error.message)) throw error;
                if (error.message !== 'origin_denied') deliveries.push({ state: 'failed' });
                else if (item.workbenchLink) append(await send(id, hash([scope,id,'workbench-origin']),
                  t('这个工作台的网址还没加入微信桥允许的来源，请在电脑端检查网关设置。',
                    'The workspace address is not yet approved in Weixin Bridge. Check the gateway settings.')));
              }
            }
            saveDeliveries(id, deliveries);
          } catch (error) {
            if (permanentDeliveryErrors.includes(error.message)) {
              saveDeliveries(id, [{ state: 'failed' }]);
            }
            failures.push(error);
          }
          continue;
        }
        if (!target || targetKey(target) !== item.targetKey) {
          put('message', id, { state: 'reply', answer: t('对话绑定已更新，请确认后重新发送。',
            'The linked chat has changed. Confirm it before resending your message.') });
          continue;
        }
        if ([...jobs.values()].some(job => job.key === item.targetKey)) continue;
        const job = { key: item.targetKey };
        jobs.set(id, job);
        job.completion = run(id, item, target, recover, job).finally(() => jobs.delete(id));
        job.completion.catch(() => {});
      }
      if (failures.length) throw failures[0];
    },
    idle: () => Promise.allSettled([...jobs.values()].map(job => job.completion))
  };
}
