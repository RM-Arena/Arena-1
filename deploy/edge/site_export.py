"""Prepare a deployment checkout from the tested edge release, never the working tree."""
import json
from pathlib import Path
import shutil
import sys

here = Path(__file__).resolve().parent
dest = Path(sys.argv[1]).resolve()
registry = json.loads((here/'dist/client/game/models.json').read_text())
if registry.get('realtime') == '/api/online/ws':
    raise ValueError('Sites requires a deployed --realtime-url or an explicit --http build')
manifest = dest / '.openai/hosting.json'
meta = json.loads(manifest.read_text())
assert meta['project_id'] and 'static' not in meta
meta['d1'] = 'DB'
manifest.write_text(json.dumps(meta, indent=2)+'\n')
for name in ['server','client','drizzle']:
    source = here / 'drizzle' if name == 'drizzle' else here / 'dist' / name
    if not source.is_dir():
        raise RuntimeError('Missing build inputs')
    if (dest/name).exists():
        shutil.rmtree(dest/name)
    shutil.copytree(source,dest/name)
(dest/'build.mjs').write_text("""import fs from 'node:fs';
fs.rmSync('dist',{recursive:true,force:true});
for (const p of ['server','client','.openai'])fs.cpSync(p,'dist/'+p,{recursive:true});
const version=JSON.parse(fs.readFileSync('dist/client/game/models.json','utf8')).build;
for (const p of ['.openai/hosting.json','server/index.js','client/game/'+version+'/arena.wasm','client/index.html'])fs.accessSync('dist/'+p);
""")
(dest/'package.json').write_text(json.dumps({'name':'arena-1-match','type':'module','private':True,
                                           'scripts':{'build':'node build.mjs'}},indent=2)+'\n')
(dest/'.gitignore').write_text('dist/\nnode_modules/\n.wrangler/\n.DS_Store\n')
(dest/'README.md').write_text("""# Arena-1 Online

Non-commercial robot AI matches with an invitation code. This standalone web edition uses a
cloud room and input service, per-player WebAssembly simulation and the stock Python controllers.
It is built from Arena-1's deploy/edge target. See LICENSE and client/THIRD_PARTY_NOTICES.md.
Only compiled client resources, engine and room service are included here.
""")
