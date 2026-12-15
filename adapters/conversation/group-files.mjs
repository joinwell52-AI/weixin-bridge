import { article, verifiedArticle } from './offline-article.mjs';
import { createHash } from 'node:crypto';
import { writeFileSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { mediaLimit, validFileName } from '../../core/media.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const officeParts={docx:'word/document.xml',xlsx:'xl/workbook.xml',pptx:'ppt/presentation.xml'};
const formats = new Map([['html','html'],['网页','html'],['pdf','pdf'],['word','docx'],['docx','docx'],['excel','xlsx'],['xlsx','xlsx'],
  ['ppt','pptx'],['pptx','pptx'],['markdown','md'],['md','md'],['csv','csv'],['txt','txt']]);
const suffix = name => extname(name).slice(1).toLowerCase();
const permitted = name => validFileName(name) && !/[\u202a-\u202e\u2066-\u2069]/u.test(name) &&
  formats.get(suffix(name)) === suffix(name);
const declaration = /^WXBR_FILE[：:]\s*([^\r\n]+)$/imu;

function folder(workspace, key, create) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('invalid_output');
  let dir = realpathSync(workspace);
  for (const part of ['outputs','wxbr-'+key]) {
    dir = join(dir,part);
    if (create) {
      try { mkdirSync(dir,{mode:0o700}); } catch (e) { if (e.code!=='EEXIST') throw e; }
    }
    if (!lstatSync(dir).isDirectory() || relative(dir,realpathSync(dir))) throw Error('invalid_output');
  }
  return dir;
}

function snapshot(workspace,{key,name,digest}) {
  if (!permitted(name)) throw Error('invalid_output');
  const dir=folder(workspace,key,false), path=join(dir,name), before=lstatSync(path);
  if (!before.isFile() || before.nlink!==1 || relative(dir,realpathSync(path))!==name) throw Error('invalid_output');
  const fd=openSync(path,'r');
  try {
    const stat=fstatSync(fd);
    if (stat.ino!==before.ino || stat.dev!==before.dev || stat.nlink!==1 ||
        stat.size<1 || stat.size>mediaLimit) throw Error('invalid_output');
    const data=Buffer.alloc(stat.size);
    for(let offset=0;offset<data.length;) {
      const n=readSync(fd,data,offset,data.length-offset,null);
      if(!n) throw Error('changed_output');
      offset+=n;
    }
    if (fstatSync(fd).mtimeMs!==stat.mtimeMs || (digest && hash(data)!==digest)) throw Error('changed_output');
    const ext=suffix(name);
    if (ext==='html' ? !verifiedArticle(data) : ext==='pdf' ? !data.subarray(0,5).equals(Buffer.from('%PDF-')) :
        officeParts[ext] ? data.readUInt32LE(0)!==0x04034b50 || !data.includes(officeParts[ext]) ||
          !data.includes('[Content_Types].xml') || data.includes('vbaProject.bin') :
        data.includes(0) || !new TextDecoder('utf-8',{fatal:true}).decode(data).trim()) throw Error('invalid_output');
    return data;
  } finally { closeSync(fd); }
}

