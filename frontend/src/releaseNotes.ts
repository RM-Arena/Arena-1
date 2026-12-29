// The part of Markdown that docs/releases/*.md is written in: headings, lists, paragraphs, bold, code and links. Every
// line is a block, as on the GitHub release page. scripts/release_notes.test.cjs rejects anything else in the current notes.
export type Inline={text:string;bold?:true;code?:true;href?:string};
export type Block={kind:'heading'|'text';content:Inline[]}|{kind:'list';items:Inline[][]};
export type ReleaseNotes={version:string;markdown:string};

function inline(source:string):Inline[]{
  const parts:Inline[]=[];let end=0;
  for(const m of source.matchAll(/\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g)){
    if(m.index>end)parts.push({text:source.slice(end,m.index)});
    parts.push(m[1]?{text:m[1],bold:true}:m[2]?{text:m[2],code:true}:{text:m[3],href:m[4]});
    end=m.index+m[0].length;
  }
  if(end<source.length)parts.push({text:source.slice(end)});
  return parts;
}

export function parseReleaseNotes(markdown:string):Block[]{
  const blocks:Block[]=[];let list:Inline[][]|null=null;
  for(const line of markdown.split(/\r?\n/).map(l=>l.trim())){
    if(!line||line.startsWith('# '))continue; // The dialog already names the version.
    const item=/^- (.+)$/.exec(line);
    if(item){if(!list)blocks.push({kind:'list',items:list=[]});list.push(inline(item[1]));continue;}
    list=null;
    const heading=/^#{2,4} (.+)$/.exec(line);
    blocks.push(heading?{kind:'heading',content:inline(heading[1])}:{kind:'text',content:inline(line)});
  }
  return blocks;
}
