import { roomFileRequest } from './group-files.mjs';
import { imageSuffix } from '../../core/media.mjs';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { defaultLanguage, localize } from '../../core/language.mjs';
import { confirmedConversationModel, conversationLabel, conversationScope, isCurrentWindowListening,
  conversationTargetKey as targetKey } from './config.mjs';
import { hostConnectionCode, hostConnectionMessage } from './connection-errors.mjs';
import { helpCommand, myFilesCommand, preferredNameCommand, sessionsCommand, welcomeCommand, workbenchCommand } from '../../core/chat-commands.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hashEvent = id => createHash('sha256').update(id).digest('hex').slice(0, 12);
const noticeDelay = 10_000;
const sessionChoiceWindow = 5 * 60_000;
const archiveCommand = /^(?:(?:(?:把)?(?:刚才的|这个|这份)?(?:文件|附件|图片))?(?:保存|存)到我的文件(?:夹)?|save to my files|\/save-file)[。！.!]?$/iu;
const cfmWorkbenchCommand = /^(?:(?:打开\s*)?(?:(?:CFM|CodeFlowMu|我的)\s*)?工作台(?:呢|在哪(?:里)?)?|\/workbench|open workspace)[？?。！.!]?$/iu;
const cfmLineCommand = /^(?:(?:查看|切换)?(?:我的)?(?:线路|路线)(?:列表|呢|在哪(?:里)?)?|(?:我的)?对话列表|会话列表|任务列表|\/sessions|普通聊天|(?:我选|选择|选|切到)\s*[1-9]\d*)[？?。！.!]?$/iu;
const permanentDeliveryErrors = ['not_found', 'not_bound', 'no_reply_context', 'invalid_content', 'invalid_arguments', 'origin_denied', 'conflict'];
const pendingDelivery = state => state === 'queued' || state === 'sending';

function replyParts(answer) {
  if(typeof answer!=='string'||answer.length<=4000)return [answer];
  const parts=[];
  for(let start=0;start<answer.length;){
    let end=Math.min(answer.length,start+3950);
    if(end<answer.length){
      const newline=answer.lastIndexOf('\n',end-1);
      if(newline>start+2400)end=newline+1;
      const token = answer.slice(start,end).match(/[^\s<>]+$/u)?.[0];
      if (token && token.length < end-start && /:\/\/|www\./iu.test(token)) end -= token.length;
      if(/[\uD800-\uDBFF]/u.test(answer[end-1]))end--;
    }
    parts.push(answer.slice(start,end));start=end;
  }
  return parts.map((part,i)=>'【'+(i+1)+'/'+parts.length+'】'+part);
}

function mobileReply(output, inline = false) {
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
      if (inline && /^https?:\/\//iu.test(url)) return label === url ? url : label+' '+url;
      collect(url, label);
      return label;
    })
    .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|\bwww\.)[^\s<>]*/gi, raw => {
      if (inline) return raw;
      collect(raw.replace(/[),.;，。；）]+$/u, ''));
      return '';
    })
    .replace(/[ \t]+$/gm, '')
    .trim();
  return { text, links: [...links.values()] };
}

