import english from './en.json';

export type Language = 'zh' | 'en';
const catalog:Record<string,string> = english;
const han = /[\u3400-\u9fff]/;
const field = /\{(\d+)\}/g;

// Templates arrive already interpolated from the HUD, replay journal and API.
// Match literal delimiters, never compile input (including player names) as a
// regular expression. The longest fixed phrases take precedence over suffixes.
const formats = Object.entries(catalog).filter(([key])=>key.includes('{0}')).map(([key,value])=>{
  const parts = key.split(/\{\d+\}/);
  const anchor = parts.reduce((a,b)=>a.length>b.length?a:b);
  return {value,parts,anchor,weight:parts.join('').length};
}).sort((a,b)=>b.weight-a.weight);

function fields(source:string, parts:string[]){
  if(!source.startsWith(parts[0])||!source.endsWith(parts[parts.length-1]))return;
  const values:string[]=[];
  let pos=parts[0].length;
  for(let i=1;i<parts.length;i++){
    const end=i===parts.length-1?source.length-parts[i].length:source.indexOf(parts[i],pos);
    if(end<pos)return;
    values.push(source.slice(pos,end));
    pos=end+parts[i].length;
  }
  return values;
}

function lookup(text:string,depth=0):string{
  if(!han.test(text)||text.length>1024||depth>6)return text;
  const source=text.trim();
  if(Object.hasOwn(catalog,source))return text.replace(source,()=>catalog[source]);
  // Highlight captions combine a match summary with a separate event.
  if(source.includes('。')&&!source.endsWith('。')){
    const parts=source.split('。').map(part=>lookup(part,depth+1));
    if(parts.every(part=>!han.test(part)))return parts.join('. ');
  }
  if(source.startsWith('（')&&source.endsWith('）')){
    const inner=lookup(source.slice(1,-1),depth+1);
    if(!han.test(inner))return ' ('+inner+')';
  }
  for(const {parts,anchor,value} of formats){
    if(!source.includes(anchor))continue;
    const args=fields(source,parts);
    if(!args)continue;
    const rendered=args.map(arg=>lookup(arg,depth+1));
    return text.replace(source,()=>value.replace(field,(_,i)=>rendered[Number(i)]??''));
  }
  // Compound labels such as "红方 · 3 号" are assembled by several views.
  const pieces=source.split(/(\s+[·•|/]\s+|\s*，\s*|\s*：\s*|\s*、\s*|\s*；\s*|\s+)/);
  if(pieces.length>1){
    const translated=pieces.map((s,i)=>i%2?s:lookup(s,depth+1));
    if(translated.some((s,i)=>s!==pieces[i])){
      return text.replace(source,()=>translated.join('').replace(/[，、]/g,', ').replace(/：/g,': ').replace(/；/g,' · '));
    }
  }
  return text;
}

const cache=new Map<string,string>();
export function translate(text:string,language:Language):string {
  if(language!=='en'||!han.test(text))return text;
  if(Object.hasOwn(catalog,text))return catalog[text];
  const previous=cache.get(text);
  if(previous!==undefined)return previous;
  const result=lookup(text);
  if(text.length<240&&result!==text){
    if(cache.size>=1024)cache.clear();
    cache.set(text,result);
  }
  return result;
}
