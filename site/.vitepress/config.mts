import {existsSync,readFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitepress';
import type MarkdownIt from 'markdown-it';

const site=resolve(dirname(fileURLToPath(import.meta.url)),'..'),base='/Arena-1/';
const LOBBY='https://arena-1-match.sergiudm.chatgpt.site/';

// Width and height in the HTML keep long pages from jumping while their pictures load.
function pictureSize(src:string):[number,number]|null{
  const file=resolve(site,'public',decodeURI(src).replace(/^\//,''));if(!existsSync(file))return null;
  const b=readFileSync(file);
  if(src.endsWith('.png'))return [b.readUInt32BE(16),b.readUInt32BE(20)];
  if(src.endsWith('.svg')){const box=/viewBox="[\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+)"/.exec(b.toString('utf8'));return box?[+box[1],+box[2]]:null;}
  if(/\.jpe?g$/.test(src))for(let i=2;i<b.length-9;){if(b[i]!==0xff)return null;const m=b[i+1];if(m>=0xc0&&m<=0xc3)return [b.readUInt16BE(i+7),b.readUInt16BE(i+5)];i+=2+b.readUInt16BE(i+2);}
  return null;
}

// Three habits of these pages become structure: a picture alone in a paragraph is a figure, an italic paragraph right
// after it is its caption, and "1. " at the start of a step heading is drawn as an armour plate.
function arenaMarkdown(md:MarkdownIt){
  md.core.ruler.push('arena',state=>{
    const t=state.tokens,ink=(i:number)=>(t[i]?.children||[]).filter(c=>!(c.type==='text'&&!c.content.trim())&&c.type!=='softbreak');
    for(let i=0;i<t.length;i++){
      if(t[i].type==='heading_open'&&t[i].tag==='h2'){
        const first=t[i+1].children?.[0],step=first&&/^(\d+)\. (.*)$/.exec(first.content);
        if(step&&first){const plate=new state.Token('html_inline','',0);plate.content=`<span class="step ignore-header" aria-hidden="true">${step[1]}</span>`;first.content=step[2];t[i+1].children!.unshift(plate);}
      }
      if(t[i].type!=='paragraph_open'||t[i].hidden)continue;
      const picture=ink(i+1);if(picture.length!==1||picture[0].type!=='image')continue;
      const image=picture[0],size=pictureSize(image.attrGet('src')||'');
      if(size){image.attrSet('width',String(size[0]));image.attrSet('height',String(size[1]));}
      t[i].tag='figure';t[i].attrSet('class','shot');t[i+2].tag='figure';
      const text=ink(i+4);
      if(t[i+3]?.type==='paragraph_open'&&text[0]?.type==='em_open'&&text.findIndex(c=>c.type==='em_close')===text.length-1){
        t[i+3].tag=t[i+5].tag='figcaption';t[i+4].children=text.slice(1,-1);
        const [close]=t.splice(i+2,1);t.splice(i+5,0,close);
      }
    }
  });
  const open=md.renderer.rules.table_open,close=md.renderer.rules.table_close;
  md.renderer.rules.table_open=(tokens,i,o,e,self)=>'<div class="table-scroll">'+(open?open(tokens,i,o,e,self):self.renderToken(tokens,i,o));
  md.renderer.rules.table_close=(tokens,i,o,e,self)=>(close?close(tokens,i,o,e,self):self.renderToken(tokens,i,o))+'</div>';
}

export default defineConfig({
  title:'Arena-1',description:'机器人策略对战平台 Arena-1 的使用文档：看懂 RMUC 2027 和 2026，亲自驾驶，编写 Python 策略指挥整队。',lang:'zh-CN',base,
  cleanUrls:true,lastUpdated:true,appearance:'dark',
  head:[
    ['link',{rel:'icon',type:'image/svg+xml',href:base+'favicon.svg'}],
    ['meta',{name:'theme-color',content:'#08090b'}],
    ['meta',{property:'og:type',content:'website'}],['meta',{property:'og:site_name',content:'Arena-1'}],
    ['meta',{property:'og:image',content:'https://rm-arena.github.io/Arena-1/art/card.jpg'}],
    ['meta',{name:'twitter:card',content:'summary_large_image'}],
  ],
  sitemap:{hostname:'https://rm-arena.github.io/Arena-1/'},
  markdown:{
    theme:{light:'vitesse-light',dark:'vitesse-dark'},image:{lazyLoading:true},config:arenaMarkdown,
    container:{tipLabel:'提示',warningLabel:'注意',dangerLabel:'警告',infoLabel:'说明',detailsLabel:'展开'},
    codeCopyButtonTitle:'复制代码',
  },
  themeConfig:{
    nav:[
      {text:'认识比赛',link:'/guide/what-is-arena',activeMatch:'^/guide/(what-is-arena|rules-2027|seasons|robots|glossary)'},
      {text:'使用指南',link:'/guide/getting-started',activeMatch:'^/guide/(getting-started|online|matches|pilot|replays|settings|performance|features|faq)'},
      {text:'策略开发',link:'/guide/strategies',activeMatch:'^/guide/(strategies|library|cli)'},
      {text:'参与开发',link:'/guide/development',activeMatch:'^/(guide/development|development/|license)'},
      {text:'实战演示',link:'/demo'},
      {text:'在线大厅',link:LOBBY},
    ],
    sidebar:[
      {text:'认识比赛',items:[{text:'从零认识 Arena-1',link:'/guide/what-is-arena'},{text:'2027 规则图解',link:'/guide/rules-2027'},{text:'2027 与 2026 对照',link:'/guide/seasons'},{text:'机器人型号',link:'/guide/robots'},{text:'术语速查',link:'/guide/glossary'}]},
      {text:'使用指南',items:[{text:'安装与第一场比赛',link:'/guide/getting-started'},{text:'在线对战',link:'/guide/online'},{text:'对战与观战',link:'/guide/matches'},{text:'第一视角驾驶',link:'/guide/pilot'},{text:'录像、回放与复盘',link:'/guide/replays'},{text:'战场设置与自定义',link:'/guide/settings'},{text:'卡顿与比赛日志',link:'/guide/performance'},{text:'常见问题',link:'/guide/faq'},{text:'实战演示',link:'/demo'}]},
      {text:'策略开发',items:[{text:'开发第一份策略',link:'/guide/strategies'},{text:'策略库与排行榜',link:'/guide/library'},{text:'命令行与强化学习',link:'/guide/cli'}]},
      {text:'参与开发',items:[{text:'从源码运行',link:'/guide/development'},{text:'系统架构',link:'/development/architecture'},{text:'构建与发布',link:'/development/releases'},{text:'许可证与素材',link:'/license'}]},
    ],
    socialLinks:[{icon:{svg:'<svg viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>'},link:'https://github.com/RM-Arena/Arena-1',ariaLabel:'GitHub 仓库'}],
    editLink:{pattern:'https://github.com/RM-Arena/Arena-1/edit/main/site/:path',text:'在 GitHub 上编辑此页'},
    search:{provider:'local',options:{
      miniSearch:{options:{
        // Chinese has no spaces between words, so the default tokenizer turns a whole sentence into one term. Pairs of
        // characters make any two-character word findable.
        tokenize:(text:string)=>{const out:string[]=[];for(const [run] of text.toLowerCase().matchAll(/[a-z0-9_.+-]+|[\u3400-\u9fff]+/g)){if(run.length<2||run.charCodeAt(0)<0x3400)out.push(run);else for(let i=0;i<run.length-1;i++)out.push(run.slice(i,i+2));}return out;},
      },searchOptions:{combineWith:'AND',fuzzy:false,prefix:true,boost:{title:4,titles:2,text:1}}},
      translations:{button:{buttonText:'搜索文档',buttonAriaLabel:'搜索文档'},modal:{displayDetails:'显示详细内容',resetButtonTitle:'清空',backButtonTitle:'返回',noResultsText:'没有找到',footer:{selectText:'打开',navigateText:'切换',closeText:'关闭'}}},
    }},
    outline:{label:'本页内容',level:[2,3]},
    docFooter:{prev:'上一页',next:'下一页'},
    notFound:{title:'这一页不在场上',quote:'链接可能已经改名。用顶部导航或搜索找找看。',linkText:'回到首页',linkLabel:'回到首页'},
    sidebarMenuLabel:'目录',returnToTopLabel:'返回顶部',lastUpdated:{text:'最后更新',formatOptions:{dateStyle:'long',forceLocale:true}},
    darkModeSwitchLabel:'外观',lightModeSwitchTitle:'切换到浅色',darkModeSwitchTitle:'切换到深色',langMenuLabel:'语言',skipToContentLabel:'跳到正文',
  },
});
