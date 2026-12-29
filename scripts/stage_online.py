"""Export a self-contained, game-only Docker build context; never upload a checkout."""
import gzip
import json
import shutil
import subprocess
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'build/online'
MODULES = """__init__ action_protocol battle_settings combat communication decks diagnostics engine
health models online online_battle online_server paths platform_support references referee robot_presets
runner sdk seasons showcase strategy_names strategy_sources submissions worker""".split()
SIM = """main lib interlocks penalties hardware robot_geometry physics physics/serial_legs physics/arms robot
pickup rulebook season2027 structures training_scenario vision""".split()
RUNTIME = """annotated-doc annotated-types anyio click fastapi h11 idna opentelemetry-api
pydantic pydantic-core starlette typing-extensions typing-inspection uvicorn websockets""".split()


def public_resources():
    config = json.loads((ROOT/'config/rules.json').read_text())
    arena = config['maps']['rmuc2027']
    assets = {arena['asset'], *arena['structure_assets'].values(), '/assets/energy-unit-ch4.glb',
              '/assets/outpost-2027.glb', '/assets/rune-2027.glb',
              '/assets/court-pvc-2027.png','/assets/court-concrete-2027.png',
              '/assets/audio/match-foley.wav','/brand/arena-1.png','/favicon.svg',
              '/assets/fonts/arena-plate-400.woff2','/assets/fonts/arena-plate-700.woff2'}
    for role in ['hero','engineer','infantry','aerial']:
        assets.add(f'/assets/robot-{role}.glb')
    for model in config['robot_designs'].values():
        if model['seasons']['2027']['legal']:
            assets.add(model['asset'])
            if model.get('drone'):
                assets.add(model['asset'].replace('/robot-', '/drone-'))
    return assets


def stage(dest):
    dest = dest.resolve()
    def copy(relative, output=None, pack=False):
        source = ROOT / relative
        if source.is_symlink() or not source.resolve().is_relative_to(ROOT):
            raise ValueError(f'Unsafe input {relative}')
        target = dest / (output or relative)
        if not target.resolve().is_relative_to(dest):
            raise ValueError(f'Unsafe output {target}')
        target.parent.mkdir(parents=True, exist_ok=True)
        if pack:
            compressed = gzip.compress(source.read_bytes(), compresslevel=7, mtime=0)
            if len(compressed) < source.stat().st_size*.91:
                target.with_name(target.name+'.gz').write_bytes(compressed)
                return
        shutil.copyfile(source, target)

    for name in MODULES:
        copy(f'rmuc_arena/{name}.py')
    for name in SIM:
        copy(f'simulation/src/{name}.rs')
    for f in ['config/rules.json','config/battle_settings.json','simulation/Cargo.toml',
              'simulation/Cargo.lock','simulation/build.rs','scripts/robot_policy_2027.py','LICENSE','THIRD_PARTY_NOTICES.md']:
        copy(f)
    for team in ('gemini4_neon', 'claude_opus56_blitz', 'gpt63_astra_persistent'):
        for name in ('strategy.py', 'manifest.json', 'profile.json'):
            copy(f'examples/2027/{team}/{name}')
    for name in ['Dockerfile','render.yaml']:
        copy('deploy/online/'+name,name)
    locked = tomllib.loads((ROOT / 'uv.lock').read_text())['package']
    versions = {p['name']:p['version'] for p in locked if p['name'] in RUNTIME and
                not any('< \'3.11\'' in m for m in p.get('resolution-markers',[]))}
    (dest/'requirements.txt').write_text(''.join(f'{name}=={versions[name]}\n' for name in sorted(RUNTIME)))
    assets = public_resources()
    for asset in assets:
        copy('frontend/public'+asset,'frontend/dist'+asset,pack=True)
    copy('build/online/web/online.html','frontend/dist/index.html')
    for path in (OUT/'web/assets').iterdir():
        copy(path.relative_to(ROOT), 'frontend/dist/assets/'+path.name,pack=True)
    for f in ('LICENSE','THIRD_PARTY_NOTICES.md'):
        copy(f,'frontend/dist/'+f)
    (dest/'README.md').write_text(
        '# Arena-1 Online\n\nNon-commercial robot AI match server for friends, adapted from '
        '[Arena-1](https://github.com/RM-Arena/Arena-1). Includes 2027 simulation, human '
        'and AI seats, online rooms, new models, field textures and original mechanical sounds. '
        'The desktop editor and user submissions are excluded. '
        'See [license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).\n')


if __name__ == '__main__':
    OUT.mkdir(parents=True,exist_ok=True)
    subprocess.run(['bun','run','vite','build','--config','frontend/vite.online.config.ts'],cwd=ROOT,check=True)
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        dest=Path(tmp)/'package'
        stage(dest)
        published=OUT/'package'
        if published.exists():
            shutil.rmtree(published)
        dest.rename(published)
        files=[p for p in published.rglob('*') if p.is_file()]
        print(f'{published}: {len(files)} files, {sum(p.stat().st_size for p in files)/2**20:.1f} MiB')
