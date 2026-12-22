import { open } from 'node:fs/promises';
import { article, verifiedArticle } from './offline-article.mjs';
import { createHash } from 'node:crypto';
import { readdirSync, writeFileSync, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { mediaLimit, imageSuffix, validFileName } from '../../core/media.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const officeParts={docx:'word/document.xml',xlsx:'xl/workbook.xml',pptx:'ppt/presentation.xml'};
const formats = new Map([['html','html'],['网页','html'],['pdf','pdf'],['word','docx'],['docx','docx'],['excel','xlsx'],['xlsx','xlsx'],
  ['ppt','pptx'],['pptx','pptx'],['markdown','md'],['md','md'],['csv','csv'],['txt','txt']]);
const suffix = name => extname(name).slice(1).toLowerCase();
const permitted = name => validFileName(name) && !/[\u202a-\u202e\u2066-\u2069]/u.test(name) &&
  formats.get(suffix(name)) === suffix(name);
const personalFile = name => validFileName(name) && !name.startsWith('.') && name.isWellFormed() && !/[\u202a-\u202e\u2066-\u2069]/u.test(name);
const personalVideo = name => /[.](mp4|mov|m4v|webm|mkv|avi|wmv|flv|mpg|mpeg|3gp|ts)$/iu.test(name);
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

function snapshot(workspace,{key,name,digest},personal=false) {
  const picture=personal && validFileName(name) && /[.](?:png|jpe?g|gif|webp)$/iu.test(name);
  const video = personal && suffix(name)==='mp4';
  if (personal ? !personalFile(name) : !permitted(name)) throw Error('invalid_output');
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
    // Unrecognized types and extensionless files travel as opaque bytes.
    if (personal && !picture && !video && !['html','pdf','docx','xlsx','pptx'].includes(ext)) return data;
    if (video) {
      const size = data.length >= 16 && data.readUInt32BE(0);
      if (size < 16 || size > data.length || data.toString('latin1',4,8) !== 'ftyp' ||
          !/(?:isom|iso[2-9]|mp4[12]|avc1|M4V |dash)/iu.test(data.toString('latin1',8,size)) ||
          !data.includes('moov') || !data.includes('mdat')) throw Error('invalid_video');
      return data;
    }
    if (picture) {
      if(imageSuffix(data) !== '.'+(ext==='jpeg'?'jpg':ext)) throw Error('invalid_image');
      return data;
    }
    // Only the verified WXBR template can also receive an online preview.
    if (ext==='html' ? !(personal ? /^\s*<(?:!doctype html|html\b)/iu.test(new TextDecoder('utf-8',{fatal:true}).decode(data)) : verifiedArticle(data)) : ext==='pdf' ? !data.subarray(0,5).equals(Buffer.from('%PDF-')) :
        officeParts[ext] ? data.readUInt32LE(0)!==0x04034b50 || !data.includes(officeParts[ext]) ||
          !data.includes('[Content_Types].xml') || data.includes('vbaProject.bin') :
        data.includes(0) || !new TextDecoder('utf-8',{fatal:true}).decode(data).trim()) throw Error('invalid_output');
    return data;
  } finally { closeSync(fd); }
}

function resolveIllustrations(doc,assets,question) {
  const used=new Set();
  const lookup=id=>{
    if(typeof id!=='string'||!assets.has(id)||used.has(id))throw Error('missing_artwork');
    used.add(id);
    const bytes=assets.get(id);
    const mime={'.png':'png','.jpg':'jpeg','.webp':'webp'}[imageSuffix(bytes)];
    if(!mime || bytes.length>mediaLimit)throw Error('invalid_image');
    return 'data:image/'+mime+';base64,'+bytes.toString('base64');
  };
  if(doc.coverRef)doc.cover=lookup(doc.coverRef);
  for(const s of doc.sections)if(s.imageRef)s.image=lookup(s.imageRef);
  const fresh=[...assets.keys()].filter(k=>/^new[1-3]$/.test(k)&&!used.has(k));
  if(!doc.cover&&fresh.length)doc.cover=lookup(fresh.shift());
  for(const s of doc.sections)if(fresh.length&&!s.image)s.image=lookup(fresh.shift());
  if(/不用配图|无需配图|不要配图|不要题图|无图版/iu.test(question))return;
  if(/题图|封面|\bcover\b/iu.test(question)&&!doc.cover)throw Error('missing_artwork');
  if(/配图|插图|illustration/iu.test(question)&&!doc.sections.some(s=>s.image))throw Error('missing_artwork');
  if(/图文|illustrated/iu.test(question)&&!doc.cover&&!doc.sections.some(s=>s.image))throw Error('missing_artwork');
}

