const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const scope={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/releaseNotes.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,scope);
const parse=markdown=>JSON.parse(JSON.stringify(scope.exports.parseReleaseNotes(markdown)));

test('release notes keep headings, lists, bold, code and links in order',()=>{
 assert.deepEqual(parse('# Arena-1 v9.9.9\n\n首段。\r\n\n## 机器人\n\n- **登台阶。** 更稳。\n- 用 `seed` 重演\n\n[指南](https://example.com/a) · 完\n'),[
  {kind:'text',content:[{text:'首段。'}]},
  {kind:'heading',content:[{text:'机器人'}]},
  {kind:'list',items:[[{text:'登台阶。',bold:true},{text:' 更稳。'}],[{text:'用 '},{text:'seed',code:true},{text:' 重演'}]]},
  {kind:'text',content:[{text:'指南',href:'https://example.com/a'},{text:' · 完'}]},
 ]);
});

test('only https addresses become links, and markup stays text',()=>{
 for(const source of ['[x](javascript:alert(1))','[x](http://example.com)','<img src=x onerror=alert(1)>'])
  assert.deepEqual(parse(source),[{kind:'text',content:[{text:source}]}]);
});

test('the notes of the current version use only what the update dialog can show',()=>{
 const file=`docs/releases/v${require('../package.json').version}.md`,source=fs.readFileSync(file,'utf8');
 source.split(/\r?\n/).forEach((line,i)=>assert.doesNotMatch(line,/^\s*(\||```|>|\d+\. |!\[|[*+] |<)|^\s+- /,`${file}:${i+1} 使用了更新内容弹窗不支持的格式`));
 const blocks=parse(source),texts=blocks.flatMap(b=>b.kind==='list'?b.items:[b.content]).flat().map(p=>p.text);
 assert.ok(blocks.length>3);
 for(const text of texts)assert.doesNotMatch(text,/\*\*|`|\]\(/,`${file} 有未解析的标记：${text}`);
});
