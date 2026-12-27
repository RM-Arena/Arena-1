"""Pack the original robot-sport foley reels into one gapless PCM bank.

Usage: python assets/audio/build_match_foley.py build/foley/masters
Requires numpy, scipy and soundfile only when changing the source material.
The game ships the completed bank and a sample-accurate cue table.
"""
import argparse
import hashlib
import json
from functools import lru_cache
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, resample_poly, sosfilt

ROOT = Path(__file__).resolve().parents[2]
RATE = 32000


def build(folder):
    @lru_cache(None)
    def source(reel):
        x, rate = sf.read(folder / f"{reel}.wav", always_2d=True)
        if rate != 48000:
            raise ValueError(f"{reel} must be the 48 kHz source")
        return resample_poly(x.mean(axis=1), 2, 3)

    def layer(reel, start, end, level=1, speed=1, low=65, high=12500, tail=.024):
        x = source(reel)[round(start*RATE):round(end*RATE)]
        x = sosfilt(butter(2, (low, high), fs=RATE, btype='band', output='sos'), x)
        if speed != 1:
            x = resample_poly(x, 100, round(speed*100))
        n = min(len(x)//2, round(RATE*tail))
        if n:
            x[-n:] *= np.linspace(1, 0, n)**2
            x[:20] *= np.linspace(0, 1, 20)
        return x * level / max(.000001, abs(x).max())

    table, parts = {}, []
    cursor = 0

    def add(name, x):
        nonlocal cursor
        table[name] = (cursor, len(x))
        parts.extend([x, np.zeros(640)])
        cursor += len(x) + 640

    def cue(name, *layers):
        x = np.zeros(max(round(delay*RATE) + len(y) for delay, y in layers))
        for delay, y in layers:
            offset = round(delay*RATE)
            x[offset:offset+len(y)] += y
        # Preserve the transient peaks of hard nylon and the body of hollow steel.
        x = np.tanh(x*1.32)
        add(name, x * .88 / abs(x).max())

    def loop(name, reel, start, end, low, high, fade=.16):
        x = layer(reel, start, end, low=low, high=high, tail=0)
        n = round(fade*RATE)
        t = np.linspace(0, np.pi/2, n)
        x[-n:] = x[-n:]*np.cos(t) + x[:n]*np.sin(t)
        x = x[n:]
        add(name, x*min(.9/abs(x).max(), .145/np.sqrt(np.mean(x*x))))

    pops = [.165, 1.826, 4.043, 6.24, 6.887, 7.306, 7.71]
    large = [9.955, 11.832, 13.714]
    metal = [.602, 2.912, 4.562, 6.228, 8.819]
    taps = [.208, 2.886]
    bumps = [6.376, 8.577, 11.312, 14.69]
    for i, at in enumerate(pops[:5]):
        # Feed pawl, compression, exit and short wheel chatter are one action.
        cue(f'ball{i}',
            (0, layer('launcher', at, at+.093, .85, [1.12, 1.03, .98, 1.23, 1.09][i])),
            (.018, layer('launcher', at+.104, at+.24, .67, 1.33)),
            (.005, layer('contact', bumps[i%4], bumps[i%4]+.135, .4, 1.46, high=2900)))
    for i, at in enumerate(large):
        cue(f'heavy{i}',
            (0, layer('launcher', at, at+.28, .85, .96+i*.07)),
            (.005, layer('launcher', pops[i], pops[i]+.11, .86, .83)),
            (.009, layer('steel', metal[i], metal[i]+.53, .53, 1.44, high=5200, tail=.16)))
    for i, at in enumerate(metal):
        t = taps[i%2]
        cue(f'plate{i}',
            (0, layer('contact', t, t+.16, .79, [.84, 1.02, .97, .74, 1.12][i])),
            (0, layer('steel', at, at+.36, .64, [1.95, 1.52, 2.13, 1.68, 1.82][i], low=170, tail=.12)))
        cue(f'tower{i}', (0, layer('steel', at, at+.88, 1, 1+i*.035, tail=.18)),
            (.003, layer('contact',t,t+.16,.86,.83)))
    for i, at in enumerate(bumps):
        t = taps[i%2]
        cue(f'bounce{i}', (0,layer('contact',at,at+.12,.95,1.84)),
            (.003,layer('contact',t,t+.077,.45,.77+i*.11,high=4800)),
            (.048+i*.011,layer('contact',at+.22,at+.52,.24,1.82,low=400)))
        cue(f'body{i}', (0,layer('contact',at,at+.68,.88,.86+i*.08,tail=.075)),
            (.004,layer('steel',metal[i],metal[i]+.44,.58,.74+i*.09,high=3500,tail=.11)),
            (.011,layer('launcher',pops[i],pops[i]+.21,.40,.68)))
    cue('lock',(0,layer('drive',13.39,13.72,.84,1.27)),(.018,layer('launcher',6.982,7.093,.65)))
    cue('release',(0,layer('drive',11.395,11.92,.79,1.2)),(.107,layer('launcher',7.705,7.93,.53)))
    cue('break',(0,layer('steel',8.816,9.88,.98,.75)),(.037,layer('launcher',13.71,14.095,.8,.81)),
        (.12,layer('contact',14.69,15.71,.68,.81)),(.17,layer('drive',11.32,11.99,.43,.7)))
    cue('hiss',(0,layer('spin',6.63,7.25,.9,1.21,low=800,tail=.17)))
    loop('rollers','drive',.82,4.95,90,6200,.27)
    loop('gear','drive',7.1,10.82,95,5000,.28)
    loop('slide','drive',13.03,13.43,125,5800,.055)
    loop('rotor','spin',.6,5.8,130,7200,.35)
    loop('flywheel','spin',8.35,11.9,280,8400,.27)
    wav = ROOT/'frontend/public/assets/audio/match-foley.wav'
    sf.write(wav,np.concatenate(parts),RATE,subtype='PCM_16')
    bank_id = hashlib.sha256(wav.read_bytes()).hexdigest()[:16]
    data = json.dumps(table,ensure_ascii=False,indent=None,separators=(', ', ': '))
    (ROOT/'frontend/src/foleyCues.ts').write_text(
        '// Generated by assets/audio/build_match_foley.py. [first sample, sample count].\n'
        f"export const bankId='{bank_id}';\nexport const sampleRate={RATE};\nexport const cues={{\n  "
        + data[1:-1].replace('], ', '],\n  ') + '\n} as const;\n')
    print(f'{len(table)} cues, {cursor/RATE:.2f} s, {wav.stat().st_size} bytes')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    build(parser.parse_args().folder)