export function roomFileRequest({event,target,targetKey,name,store,send,resumeOnly}) {
  if (!send || target?.kind!=='codex-queue' || !target.workspace) return;
  const question=(event.content?.text??'').replace(/@[\p{L}\p{N}_-]+/gu,'').trim();
  if (!question || /不要发|别发|不用发|不要生成|无需发送|do not send|don't send/iu.test(question)) return;
  const type=formats.get(question.match(/html|网页|pdf|docx|xlsx|pptx?|word|excel|markdown|csv|txt|\bmd\b/iu)?.[0].toLowerCase());
  if(type==='html' && /只要源码|只输出源码|不要附件|不要文件|只发源码|source code only/iu.test(question)) return;
  if (!type && !/文件|附件|文档|表格|演示文稿|\b(?:file|document)\b/iu.test(question)) return;
  const scope=event.room.room_id, key=hash(JSON.stringify([scope,targetKey,name,event.event_id]));
  const index=hash(JSON.stringify([scope,targetKey,name]));
  const result=label=>'《'+label+'》已加入群文件发送队列。';
  function deliver(ref) {
    const data=snapshot(target.workspace,ref);
    send(ref.name,data);
    return result(ref.name);
  }
  const repeat=/^(?:请|麻烦|帮我)?(?:把|将)?(?:你做的|刚才的?|上次的?|刚做的|刚生成的|这份|那份)?(?:html|网页|pdf|docx|xlsx|pptx?|word|excel|markdown|md|csv|txt|文件|附件|文档|表格)(?:再|重新)?发(?:送)?(?:给大家|到群里?|给群里|一下|一次|出来)?(?:看看|一遍)?[。！？?!]?$/iu.test(question.replace(/\s/g,'')) ||
    /^(?:(?:请)?(?:再发|补发|重发|再发一次|发一下)\s*(?:刚才的?|上次的?)?\s*(?:html|网页|pdf|docx|xlsx|pptx?|word|excel|markdown|md|csv|txt|文件|附件|文档|表格)|(?:resend|send again) (?:the )?(?:html|pdf|file|document|xlsx|docx|pptx|csv|markdown))[。！？?!]?$/iu.test(question);
  if (repeat) {
    const ref=store.get(scope,'public_file',index+':'+(type??'latest'));
    return {reply:()=>{
      if(!ref) return '这位助手还没有在本群分享过匹配的文件。请在群里要求生成新文件，私聊里的文件需要先由本人分享。';
      try { return deliver(ref); } catch { return '原文件已变更、不可用或授权失效，未重新发送。'; }
    }};
  }
  if (!/生成|制作|写一篇|做成|打包|整理为|转成|做[一份个成]|帮我做|做个|导出|输出|整理成|写成|发给|发到|给我|提供|create|generate|export|make|send|write/iu.test(question)) return;
  if(type==='html') return {
    instruction:'用户需要单文件 HTML 文章。由微信桥负责排版、计算器、保存和回传。无需你写入磁盘。禁止执行代码或输出 HTML 源码。只返回一个 JSON 对象，格式 {"title":"标题","summary":"导语","sections":[{"heading":"小标题","text":"正文","chart":[{"label":"类别","value":1}]}],"calculator":{"label":"净收入（元）","terms":[{"sign":1,"factors":[{"label":"数量","value":1},{"label":"单价","value":2}]},{"sign":-1,"factors":[{"label":"成本","value":1}]}]},"sources":"资料来源及日期"}。可在章节中用 image 字段嵌入已有可信公开的 PNG、JPEG 或 WebP data URI，无图片时不要编造。chart 为可选条形图，标明单位。calculator 按需提供，各项为因子乘积，sign 取 1 或 -1。注明假设，不得编造数据。仅提供公开内容，不能包含外部资源、脚本或私有资料。',
    finish(answer) {
      try {
        const body=String(answer??'').trim().replace(/^```(?:json)?\s*/iu,'').replace(/\s*```$/u,'');
        const doc=JSON.parse(body);
        const bytes=article(doc);
        const file=Array.from(doc.title.replace(/[^\p{L}\p{N}_-]+/gu,' ').trim()).slice(0,54).join('').trim() || '群聊文章';
        const label=permitted(file+'.html')?file+'.html':'群聊文章.html';
        const path=join(folder(target.workspace,key,true),label);
        try { writeFileSync(path,bytes,{flag:'wx',mode:0o600}); } catch(e) { if(e.code!=='EEXIST')throw e; }
        const ref={key,name:label,digest:hash(bytes)};
        const message=deliver(ref);
        for(const ext of ['html','latest'])store.put(scope,'public_file',index+':'+ext,ref);
        return message;
      } catch { return '未能确认 HTML 文件投递。请检查文章数据、文件大小和群聊授权。'; }
    }
  };
  try { folder(target.workspace,key,!resumeOnly); } catch { return {reply:()=> '本轮文件目录不可用，未发送附件。'}; }
  return {
    instruction:'用户要求生成公开文件。仅可用宿主文档工具在当前项目的 outputs/wxbr-'+key+
      '/ 目录创建本轮公开文件。只支持 PDF、DOCX、XLSX、PPTX、CSV、MD、TXT，单个不超过 16 MiB。生成成功后单独一行写 WXBR_FILE:文件名（含扩展名，不含目录）。微信桥负责发送，禁止读取其他目录或调用微信。未生成时说明原因。',
    finish(answer) {
      const file=String(answer??'').match(declaration)?.[1].trim();
      if (!file || !permitted(file) || (type && suffix(file)!==type))
        return '未收到本轮可发送的文件，群里没有收到附件。请确认当前模型具备文档生成工具。';
      try {
        const data=snapshot(target.workspace,{key,name:file});
        send(file,data);
        const ref={key,name:file,digest:hash(data)};
        for(const ext of [suffix(file),'latest'])store.put(scope,'public_file',index+':'+ext,ref);
        return result(file);
      } catch { return '文件校验或投递失败，请检查本轮文件、16 MiB 大小限制和群聊授权。'; }
    }
  };
}