export function createConversationBridge({ store, channel, ask, account, conversation, targets, initialTarget, desktopTitle,
  assistantName, welcomeMessage, requestApproval, askPreferredName = false, showHost = false, showModel = false, formShortcuts = {},
  language = defaultLanguage, saveMyFile, openMyFiles, openWorkbench, openHostWorkbench, openHostLine, saveOutput, sendGenerated, onPersonalEvidence, routeActive, retryClock=Date.now }) {
  const t = (chinese, english) => localize(language, chinese, english);
  const interrupted = t('上一轮中途断开。请先在电脑上核对原会话，再决定是否重发。',
    'The previous turn was interrupted. Check the original chat on your computer before resending.');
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
  const current = () => desktopTitle ? initialTarget : get('context', 'active')?.name ?? initialTarget;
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
    if(requestApproval&&targets.some(target=>target.wechatApprovals===true))
      lines.push('',t('【操作授权】','Operation approval'),t('待授权 · 同意 · 拒绝（多项请加编号）','/pending · /approve · /deny (add a code for multiple requests)'));
    if (openWorkbench) lines.push('', t('【常用入口】', 'Quick access'), t('「工作台」查看对话和文件', '/workbench · Chats and files'));
    lines.push('', t('【切换对话】', 'Switch chats'), t('「对话列表」查看已登记的对话','/sessions · List chats'),
      t('「我选2」切换到第 2 条','I choose 2 · Switch to chat 2'));
    if (openMyFiles || saveMyFile) lines.push('',t('【文件】','Files'));
    if (openMyFiles) lines.push(t('「我的文件」上传或下载文件', '/files · Upload or download'));
    if (saveMyFile) lines.push(t('发附件后回复「保存到我的文件」', 'After sharing a file, send /save-file'));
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
    put('context', 'session_choices', { id, keys: names.map(name => targetKey(byName.get(name))),
      expiresAt: Date.now() + sessionChoiceWindow });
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
  const signature = (name, model) => conversationLabel(desktopTitle ? {...targets[0],name:desktopTitle()} : byName.get(name) ?? { name }, { assistantName, showHost, language, model });
  const greetingText = assistantName ? t('你好，我是' + assistantName + '。', 'Hi, I’m ' + assistantName + '.')
    : t('你好，微信桥已连接。', 'Hi, Weixin Bridge is connected.');
  const jobs = new Map();
  let bindingWelcomeState;
  const send = (id, requestId, content) => channel('weixin_send_message', {
    account_id: account, conversation_id: conversation, reply_to: id,
    request_id: requestId, content: typeof content === 'string' ? { type: 'text', text: content } : content
  });

  const saveDeliveries = (id, deliveries) => put('message', id, {
    ...(get('message',id)?.trace && {trace:get('message',id).trace}),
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

  const timers = new Map();
  function cancelNotice(id) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }

  async function notify(id,message,kind='wait') {
    try { await send(id,hash([scope,id,kind]),message); } catch { /* Best effort only. */ }
  }

  function scheduleNotice(id,item) {
    if (item.receivedAt === undefined || timers.has(id) || get('wait_notice',id) || get('queue_notice',id)) return;
    if (!pendingDelivery(bindingWelcomeState)) {
      let welcomeEvent = get('context', 'welcome_event');
      if (bindingWelcomeState !== 'accepted' && welcomeMessage && !welcomeEvent) {
        welcomeEvent = id;
        put('context', 'welcome_event', id);
      }
      const greeting = welcomeEvent === id && welcomeMessage;
      let message = greeting;
      let showRemarkTip = Boolean(greeting && askPreferredName);
      // An iLink acceptance is not proof the phone displayed the unsolicited welcome.
      if (askPreferredName && !get('context', 'preferred_name')) {
        let promptEvent = get('context', 'name_prompt_event');
        if (!promptEvent) {
          promptEvent = id;
          put('context', 'name_prompt_event', id);
        }
        if (promptEvent === id) {
          message = (greeting || greetingText) + '\n' + askName;
          showRemarkTip = true;
        }
      }
      if (showRemarkTip) message += '\n' + botRemarkTip;
      if (message) {
        put('wait_notice',id,true);
        void notify(id,message);
        return;
      }
    }
    const active=jobs.get(id);
    if(!active || active.waitingSince!==undefined)return;
    const timer=setTimeout(() => {
      timers.delete(id);
      try {
        const latest=get('message',id);
        if (!['queued','running'].includes(latest?.state) || get('wait_notice',id) || get('queue_notice',id)) return;
        const job=jobs.get(id);
        const queued=!job || job.waitingSince!==undefined;
        // 消息还在排队时不发任何提示，轮到自己并开始处理后才按需提示。
        if (queued) return;
        const message=t((assistantName || '微信桥')+'正在处理，请稍候。',(assistantName || 'Weixin Bridge')+' is working on your message.');
        put('wait_notice',id,true);
        void notify(id,message);
      } catch { /* A failed notice must never interrupt the answer. */ }
    }, Math.max(0,active.processingSince+noticeDelay+1-Date.now()));
    timer.unref?.();
    timers.set(id,timer);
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

  async function deliverReply(id,item) {
    const deliveries = [...(item.mediaReceipts ?? [])];
    try {
      const append = receipt => deliveries.push({ id: receipt.delivery_id, state: receipt.state });
      if (item.answer) {
        const parts=replyParts(item.answer);
        for(let i=0;i<parts.length;i++){
          const key=hash(i===0?[scope,id]:[scope,id,'part',i]);
          const previous=item.partReceipts?.[i];
          if(previous){deliveries.push(previous);continue;}
          append(await send(id,key,parts[i]));
          if(parts.length>1){
            (item.partReceipts??=[]).push(deliveries.at(-1));
            put('message',id,item);
          }
        }
      }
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
      throw error;
    }
  }

  async function run(id, item, target, recover, job) {
    const mediaReceipts=[];
    const tracked=!!desktopTitle && target.kind==='codex-queue';
    const trace=tracked ? (item.trace ?? {at:item.receivedAt??Date.now(),phase:'preflight',submitted:recover?'unknown':'no',queued:!!item.hostQueued}) : null;
    if(trace){
      item.trace=trace;
      if(!recover)trace.phase='preflight';
    }
    function mark(phase, values={}) {
      if(!trace)return;
      Object.assign(trace,values,{phase,ms:Math.max(0,Date.now()-trace.at)});
      put('message',id,{...get('message',id),trace});
    }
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
        // Only a known pre-dispatch check may be replayed after a restart.
        const desktop=target.kind==='codex-queue' && !!desktopTitle;
        if (!recover) put('message', id, { ...item, state: 'running', beforeDispatch:desktop });
        const onDispatch=messageDigest=>{
          if(desktop && routeActive && !routeActive())throw Error('route_disconnected');
          if(desktop){
            if(target.wechatApprovals===true && /^[a-f0-9]{64}$/.test(messageDigest))item.queueDigest=messageDigest;
            Object.assign(trace,{phase:'dispatch',submitted:'unknown',ms:Date.now()-trace.at});
            put('message',id,{...item,state:'running',beforeDispatch:false});
          }
        };
        const onQueued = hostReceipt => {
          if(trace)Object.assign(trace,{phase:'queued',queued:true,submitted:'yes',ms:Date.now()-trace.at});
          put('message', id, { ...item, state: 'running', beforeDispatch:false, hostQueued: true,
          ...(hostReceipt && { hostReceipt }) }); };
        const onTurnState = state => {
          if(state==='started')mark('started',{submitted:'yes',started:true});
          if (state === 'waiting' && get('message', id)?.hostQueued) {
            job.waitingSince ??= Date.now();
            cancelNotice(id);
          } else if(job.waitingSince!==undefined) {
            delete job.waitingSince;
            job.processingSince=Date.now();
            if(!item.connectionNotice)scheduleNotice(id,item);
          }
        };
        const onModel = showModel ? value => {
          model = confirmedConversationModel(value) ?? t('模型未确认', 'Model unconfirmed');
        } : undefined;
        const personal = sendGenerated && target.kind==='codex-queue';
        const enqueue = (name,data,type='file') => {
          const digest=createHash('sha256').update(data).digest('hex');
          const request_id=hash([scope,id,target.sessionId,type,name,digest]);
          const receipt=sendGenerated({account_id:account,conversation_id:conversation,reply_to:id,
            request_id,content:{type,name}},data);
          if (!receipt?.delivery_id || ['failed','expired'].includes(receipt.state)) throw Error('delivery_failed');
          mediaReceipts.push({id:receipt.delivery_id,state:receipt.state});
        };
        const question=item.text??'';
        const autoReturn=personal && !/不要附件|不要文件|只要文字|只要文本|仅回答|只要源码|只输出源码|只发源码|不要生成|不要发|别发|不用发|无需发送|no attachment|text only|source code only|do not send|don't send/iu.test(question);
        const file=autoReturn &&
          roomFileRequest({event:{event_id:id,content:{text:question}},target,targetKey:target.sessionId,
            name:'personal',personal:'private-'+scope,store,send:enqueue,resumeOnly:recover});
        const approve=async(command,signal,mcp)=>{
          if(!requestApproval||target.wechatApprovals!==true||(!mcp&&current()!==item.name)||signal.aborted)return false;
          cancelNotice(id);
          const accepted=await requestApproval({account,conversation,event:id,label:item.name,command,...(mcp&&{mcp})},signal,mcp);
          return accepted===true&&!signal.aborted&&current()===item.name;
        };
        const output = file?.reply ? file.reply() : await ask(target, input, { eventId: id, approve, recover, ...(desktop && recover && {checkOnce:true}), onDispatch, onQueued, onTurnState,
          ...(personal && {onEvidence:onPersonalEvidence,deliveryHint:file?.instruction}),
          ...(autoReturn && {onGeneratedImage:data=>enqueue('generated'+imageSuffix(data),data,'image'),
            onArticleImage:file?.onArticleImage}),
          personalChat: true, sourceName: item.preferredName, hostReceipt: item.hostReceipt, onModel, language });
        mark('completed',{completed:true,submitted:'yes'});
        if (model !== undefined) put('target_model', targetKey(target), confirmedConversationModel(model) ?? null);
        let response=file?.finish ? file.finish(output) : output;
        if (personal && file?.large?.length) {
          const saved=[], errors=[];
          for (const source of file.large) {
            try {
              if (!saveOutput) throw Error('files_unavailable');
              const stored=await saveOutput(id,source);
              saved.push(stored.name);
              file.noteSaved(source,stored);
            } catch (e) {
              const reason=e.message==='attachment_size_limit'?t('超过单文件上限','size limit'):
                e.message==='files_quota_exceeded'?t('空间不足','quota exceeded'):
                e.message==='files_unavailable'?t('文件服务不可用','storage offline'):t('未能保存','save failed');
              errors.push(source.name+' ('+reason+')');
            }
          }
          if (saved.length) {
            let linked=false;
            try {
              const receipt=await openMyFiles({event:hashEvent(id),account_id:account});
              linked=Boolean(receipt?.delivery_id && !['failed','expired'].includes(receipt.state));
            } catch {}
            response+='\n'+t('大文件已保存到「我的文件」','Saved in My files')+' · '+saved.join('、')+'\n'+
              (linked?t('请打开「我的文件」链接下载原件。','Open the My files link to download.'):
                t('入口发送未确认，请发送「我的文件」获取下载链接。','Send /files for a new download link.'));
          }
          if(errors.length) response+='\n'+t('未能交付','Not delivered')+' · '+errors.join('、');
        }
        const mobile = mobileReply(response,true);
        links = mobile.links;
        answer = mobile.text || t('宿主已完成本轮，没有可发送的文字答复。', 'The host completed this turn without a text reply.');
        if (hasCloudAttachment) answer += '\n' + t('这条云端对话仅收到了文字。', 'The cloud chat received the text portion.');
      }
    } catch (error) {
      if (error.message === 'window_router_stopped' || (error.message==='route_disconnected' && routeActive && !routeActive())) return;
      const saved=get('message',id);
      const historical=tracked && !saved?.trace && recover;
      const unsent=saved?.beforeDispatch===true && !saved.hostQueued && !recover;
      const retries=(saved?.connectionRetries??0)+1;
      const code=String(error.message).split(':')[0];
      const reason=/^(?:codex_probe_timeout|codex_probe_failed|codex_desktop_closed|host_connection_failed|host_disconnected|host_timeout|host_queue_unconfirmed|host_connection_timeout|ETIMEDOUT|EPIPE|host_request_failed|host_approval_writer_busy|host_session_mismatch|host_approval_unavailable|host_turn_failed|model_refused)$/u.test(code)?code:'host_error';
      const transient=/^(?:codex_probe_timeout|codex_probe_failed|codex_desktop_closed|host_connection_failed|host_disconnected|host_timeout|host_queue_unconfirmed|host_connection_timeout|ETIMEDOUT|EPIPE|host_approval_writer_busy)$/u.test(reason);
      const pending=tracked && saved?.state==='running' && !trace.completed && !unsent &&
        !['host_turn_failed','model_refused','host_session_mismatch'].includes(reason);
      if(tracked && saved?.state==='running' && ((unsent && transient && retries<=2) ||
          (pending && retries<=60 && Date.now()-trace.at<3600000))) {
        mark(unsent?'retry':'verifying',{error:reason,retries});
        const notice=unsent?'reconnecting':'verifying';
        put('message',id,{...saved,state:unsent?'queued':'running',beforeDispatch:unsent,
          retryAt:retryClock()+Math.min(60000,5000*2**Math.min(retries-1,4)),
          connectionRetries:retries,connectionError:reason,connectionNotice:notice});
        cancelNotice(id);
        // 尚未提交的原问题由后台静默重试，不再推送“桌面检测超时/原问题已保存”一类提示。
        // 只有已经开始提交的消息才提示正在核对原回复，避免重复提交。
        if(!unsent && saved.connectionNotice!==notice){
          void notify(id,t('正在核对 Codex 原问题的回复，微信桥不会重复提交，请勿重发。',
            'Checking the original Codex reply without resubmitting. Please do not resend.'),notice);
        }
        return;
      }
      if(historical && pending){
        // Old builds could leave a stale running row forever. Don't push new notices into another chat on upgrade.
        put('message',id,{state:'unconfirmed',deliveries:[],trace:{...trace,phase:'unconfirmed',error:reason,ms:Date.now()-trace.at}});
        cancelNotice(id);
        return;
      }
      mark(trace?.completed?'delivery_error':unsent?'not_submitted':pending?'unconfirmed':'failed',{error:reason,retries:retries-1});
      const connectionError = (target.kind === 'acp' || target.kind === 'cursor' || target.kind === 'http-session-events' ||
        target.kind === 'codex-queue') &&
        !recover && !get('message', id)?.hostQueued ? hostConnectionMessage(hostConnectionCode(error), language) : undefined;
      answer = tracked && unsent && reason==='host_approval_writer_busy'
        ? t('未提交。桌面正在占用这段对话，微信桥无法接管审批。请在原桌面对话继续，或关闭该对话后重试。','Not submitted. The desktop owns this chat and approval cannot attach. Continue there or close the chat before retrying.')
        : tracked && unsent ? t('未提交。','Not submitted. ')+(connectionError??t('请检查桌面连接及审批设置后重试。','Check the desktop connection and approval settings before retrying.'))
        : tracked && pending ? t('原任务结果仍未确认，已停止查询。请核对桌面对话，勿重复发送。','Result unconfirmed. Polling stopped. Check the original thread before resending.')
        : tracked && trace.completed ? t('任务已完成，回传处理异常。请核对桌面原结果。','Task completed. Check the original desktop result.')
        : tracked && reason==='host_turn_failed' ? t('Codex 报告本轮任务失败，请在桌面核对。','Codex reported a failed turn. Check the desktop.')
        : error.message === 'host_window_offline'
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
    cancelNotice(id);
    put('message', id, { ...item, state: 'reply', answer: signature(item.name, model) + answer,
      ...(mediaReceipts.length && {mediaReceipts}), ...(links?.length && { links }) });
    await deliverReply(id,get('message',id));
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
        let numberedName;
        if (numbered) {
          const receipts = choices.id && get('message', choices.id)?.deliveries;
          const key = choices.keys?.[Number(numbered) - 1];
          const matches = [...byName].filter(([, target]) => targetKey(target) === key);
          if (matches.length === 1 && receipts?.length && receipts.every(d => d.state === 'accepted')) {
            numberedName = matches[0][0];
          }
          // selectSession refreshes the menu on missing, ambiguous or unconfirmed targets.
        }
        const listsSessions = !attachments.length && sessionsCommand.test(text) &&
          (!forms.has(text) || text === '会话列表' || /^\/sessions$/iu.test(text));
        if (sharesHostRoutes && hostManagesSessions) {
          // The bridge owns the outer list. Once a task list is requested this snapshot has already been cleared.
          if (listsSessions) {
            showSessions(id);
            return;
          }
          if (byName.has(named) || numbered) {
            selectSession(id, byName.has(named) ? named : numberedName);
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
          suppliedName = preferredNameCommand(text);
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
          selectSession(id, named || numberedName);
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
          ...(desktopTitle && target.kind==='codex-queue' && {trace:{at:Date.now(),phase:'received',submitted:'no'}}),
          ...(attachments.length && { attachments }), preferredName: event.preferred_name ?? get('context', 'preferred_name'), receivedAt: Date.now() });
      });
    },
    async tick() {
      let backlog;
      const failures = [], blocked=new Set();
      for (let [id, item] of store.all(scope, 'message')) {
        if (item.state === 'sent' || item.state==='unconfirmed') continue;
        if (item.state === 'delivering') {
          try { await settleDeliveries(id, item.deliveries); } catch (error) { failures.push(error); }
          continue;
        }
        if (['running','queued'].includes(item.state) && item.targetKey) {
          if (item.state==='running') backlog='busy';
          else backlog ??= 'queued';
          if(blocked.has(item.targetKey))continue;
          if(item.connectionNotice==='reconnecting')blocked.add(item.targetKey);
          if(item.retryAt>retryClock())continue;
        }
        if (item.state === 'queued' && !item.hostReceipt && !item.attachments?.length &&
            recordQuickAction(id,item.text,item.name)) item = get('message',id);
        if (item.state === 'queued' || item.state === 'running') {
          item = get('message',id);
          if (item.state === 'queued' || item.state === 'running') {if(!item.connectionNotice)scheduleNotice(id,item);}
          else if (item.state !== 'reply') continue;
        }
        if (jobs.has(id)) continue;
        if (item.state === 'host_line' || item.state === 'host_workbench' || item.state === 'archive' || item.state === 'workbench' || item.state === 'my_files') {
          const completion = ['host_line','host_workbench'].includes(item.state) ? sendHostAction(id,item) : item.state === 'archive' ? archive(id, item.source) : sendPersonalLink(id, item.state === 'workbench');
          const job = { completion: completion.finally(() => jobs.delete(id)) };
          jobs.set(id, job);
          job.completion.catch(() => {});
          continue;
        }
        const target = byName.get(item.name) ?? (desktopTitle && targets[0]);
        const recover = item.state === 'running' && item.beforeDispatch!==true;
        const canRecover = target?.kind === 'codex-queue' || target?.kind === 'current-window' ||
          (target?.kind === 'http-session-events' && item.hostReceipt);
        if (recover && !canRecover) {
          put('message', id, { state: 'reply', answer: signature(item.name) + interrupted });
          continue;
        }
        if (item.state === 'reply') {
          try { await deliverReply(id,item); } catch(error) { failures.push(error); }
          continue;
        }
        if (!target || targetKey(target) !== item.targetKey) {
          put('message', id, { state: 'reply', answer: t('对话绑定已更新，请确认后重新发送。',
            'The linked chat has changed. Confirm it before resending your message.') });
          continue;
        }
        if ([...jobs.values()].some(job => job.key === item.targetKey)) continue;
        const job = { key: item.targetKey, processingSince:Date.now() };
        jobs.set(id, job);
        if(!item.connectionNotice)scheduleNotice(id,item);
        job.completion = run(id, item, target, recover, job).finally(() => { cancelNotice(id); jobs.delete(id); });
        job.completion.catch(() => {});
      }
      if (failures.length) throw failures[0];
      return backlog;
    },
    stopNotices: () => { for(const id of timers.keys())cancelNotice(id); },
    idle: () => Promise.allSettled([...jobs.values()].map(job => job.completion))
  };
}