export function roomFileRequest({event,target,targetKey,name,store,send,resumeOnly,personal=false,assets=new Map()}) {
  if (!send || target?.kind!=='codex-queue' || !target.workspace) return;
  const question=(event.content?.text??'').replace(/@[\p{L}\p{N}_-]+/gu,'').trim();
  if ((!personal && !question) || /不要发|别发|不用发|不要生成|无需发送|do not send|don't send/iu.test(question)) return;
  const type=personal && /mp4|视频|\bvideo\b/iu.test(question) ? 'mp4' : formats.get(question.match(/html|网页|pdf|docx|xlsx|pptx?|word|excel|markdown|csv|txt|\bmd\b/iu)?.[0].toLowerCase()) ?? (personal && /图文文章|在线文章|图文报告|在线阅读|(?:写|撰写|生成|创作|整理).{0,80}(?:文章|推文|稿件)|(?:write|draft|generate).{0,80}article/u.test(question) ? 'html' : undefined);
  if(type==='html' && /只要源码|只输出源码|不要附件|不要文件|只发源码|source code only/iu.test(question)) return;
  if (!personal && !type && !/文件|附件|文档|表格|演示文稿|\b(?:file|document)\b/iu.test(question)) return;
  const scope=personal ? personal : event.room.room_id, key=hash(JSON.stringify([scope,targetKey,name,event.event_id]));
  const index=hash(JSON.stringify([scope,targetKey,name]));
  const result=label=>'《'+label+(personal?'》已加入个人微信发送队列。':'》已加入群文件发送队列。');
  function deliver(ref) {
    const data=snapshot(target.workspace,ref,Boolean(personal));
    send(ref.name,data,personal && /[.](?:png|jpe?g|gif|webp)$/iu.test(ref.name)?'image':'file');
    return result(ref.name);
  }
  const repeat=(personal && /^(?:请)?(?:重发|补发|再发|再发一次)(?:上次的|刚才的)?(?:视频|mp4)[。！？?!]?$/iu.test(question)) || /^(?:请|麻烦|帮我)?(?:把|将)?(?:你做的|刚才的?|上次的?|刚做的|刚生成的|这份|那份)?(?:html|网页|pdf|docx|xlsx|pptx?|word|excel|markdown|md|csv|txt|文件|附件|文档|表格)(?:再|重新)?发(?:送)?(?:给大家|到群里?|给群里|一下|一次|出来)?(?:看看|一遍)?[。！？?!]?$/iu.test(question.replace(/\s/g,'')) ||
    /^(?:(?:请)?(?:再发|补发|重发|再发一次|发一下)\s*(?:刚才的?|上次的?)?\s*(?:html|网页|pdf|docx|xlsx|pptx?|word|excel|markdown|md|csv|txt|文件|附件|文档|表格)|(?:resend|send again) (?:the )?(?:html|pdf|file|document|xlsx|docx|pptx|csv|markdown))[。！？?!]?$/iu.test(question);
  if (repeat) {
    const ref=(personal && /视频/u.test(question) && store.get(scope,'public_file',index+':video')) || store.get(scope,'public_file',index+':'+(type??'latest'));
    return {reply:()=>{
      if (!ref && personal) return '当前个人线路没有可重发的匹配文件。';
      if(!ref) return '这位助手还没有在本群分享过匹配的文件。请在群里要求生成新文件，私聊里的文件需要先由本人分享。';
      if (personal && ref.library) return '大文件《'+ref.name+'》已保存，请发送「我的文件」获取下载入口。';
      try { return deliver(ref); } catch { return '原文件已变更、不可用或授权失效，未重新发送。'; }
    }};
  }
  if (!personal && !/生成|制作|写一篇|做成|打包|整理为|转成|做[一份个成]|帮我做|做个|导出|输出|整理成|写成|发给|发到|给我|提供|create|generate|export|make|send|write/iu.test(question)) return;
  if (personal) return personalOutputs({target,key,index,scope,store,send,question,type,resumeOnly});
  const descriptions=[];
  if(type==='html' && !assets.size && /图文|题图|封面|配图|插图|illustrat|cover/iu.test(question)){
    const previous=store.get(scope,'public_file',index+':html');
    if(previous?.art?.length){
      try {
        const html=snapshot(target.workspace,previous).toString();
        for(const [,encoded] of html.matchAll(/<img alt="" src="data:image\/(?:png|jpeg|webp);base64,([^"]+)">/gu)){
          const id='previous'+(assets.size+1);
          descriptions.push([id,previous.name,previous.art[assets.size]]);
          assets.set(id,Buffer.from(encoded,'base64'));
          if(assets.size===3)break;
        }
      } catch { /* A missing or changed prior article cannot supply artwork. */ }
    }
  }
  if(type==='html') return {
    onArticleImage(data) {
      for(let i=1;i<=3;i++)if(!assets.has('new'+i)){assets.set('new'+i,data);break;}
    },
    instruction:'用户需要单文件 HTML 文章。用户要求图文、题图、封面或配图时，不能用图表代替图片。可用内置生图工具生成所需图片，生成完仍需返回完整文章 JSON。用顶层 coverRef 指定题图，在需要配图的章节用 imageRef，按生成顺序填 new1、new2、new3，不重复。仅使用本轮生成图或微信桥列出的本群素材编号，禁止自行读取路径。'+
      '本群可用旧图编号：'+JSON.stringify(descriptions.length?descriptions:[...assets.keys()])+'。仅在主题相关时复用。由微信桥负责排版、计算器、保存和回传。无需你写入磁盘。禁止执行代码或输出 HTML 源码。只返回一个 JSON 对象，格式 {"title":"标题","summary":"导语","sections":[{"heading":"小标题","text":"正文","chart":[{"label":"类别","value":1}]}],"calculator":{"label":"净收入（元）","terms":[{"sign":1,"factors":[{"label":"数量","value":1},{"label":"单价","value":2}]},{"sign":-1,"factors":[{"label":"成本","value":1}]}]},"sources":"资料来源及日期"}。没有图片时不要编造编号。chart 为可选条形图，标明单位，无图表的章节可省略 chart。calculator 按需提供，各项为因子乘积，sign 取 1 或 -1。注明假设，不得编造数据。仅提供公开内容，不能包含外部资源、脚本或私有资料。',
    finish(answer) {
      try {
        const body=String(answer??'').trim().replace(/^```(?:json)?\s*/iu,'').replace(/\s*```$/u,'');
        const doc=JSON.parse(body);
        let bytes;
        try { resolveIllustrations(doc,assets,question); bytes=article(doc); }
        catch(error) {
          if(error.message==='missing_artwork')return '未取得要求的题图或配图，未发送缺图的 HTML。请让助手生成图片，或选用本群已分享的图片。';
          if(error.message==='article_too_large')return 'HTML 文章超过 16 MiB，未发送。请减少内嵌图片。';
          if(error.message==='invalid_chart')return 'HTML 图表格式有误，未发送。每节最多 40 项，没有图表可省略。';
          if(error.message==='invalid_image')return 'HTML 内嵌图片格式有误，未发送。仅支持 PNG、JPEG 和 WebP 数据。';
          if(error.message==='invalid_number')return 'HTML 图表或试算器数值无效，未发送。';
          if(['invalid_calculator','invalid_term'].includes(error.message))return 'HTML 试算器格式有误，未发送。';
          return 'HTML 文章的标题、章节或正文格式有误，未发送。';
        }
        const file=Array.from(doc.title.replace(/[^\p{L}\p{N}_-]+/gu,' ').trim()).slice(0,54).join('').trim() || '群聊文章';
        const candidate=file+(doc.cover?' 图文版':'')+'.html';
        const label=permitted(candidate)?candidate:'群聊文章.html';
        const path=join(folder(target.workspace,key,true),label);
        try { writeFileSync(path,bytes,{flag:'wx',mode:0o600}); } catch(e) { if(e.code!=='EEXIST')throw e; }
        const art=[...(doc.cover?['题图']:[]),...doc.sections.filter(s=>s.image).map(s=>s.heading)].slice(0,3);
        const ref={key,name:label,digest:hash(bytes),art};
        const message=deliver(ref);
        for(const ext of ['html','latest'])store.put(scope,'public_file',index+':'+ext,ref);
        return message;
      } catch(error) {
        if(error instanceof SyntaxError)return '助手返回的文章数据不是完整 JSON，未生成 HTML 文件。';
        if(['not_found','route_disconnected','no_room_recipient'].includes(error.message))return personal ? '个人线路已变化，未能投递 HTML 文件。' : '群聊授权或线路已变化，未能投递 HTML 文件。';
        if(['EACCES','EPERM','ENOSPC','invalid_output'].includes(error.code??error.message))return '本机无法保存或校验 HTML 文件，未发送。';
        return '未能确认 HTML 文件入队结果，请先核对投递记录。';
      }
    }
  };
  try { folder(target.workspace,key,!resumeOnly); } catch { return {reply:()=> '本轮文件目录不可用，未发送附件。'}; }
  return {
    instruction:'用户要求生成公开文件。Excel 直接发 .xlsx 原文件，微信可预览。除非用户明确要求 PDF，不要转 PDF，也不要因链接不支持而改格式。仅可用宿主文档工具在当前项目的 outputs/wxbr-'+key+
      '/ 目录创建本轮公开文件。只支持 PDF、DOCX、XLSX、PPTX、CSV、MD、TXT，单个不超过 16 MiB。生成成功后单独一行写 WXBR_FILE:文件名（含扩展名，不含目录）。微信桥负责发送，禁止读取其他目录或调用微信。未生成时说明原因。',
    finish(answer) {
      const file=String(answer??'').match(declaration)?.[1].trim();
      if (!file || !permitted(file) || (type && suffix(file)!==type))
        return personal ? '未收到本轮有效文件，未发送附件。' : '未收到本轮可发送的文件，群里没有收到附件。请确认当前模型具备文档生成工具。';
      try {
        const data=snapshot(target.workspace,{key,name:file});
        send(file,data);
        const ref={key,name:file,digest:hash(data)};
        for(const ext of [suffix(file),'latest'])store.put(scope,'public_file',index+':'+ext,ref);
        return result(file);
      } catch { return personal ? '文件校验或投递失败，请检查文件格式、16 MiB 限制和个人线路。' : '文件校验或投递失败，请检查本轮文件、16 MiB 大小限制和群聊授权。'; }
    }
  };
}

