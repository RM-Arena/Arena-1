const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const catalog=require('../frontend/src/i18n/en.json');
function load(name,imports,globals={}){
  const src=fs.readFileSync('frontend/src/i18n/'+name+'.ts','utf8');
  const code=ts.transpileModule(src,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const scope={exports:{},require:n=>imports[n],...globals};
  vm.runInNewContext(code,scope);
  return scope.exports;
}
const {translate}=load('translate',{'./en.json':{default:catalog}});
test('English interface messages preserve all numbered fields and cover visible JSX text',()=>{
  const fields=s=>(s.match(/\{\d+\}/g)||[]).sort();
  for(const [zh,en] of Object.entries(catalog)){
    assert.ok(en.trim(),zh);
    assert.deepEqual(fields(en),fields(zh),zh);
    assert.equal(translate(zh,'zh'),zh);
  }
  const missing=new Set();
  for(const file of fs.readdirSync('frontend/src').filter(name=>name.endsWith('.tsx'))){
    const ast=ts.createSourceFile(file,fs.readFileSync('frontend/src/'+file,'utf8'),ts.ScriptTarget.Latest);
    function visit(node){
      if(ts.isJsxText(node)){
        const source=node.text.trim().replace(/\s+/g,' ');
        if(/[\u3400-\u9fff]/u.test(source)&&!Object.hasOwn(catalog,source))missing.add(source);
      }
      ts.forEachChild(node,visit);
    }
    visit(ast);
  }
  assert.deepEqual([...missing],[]);
});
test('HUD, practice and team names translate without touch to unknown text',()=>{
  assert.equal(translate('红方','en'),'Red');
  assert.equal(translate('红方 LLM 指挥官设置','en'),'Red LLM Commander settings');
  assert.equal(translate('Claude Opus 5.6 · 闪击','en'),'Claude Opus 5.6 · Blitz');
  assert.equal(translate('前哨控制点：红方完全控制','en'),'Outpost: full Red control');
  assert.match(translate('3 号有 2 次开火指令发出时无弹，离开补给区前先核对弹量。','en'),/3.*2.*ammo/);
  assert.equal(translate('自定义队名甲','en'),'自定义队名甲');
});
test('the renderer localizes labels but preserves commands, form values and original content',()=>{
  const storage=new Map(),saved=[];
  const globals={window:{arenaLanguage:{initial:'en',save:v=>saved.push(v)}},document:{documentElement:{},title:'Arena-1'},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}};
  const locale=load('locale',{react:{},'./translate':{translate}},globals);
  assert.equal(globals.document.documentElement.lang,'en');
  const {displayProps}=load('presentation',{react:require('react'),'./locale':locale});
  const props=Object.freeze({children:'比赛与回放',title:'回放',placeholder:'训练','aria-label':'战场设置',value:'红方',id:'红方',onClick:()=>1});
  const result=displayProps('button',props);
  assert.equal(result.children,'Replays');assert.equal(result.title,'Replay');
  assert.equal(result.placeholder,'Training');assert.equal(result['aria-label'],'Arena settings');
  for(const k of ['id','value','onClick'])assert.equal(result[k],props[k]);
  assert.equal(displayProps('pre',props).children,props.children);
  assert.equal(displayProps('button',{...props,translate:'no'}).children,props.children);
  assert.equal(displayProps(function Component(){},props),props);
  locale.setLanguage('zh');
  assert.equal(displayProps('button',props),props);
  assert.deepEqual(saved,['zh']);
  locale.setLanguage('en');
  assert.equal(storage.get('arena-1.language'),'en');
  const restarted=load('locale',{react:{},'./translate':{translate}},{...globals,window:{}});
  assert.equal(restarted.getLanguage(),'en');
  const privateWindow=load('locale',{react:{},'./translate':{translate}},{...globals,window:{},localStorage:null});
  assert.equal(privateWindow.getLanguage(),'zh');
  privateWindow.setLanguage('en');
  assert.equal(privateWindow.getLanguage(),'en');
});
test('multi-part highlights keep the team, target and damage values',()=>{
  const report='红方 7 号 哨兵全场 40 点伤害（对建筑 40），最高 5 秒 40 点，主要打在蓝方建筑。红方 7 号 哨兵在 5 秒内对蓝方前哨站造成 40 点结构伤害（2 次命中）';
  const text=translate(report,'en');
  assert.doesNotMatch(text,/[一-龥]/);
  assert.match(text,/Red #7 Sentry.*40.*Blue outpost/);
});
