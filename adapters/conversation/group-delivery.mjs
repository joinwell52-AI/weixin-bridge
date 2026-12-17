import { setTimeout as delay } from 'node:timers/promises';

export function failureText(err,stage) {
  const code=String(err?.message??'');
  if (/codex_desktop_closed|codex_not_installed|^ENOENT/.test(code)) return '宿主未启动或未安装';
  if (/host_session_mismatch|invalid_codex_thread|ambiguous_codex_thread|thread\/read/.test(code)) return '会话不可用或无法确认';
  if (/host_refused|model_refused/.test(code)) return '模型明确拒绝了此请求';
  if (code==='host_turn_failed') return '模型执行失败';
  if (code==='route_disconnected') return '线路已断开';
  if (stage==='started') return /timeout|unconfirmed/.test(code)?'模型处理超时':'处理已开始，读取结果失败';
  if (stage==='queued'||stage==='waiting') return '已提交给桌面会话，但未能取回答案，请在电脑端查看原对话';
  if (stage==='dispatch') return '入队结果未确认，未重复提交';
  if (code==='codex_probe_timeout') return 'Codex 桌面检测超时，未提交';
  if (code==='codex_probe_failed') return 'Codex 桌面检测失败，未提交';
  if (/host_connection_failed|host_disconnected|host_timeout/.test(code)) return '连接宿主失败';
  return '未能确认会话或入队';
}

// Retry only known transient pre-dispatch faults. Once dispatch starts, only read the same turn.
export async function reliableAsk(ask,target,input,opts) {
  let dispatched=!!opts.recover;
  const options={...opts,onDispatch:()=>{dispatched=true;opts.onDispatch?.();},
    onQueued:(...args)=>{dispatched=true;opts.onQueued?.(...args);}};
  try {return await ask(target,input,options);}
  catch(err){
    if(opts.stopSignal?.aborted || !/^host_(?:connection_failed|disconnected|timeout)(?::|$)/.test(err.message))throw err;
    await delay(350,undefined,{signal:opts.stopSignal});
    return ask(target,input,{...options,recover:dispatched});
  }
}