// Personal answers stay readable in the desktop thread. Render a second copy for
// WeChat only after the host has finished, never from a path in a chat message.
function personalArticle(text) {
  const lines=text.trim().split(/\r?\n/u);
  const title=lines[0].replace(/^#\s+/u,'').replaceAll('**','').trim();
  const titled=title && title.length<=180 && lines.length>1 && (/^#\s/u.test(lines[0]) || !lines[1].trim());
  if (titled) lines.shift();
  let heading='正文',part=[];
  const sections=[];
  function flush() {
    let body=part.join('\n').trim();
    while(body.length) {
      const cut=body.length>10000 ? 9999 : body.length;
      sections.push({heading,text:body.slice(0,cut)});
      body=body.slice(cut).trim();
    }
    part=[];
  }
  for(const line of lines) {
    const match=line.match(/^#{1,6}\s+(.{1,160})$/u);
    if(match){flush();heading=match[1];}
    else part.push(line);
  }
  flush();
  return {title:titled?title:'个人文章',sections};
}

// Hand off only this turn's regular files. Recheck identity after opening and after copying.
function largeOutput(workspace,key,name) {
  const dir=folder(workspace,key,false), path=join(dir,name);
  const before=lstatSync(path);
  if (before.size<=mediaLimit) return;
  if (!validFileName(name) || name.startsWith('.') || !before.isFile() || before.nlink!==1 ||
      relative(dir,realpathSync(path))!==name) throw Error('invalid_output');
  const unchanged = info => info.isFile() && info.nlink===1 && info.dev===before.dev && info.ino===before.ino &&
    info.size===before.size && info.mtimeMs===before.mtimeMs && info.ctimeMs===before.ctimeMs;
  return { name, size:before.size, async copyTo(destination) {
    const input=await open(path,'r');
    try {
      if(!unchanged(await input.stat()) || folder(workspace,key,false)!==dir || relative(dir,realpathSync(path))!==name)
        throw Error('changed_output');
      const ext=suffix(name);
      let tail=Buffer.alloc(0), total=0;
      const markers=new Set(ext==='mp4'?['moov','mdat']:Object.hasOwn(officeParts,ext)?[officeParts[ext],'[Content_Types].xml']:[]);
      for await(const chunk of input.createReadStream({autoClose:false,highWaterMark:512*1024,end:before.size-1})) {
        if(!total) {
          if(ext==='mp4' && (chunk.toString('latin1',4,8)!=='ftyp' || chunk.readUInt32BE(0)<16 ||
              chunk.readUInt32BE(0)>before.size || !/(?:isom|iso[2-9]|mp4[12]|avc1|M4V |dash)/iu.test(chunk.toString('latin1',8,chunk.readUInt32BE(0)))))throw Error('invalid_video');
          if(ext==='pdf' && chunk.toString('latin1',0,5)!=='%PDF-')throw Error('invalid_pdf');
          if(Object.hasOwn(officeParts,ext) && chunk.readUInt32LE(0)!==0x04034b50)throw Error('invalid_office');
          if(ext==='html' && !/^\s*<(?:!doctype html|html\b)/iu.test(chunk.toString('utf8')))throw Error('invalid_html');
          if(/^(png|jpe?g|gif|webp)$/u.test(ext) && imageSuffix(chunk)!=='.'+(ext==='jpeg'?'jpg':ext))throw Error('invalid_image');
        }
        const bytes=Buffer.concat([tail,chunk]);
        if(Object.hasOwn(officeParts,ext) && bytes.includes('vbaProject.bin'))throw Error('invalid_office');
        for(const marker of markers)if(bytes.includes(marker))markers.delete(marker);
        tail=bytes.subarray(-64);
        await destination.writeFile(chunk);
        total+=chunk.length;
      }
      if(markers.size || total!==before.size || !unchanged(await input.stat()) || !unchanged(lstatSync(path)))throw Error('changed_output');
    } finally { await input.close(); }
  }};
}

function personalOutputs({target,key,index,scope,store,send,question,type,resumeOnly}) {
  const workspace=target.workspace, assets=new Map(), sent=new Set();
  const wantsArticle=(type==='html' || !type && /公众号|推文|长文|文章|图文|article/iu.test(question)) &&
    /写|撰写|创作|生成|制作|整理|导出|做成|转成|create|generate|write|draft/iu.test(question);
  // Ordinary chats do not create empty directories.
  if (!resumeOnly && (type || /文件|附件|压缩包|\b(?:file|archive)\b/iu.test(question)) && /发|传|生成|制作|导出|创建|打包|写一篇|send|create|generate|export/iu.test(question)) {
    try { folder(workspace,key,true); } catch { /* The normal answer still works. */ }
  }
  function deliver(name,bytes,kind='file') {
    const digest=hash(bytes);
    const identity=kind==='image'?digest:name+':'+digest;
    if(sent.has(identity))return;
    send(name,bytes,kind);
    sent.add(identity);
    const ref={key,name,digest};
    for(const ext of [suffix(name),...(personalVideo(name)?['video']:[]),'latest'])store.put(scope,'public_file',index+':'+ext,ref);
  }
  const failed=[],large=[];
  return {
    large,
    noteSaved(source,stored) {
      for(const ext of [suffix(source.name),...(personalVideo(source.name)?['video']:[]),'latest'])store.put(scope,'public_file',index+':'+ext,{library:true,name:stored.name});
    },
    instruction:'若产生应交付的文件，请将成品放在项目 outputs/wxbr-'+key+'/ 下，微信桥自动回传。不限文件格式或扩展名，超过 16 MiB 自动存入「我的文件」并发送下载入口。只放用户要求交付的成品，视频请复制指定的原文件到本轮目录，不转码、不只回文件名。Excel 直接发 .xlsx 原文件，微信可预览。除非用户明确要求 PDF，不要转 PDF，也不要因链接不支持而改格式。回复格式遵循用户要求。'+
      (wantsArticle?'文章可直接用正常正文和标题，微信桥会另行排版。':''),
    onArticleImage(data) {
      if(sent.has(hash(data)))return;
      try {
        send('generated'+imageSuffix(data),data,'image');
        sent.add(hash(data));
      } catch {failed.push('图片');}
      if(assets.size<3 && imageSuffix(data)!=='.gif')assets.set('new'+(assets.size+1),data);
    },
    finish(output) {
      let answer=String(output??'').trim();
      // Finish legacy turns queued before the upgrade without requesting JSON again.
      let doc;
      if(wantsArticle && /^(?:\{|~~~json|\x60{3}json)/iu.test(answer)){
        try {
          const parsed=JSON.parse(answer.replace(/^(?:~~~|\x60{3})json\s*|\s*(?:~~~|\x60{3})$/giu,''));
          if(typeof parsed?.title==='string' && Array.isArray(parsed.sections) && parsed.sections.every(s=>typeof s?.text==='string')){
            doc=parsed;
            answer=[doc.title,doc.summary,...doc.sections.flatMap(s=>[s.heading,s.text])].filter(Boolean).join('\n\n');
          }
        }catch{}
      }
      const declared=answer.match(declaration)?.[1]?.trim();
      if(declared)answer=answer.replace(declaration,'').trim();
      let names=[],hasHtml=false,markdown;
      try { names=readdirSync(folder(workspace,key,false),{withFileTypes:true}).filter(entry=>!entry.isDirectory()).map(entry=>entry.name).sort(); }
      catch(e){if(e.code!=='ENOENT')failed.push('文件目录');}
      if(declared && !names.includes(declared))failed.push('指定文件');
      for(const name of names) {
        const image=/[.](?:png|jpe?g|gif|webp)$/iu.test(name);
        if(!personalFile(name))continue;
        try {
          const source=largeOutput(workspace,key,name);
          if(source){large.push(source);if(suffix(name)==='html')hasHtml=true;continue;}
          const bytes=snapshot(workspace,{key,name},true);
          deliver(name,bytes,image?'image':'file');
          if(suffix(name)==='html')hasHtml=true;
          if(suffix(name)==='md')markdown??=bytes.toString();
        }catch{failed.push(name);}
      }
      const longArticle=answer.length>500 && /^# .+/u.test(answer) && /^## .+/mu.test(answer);
      if((wantsArticle || longArticle) && !hasHtml && (doc || markdown || answer.length>=60 || /^#\s/u.test(answer)) && !/^(?:抱歉|很抱歉|请提供|请问|我无法|无法生成|I can’t|I cannot)/iu.test(answer)) {
        try {
          doc??=personalArticle(markdown||answer);
          resolveIllustrations(doc,assets,'');
          const data=article(doc);
          const base=Array.from(doc.title.replace(/[^\p{L}\p{N}_-]+/gu,' ').trim()).slice(0,54).join('');
          const name=base && permitted(base+'.html')?base+'.html':'个人文章.html';
          const path=join(folder(workspace,key,true),name);
          writeFileSync(path,data,{flag:'wx',mode:0o600});
          deliver(name,data);
          hasHtml=true;
        }catch{failed.push('文章');}
      }
      if(type==='mp4' && /发给|发我|发到|发送|传给|send/iu.test(question) && !names.some(personalVideo) && !sent.size && !large.length) failed.push('本轮目录没有视频原文件');
      const note=failed.length?'未能回传：'+failed.join('、').slice(0,180)+'。':sent.size && !answer?'已加入个人微信发送队列。':'';
      if(hasHtml && answer.length>3500)answer=answer.slice(0,300)+'…\n完整内容见 HTML 附件。';
      return [answer,note].filter(Boolean).join('\n\n');
    }
  };
}
