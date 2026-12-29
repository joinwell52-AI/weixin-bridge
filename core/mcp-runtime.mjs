import { parentPort } from 'node:worker_threads';
import { version, instructions, tools, activate, dispatch, shutdown } from './mcp-business.mjs';

// Keep this private worker protocol compatible with already running launchers.
const pending = new Map();
parentPort.on('message', async ({ type, id, client, params }) => {
  if (type === 'cancel') return pending.get(id)?.abort();
  if (type === 'close') {
    shutdown();
    parentPort.close();
    return;
  }
  if (type === 'activate') {
    activate(client);
    parentPort.postMessage({ type:'active' });
    return;
  }
  if (type !== 'call') return;
  const controller = new AbortController();
  pending.set(id, controller);
  try {
    const result = await dispatch({params}, {signal:controller.signal});
    parentPort.postMessage({type:'result',id,result});
  } catch {
    parentPort.postMessage({type:'failure',id});
  } finally { pending.delete(id); }
});
parentPort.postMessage({ type:'ready', protocol:1, version, instructions, tools });
