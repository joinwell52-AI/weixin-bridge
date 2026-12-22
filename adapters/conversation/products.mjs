import {existsSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {RequestError} from '../../core/channel.mjs';

// Only a locally provisioned catalog for this binding can supply SKUs and prices.
export async function productSource({directory,epoch,identity,root}) {
  if (!epoch || !/^[a-zA-Z0-9_-]+$/u.test(epoch)) return {};
  const path=join(directory,'products',epoch,'catalog.json');
  if(typeof path!=='string'||!isAbsolute(path))throw Error('invalid_product_catalog_path');
  if(!existsSync(path))return {};
  const {readProductCatalog}=await import(pathToFileURL(join(root,'src/product.mjs')));
  const products=()=>{
    const catalog=readProductCatalog(path,identity);
    if(!catalog)throw Error('product_scope_denied');
    return catalog;
  };
  products();
  return {productCatalog:path,productEpoch:epoch,products};
}

export function productRequest(binding,event,args,language){
  if(!binding.allows(event.epoch)||event.group||binding.productEpoch!==event.epoch||!binding.products)
    throw new RequestError('product_catalog_unavailable');
  let catalog;
  try {catalog=binding.products()} catch {throw new RequestError('product_catalog_unavailable')}
  if(args.list_products===true)return {products:Object.entries(catalog).map(([source_ref,p])=>({
    source_ref,label:p.label,revision:p.revision,available:p.variants.some(v=>v.available)
  }))};
  const ref=args.product_ref;
  const p=Object.hasOwn(catalog,ref)&&catalog[ref];
  const initial=p&&p.variants.find(v=>v.available);
  if(!initial || /[\r\n]|:\/\/|\bwww\./i.test(p.label))throw new RequestError('product_unavailable');
  const en=language==='en';
  const refs=Object.keys(initial.match);
  const qty=['qty','quantity','count','units'].find(key=>!refs.includes(key));
  const labels=en?{color:'Color',size:'Size',paper:'Paper',style:'Style'}:
    {color:'颜色',size:'尺寸',paper:'内页',style:'款式',model:'型号',spec:'规格',capacity:'容量'};
  const fields=refs.map(key=>({ref:key,label:Object.hasOwn(labels,key)?labels[key]:key,type:'select',
    options:[...new Set(p.variants.map(v=>v.match[key]))],required:true}));
  fields.push({ref:qty,label:en?'Quantity':'数量',type:'number',required:true,integer:true,min:1,max:p.max_qty});
  return {title:p.label,fields,initial_values:{...initial.match,[qty]:1},
    product:{kind:'product',source_ref:ref,option_refs:refs,quantity_ref:qty}};
}
