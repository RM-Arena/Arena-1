"""Build the independent web edition with its original engine and preset source."""
from pathlib import Path
import argparse
import hashlib
import json
import os
import shutil
import subprocess
from urllib.parse import urlsplit
from package_policies import ROOT,build
from scripts.stage_online import public_resources

HERE=Path(__file__).resolve().parent
OUT=HERE/'dist'
CLIENT=OUT/'client'
GAME=CLIENT/'game'


def run(realtime='/api/online/ws'):
    if realtime and realtime != '/api/online/ws':
        url = urlsplit(realtime)
        if (url.scheme != 'wss' or not url.hostname or url.username is not None
                or url.password is not None or url.query or url.fragment or url.path != '/api/online/ws'):
            raise ValueError('Expected wss://<worker-host>/api/online/ws')
    if OUT.exists():
        shutil.rmtree(OUT)
    subprocess.run([str(ROOT/'node_modules/.bin/vite'),'build','--config',str(HERE/'vite.config.mjs')],cwd=HERE,check=True)
    # Reuse the exact stock-asset allowlist. Do not copy the general desktop build.
    for asset in public_resources():
        p=Path('frontend/public'+asset)
        if '..' in p.parts or not p.is_relative_to('frontend/public'):
            raise ValueError('Invalid asset')
        target=CLIENT/p.relative_to('frontend/public')
        target.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(ROOT/p,target)
    for name in ('LICENSE','THIRD_PARTY_NOTICES.md'):
        shutil.copyfile(ROOT/name,CLIENT/name)
    build(GAME)
    runtime=GAME/'runtime'
    runtime.mkdir()
    (GAME/'cards.json').rename(runtime/'cards.json')
    for f in ['match.mjs','simulation.mjs','cards.mjs']:
        shutil.copyfile(HERE/f,runtime/f)
    lib=runtime/'pyodide'
    lib.mkdir()
    for n in ('pyodide.mjs','pyodide.asm.js','pyodide.asm.wasm','python_stdlib.zip','pyodide-lock.json'):
        shutil.copyfile(HERE/'node_modules/pyodide'/n,lib/n)
    engine=Path(os.environ.get('CARGO_TARGET_DIR',HERE/'engine/target'))/'wasm32-unknown-unknown/release/arena_web.wasm'
    shutil.copyfile(engine,runtime/'arena.wasm')
    # A room must have a single engine and policy version even when a new
    # deployment lands while a previous client is still open.
    digest=hashlib.sha256((GAME/'models.json').read_bytes())
    for path in sorted(p for p in runtime.rglob('*') if p.is_file()):
        digest.update(path.relative_to(runtime).as_posix().encode())
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    version=digest.hexdigest()[:16]
    runtime.rename(GAME/version)
    registry=json.loads((GAME/'models.json').read_text())
    registry['build']=version
    if realtime:
        registry['realtime']=realtime
    (GAME/'models.json').write_text(json.dumps(registry,ensure_ascii=False,separators=(',',':')))
    (CLIENT/'online').mkdir(exist_ok=True)
    shutil.copyfile(CLIENT/'index.html',CLIENT/'online/index.html')
    (OUT/'server').mkdir(exist_ok=True)
    (OUT/'server/index.js').write_text((HERE/'room.mjs').read_text()+'\nexport default handle('+(GAME/'models.json').read_text()+');\n')
    (CLIENT/'THIRD_PARTY_NOTICES.md').open('a').write('\nThe independent web edition uses Pyodide 0.29.3 (MPL-2.0) unmodified. Source, license and Python runtime notices: https://github.com/pyodide/pyodide/tree/0.29.3 . The online changes provide controller synchronization, friend rooms and a WebAssembly engine.\n')
    print('engine build',version,'size',engine.stat().st_size,'bytes')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    transport=parser.add_mutually_exclusive_group()
    transport.add_argument('--realtime-url',default='/api/online/ws',help='Room WebSocket endpoint for split hosting')
    transport.add_argument('--http',action='store_true',help='Build the original D1 polling edition')
    args=parser.parse_args()
    run(None if args.http else args.realtime_url)
