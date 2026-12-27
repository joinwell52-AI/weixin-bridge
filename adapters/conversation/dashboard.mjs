// Use the pinned IPM contract both in tools/list and before any delivery.
const ipm = new URL('./src/schema.mjs',import.meta.resolve('instant-page-mcp/package.json'));
const {tools,validPageSpecification}=await import(ipm.href);
const spec=tools.find(t=>t.name==='generate_interaction_page').inputSchema.properties.specification.properties;
const allowed=new Set(['hero','chart','metrics','section','cards','link','narrative']);
const variants=spec.blocks.items.oneOf.filter(b=>allowed.has(b.properties.kind.const));
const text={type:'string',minLength:1,maxLength:80};
const rows={type:'object',additionalProperties:false,required:['kind','title','columns','rows'],properties:{
  kind:{const:'rows',type:'string'},title:text,
  columns:{type:'array',minItems:1,maxItems:12,items:text},
  rows:{type:'array',minItems:1,maxItems:50,items:{type:'array',minItems:1,maxItems:12,items:{type:'string',maxLength:500}}}
}};
export const dashboardSchema={type:'object',additionalProperties:false,required:['purpose','blocks'],properties:{
  purpose:spec.purpose,theme:spec.appearance.properties.theme,layout:spec.appearance.properties.layout,
  blocks:{...spec.blocks,items:{oneOf:[...variants,rows]}}
}};
const only=(obj,keys)=>obj && typeof obj==='object' && !Array.isArray(obj) && Object.keys(obj).every(k=>keys.includes(k));
export function dashboardSpec(args,locale){
  const d=args.dashboard;
  if(!only(args,['title','event','dashboard']) || !only(d,Object.keys(dashboardSchema.properties)) ||
    !Array.isArray(d.blocks) || !d.blocks.length || d.blocks.length>spec.blocks.maxItems) return;
  const fields=[],blocks=[],initial_values={};
  for(const b of d.blocks){
    if(allowed.has(b?.kind)){blocks.push(b);continue;}
    if(b?.kind!=='rows'||!only(b,Object.keys(rows.properties))||!Array.isArray(b.columns)||!b.columns.length||
      b.columns.length>12||!Array.isArray(b.rows)||!b.rows.length||b.rows.length>50||
      b.rows.some(row=>!Array.isArray(row)||row.length!==b.columns.length||row.some(v=>typeof v!=='string'||v.length>500))) return;
    const ref='report'+fields.length;
    const columns=b.columns.map((label,i)=>({ref:'col'+i,label,type:'text',readonly:true,max_length:500}));
    fields.push({ref,label:b.title,type:'table',columns,allow_add_remove:false,row_numbers:false,initial_rows:b.rows.length});
    initial_values[ref]=b.rows.map(row=>Object.fromEntries(row.map((v,i)=>[columns[i].ref,v])));
    blocks.push({kind:'input',field_ref:ref});
  }
  const page={title:args.title.trim(),purpose:d.purpose,blocks,actions:[],
    appearance:{theme:d.theme??'default',layout:d.layout??'wide',...(locale&&{locale})},
    ...(fields.length&&{fields,initial_values})};
  if(validPageSpecification(page))return page;
}
