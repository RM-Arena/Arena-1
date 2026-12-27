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
    # Original tap and power-down takes from Sound. Only timing, broad
    # frequency bands and the separation of on-field / referee cues come
    # from the reference match. No samples are taken from the broadcast.
    rng = np.random.default_rng(2027)
    def sweep(hz, end, seconds, level, attack=.003, decay=.155, bend=.074):
        t = np.arange(round(RATE*seconds))/RATE
        # A loaded motor's speed fluctuates. Modulate the moving resonance
        # instead of using a pure oscillator for the whole tail.
        drift = sosfilt(butter(2,235,fs=RATE,output='sos'),rng.normal(size=len(t)))
        drift *= (.21 if hz>300 else .073)/max(.001,np.std(drift))
        phase = np.cumsum((end+(hz-end)*np.exp(-t/bend))*(1+drift))/RATE
        env = np.minimum(t/attack,1)*np.exp(-t/decay)*np.minimum(1,(seconds-t)/.025)
        return level*env*np.sin(2*np.pi*phase)

    # Real plastic on a hollow target. Keep individual contacts short so
    # that all five reports of a complete rune can be distinguished.
    for i, strike in enumerate((.101, 3.273)):
        cue(f'runePlate{i}', (0,layer('tap',strike,strike+.39,.92,1+i*.065,low=115)),
            (.002,layer('steel',metal[i+1],metal[i+1]+.25,.28,1.66,low=245,tail=.11)))
    cue('runeLit', (0,layer('tap',3.276,3.397,.5,1.42)),
        (.012,sweep(1740,3760,.24,.16,decay=.047,bend=.026)),
        (.015,sweep(3190,4260,.24,.05,decay=.081,bend=.035)))
    cue('runeReset', (0,layer('drive',13.385,13.56,.53,.98)),
        (.016,sweep(640,207,.38,.2,decay=.091,bend=.045)))
    # A broad transient followed by a short de-energising or accelerating
    # motor. A second resonance lets the impulse read on laptop speakers.
    cue('runeOn', (0,layer('down',.113,.52,.44,1.37)),
        (0,sweep(177,36,.68,.61,decay=.188,bend=.034)),
        (.015,sweep(285,84,.48,.28,decay=.174,bend=.044)),
        (.015,layer('spin',6.63,7.18,.28,.82,low=600,tail=.2)),
        (.04,sweep(1230,4170,.58,.13,attack=.045,decay=.166,bend=.068)),
        (.093,layer('steel',2.919,3.90,.35,1.31,low=340,tail=.16)))
    cue('knockout', (0,layer('down',.11,.807,.95,1.08)),
        (.003,sweep(192,58,.51,.41,decay=.116,bend=.022)),
        (.047,sweep(1330,207,.43,.115,decay=.114,bend=.052)),
        (.023,layer('steel',4.581,4.943,.25,1.66,low=285,tail=.143)),
        (.082,layer('spin',6.63,7.22,.17,1.12,low=480,tail=.21)))
    cue('towerDown',(0,layer('down',.113,1.07,.9,.75)),
        (.007,sweep(170,39,.76,.59,decay=.224,bend=.045)),
        (.052,layer('contact',11.302,12.168,.63,.68,low=45,tail=.22)),
        (.086,layer('steel',8.816,9.92,.49,.78,tail=.42)),
        (.16,sweep(843,154,.77,.09,decay=.23,bend=.184)))
    cue('rebuild',(0,layer('drive',11.394,11.98,.43,1.12)),
        (.01,sweep(402,1250,.69,.11,.1,.247,.118)),
        (.213,layer('launcher',7.705,7.838,.38,1.02)),
        (.353,layer('down',.11,.841,.72,1.38)),
        (.362,sweep(150,54,.45,.52,decay=.131,bend=.038)),
        (.386,layer('steel',.604,1.29,.46,1.43,low=300,tail=.17)))
    cue('moduleLock',(0,layer('down',.108,.595,.73,1.33)),
        (.017,sweep(190,70,.41,.49,decay=.121,bend=.033)),
        (.126,layer('drive',13.39,13.72,.4,1.26)),
        (.172,sweep(1140,2610,.32,.09,decay=.091,bend=.048)))
    cue('launchGate',(0,layer('drive',13.38,13.72,.45,1)),
        (.012,sweep(231,52,.63,.61,decay=.157,bend=.036)),
        (.014,layer('launcher',11.82,12.15,.58,.84)),
        (.071,layer('spin',6.62,7.3,.31,.81,low=525,tail=.19)))
    wav = ROOT/'frontend/public/assets/audio/match-foley.wav'
    sf.write(wav,np.concatenate(parts),RATE,subtype='PCM_16')
    bank_id = hashlib.sha256(wav.read_bytes()).hexdigest()[:16]
    data = json.dumps(table,ensure_ascii=False,indent=None,separators=(', ', ': '))
    (ROOT/'frontend/src/foleyCues.ts').write_text(
        '// Generated by assets/audio/build_match_foley.py with original Sound mechanical takes. [first sample, sample count].\n'
        f"export const bankId='{bank_id}';\nexport const sampleRate={RATE};\nexport const cues={{\n  "
        + data[1:-1].replace('], ', '],\n  ') + '\n} as const;\n')
    print(f'{len(table)} cues, {cursor/RATE:.2f} s, {wav.stat().st_size} bytes')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    build(parser.parse_args().folder)
