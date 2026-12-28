import {isAbsolute} from 'node:path';
import {randomBytes} from 'node:crypto';

const privateText=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]|\r(?!\n)|password|passwd|authorization|bearer|credential|access.?key|api.?key|token|secret|cookie|private.?key|connectionstring|\.pem\b|\.pfx\b|env:|证书|密文|签名|授权码|\.env\b|\.npmrc|\.ssh\b|密码|密钥|口令|凭据|验证码|令牌|[A-Za-z0-9_+/=-]{48,}|https?:\/\/[^/\s]*@/iu;
export function category(name){
 if(name==='Bash')return '终端命令';
 if(name==='apply_patch')return '文件修改';
 if(/^mcp__[a-zA-Z0-9_-]{1,100}__[a-zA-Z0-9_-]{1,120}$/.test(name))return 'MCP 工具';
}
export function describe(detail){
 const {name,cwd,input}=detail??{},kind=category(name);
 if(typeof name!=='string'||!kind||typeof cwd!=='string'||!isAbsolute(cwd)||cwd.length>400||/[\n\r\t]/.test(cwd)||
    !input||typeof input!=='object'||Array.isArray(input))return;
 let body;
 if(kind==='MCP 工具'){
  // Preserve every argument, including a tool's own description field.
  body=JSON.stringify(input,null,2);
 }else{
  if(Object.keys(input).some(k=>k!=='description'&&k!=='command'&&!(name==='Bash'&&k==='sandbox_permissions'&&input[k]==='require_escalated')))return;
  body=input.command;
  if(typeof body!=='string'||!body.trim())return;
  if(name==='apply_patch'&&!/^\*\*\* Begin Patch\r?\n[\s\S]*\n\*\*\* End Patch\s*$/.test(body))return;
 }
 if(Buffer.byteLength(body)>20000||privateText.test(body)||privateText.test(cwd)||privateText.test(name))return;
 return {name,kind,cwd,body,scope:input.sandbox_permissions==='require_escalated'&&name==='Bash'?'沙箱外执行':'按原请求执行'};
}
export const pageKey=()=>randomBytes(24).toString('hex');
