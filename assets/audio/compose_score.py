"""Compose the menu theme (home and lobby).

A driving electronic cue synthesized from scratch at asset-build time, without samples: tuned kick, mono sine sub,
moving reese bass, a unison lead, sidechained chords, brass and choir layers, and modelled steel hits and servo
chirps. One rhythm carries the whole piece: the 3+3+2+2+6 cell (in sixteenths) of the hook "E E G F# B". The bass
states it first, the lead sings it, the steel percussion hammers it, and the second theme and the final
counter-melody stretch it to twice its length.

The cue is a seamless loop: notes, filters, delays, reverb and dynamics that run past the end wrap onto the start.
Loudness matches the other broadcast cues (-18 LUFS, -1.5 dBTP) before AAC export.

Requires NumPy and SciPy, plus afconvert (macOS) or ffmpeg, only at asset-build time; the app loads the AAC files, or
their MP3 twins (ffmpeg on PATH or the project's imageio-ffmpeg) where a browser has no AAC decoder.
"""
from pathlib import Path
import argparse
import json
import math
import shutil
import subprocess
import tempfile
import wave
import zlib
import numpy as np
from scipy.fft import irfft,rfft
from scipy.ndimage import minimum_filter1d,uniform_filter1d
from scipy.signal import butter,lfilter,resample_poly,sosfilt

ROOT=Path(__file__).resolve().parents[2]
SR=48000
TAU=math.tau

def hz(midi):return 440*2**((midi-69)/12)

def design(kind,f,order=2):
    f=(max(f[0],20),min(f[1],SR*.45)) if kind=='band' else min(f,SR*.45)
    return butter(order,f,kind,fs=SR,output='sos')
def filt(x,kind,f,order=2):return sosfilt(design(kind,f,order),x,axis=0)
def cfilt(x,kind,f,order=2):
    # Warm the filter up on the loop's tail so the seam stays continuous.
    w=min(len(x),SR);return sosfilt(design(kind,f,order),np.concatenate((x[-w:],x)),axis=0)[w:]

def sweep(x,cutoff,q=1.,block=48):
    """Resonant low-pass that follows `cutoff` (Hz, one value per sample), re-tuned every millisecond."""
    x=x if x.ndim==2 else x[:,None];out=np.empty_like(x);z=np.zeros((2,x.shape[1]))
    for i in range(0,len(x),block):
        w=TAU*min(max(cutoff[i],30),SR*.42)/SR;c=math.cos(w);a=math.sin(w)/(2*q);k=1/(1+a)
        out[i:i+block],z=lfilter([(1-c)/2*k,(1-c)*k,(1-c)/2*k],[1,-2*c*k,(1-a)*k],x[i:i+block],axis=0,zi=z)
    return out

def clock(n):return np.arange(n)/SR
def gate(n,length,attack=.004,release=.05):
    """Rounded attack, full level until `length`, then an exponential release that ends in silence."""
    t=clock(n);a=np.clip(t/attack,0,1);a=a*a*(3-2*a)
    return a*np.exp(-np.maximum(t-length,0)*5/release)*np.clip((n/SR-t)/.004,0,1)

def saw(freq,n,phase=0.):
    """PolyBLEP sawtooth; `freq` is a scalar or one value per sample."""
    dt=np.broadcast_to(np.asarray(freq,float),(n,))/SR;p=(phase+np.cumsum(dt)-dt[0])%1.;y=2*p-1
    m=p<dt;x=p[m]/dt[m];y[m]-=x+x-x*x-1
    m=p>1-dt;x=(p[m]-1)/dt[m];y[m]-=x*x+x+x+1
    return y

def unison(f,n,rng,voices,cents,width=1.):
    """Detuned saws spread across the stereo field; `f` may glide."""
    out=np.zeros((n,2))
    for v in range(voices):
        x=v/(voices-1)*2-1 if voices>1 else 0.;th=(x*width+1)*math.pi/4;y=saw(f*2**((x*cents+rng.normal(0,1))/1200),n,rng.random())
        out[:,0]+=y*math.cos(th);out[:,1]+=y*math.sin(th)
    return out*math.sqrt(2/voices)

# Instruments return stereo (n, 2) or mono (n,) arrays starting at the note onset; `seed` comes from the note key.
def sub(note,length,seed,**_):
    """Mono sine with enough second and third harmonic to be followed on small speakers."""
    n=int((length+.05)*SR);ph=TAU*hz(note)*clock(n)
    return np.tanh(1.15*(np.sin(ph)+.2*np.sin(2*ph)+.09*np.sin(3*ph)))*gate(n,length,.006,.035)

BASS_MOVES=dict(down=lambda t,l:np.exp(-t/.09),up=lambda t,l:np.sin(np.clip(t/l,0,1)*math.pi)**1.5,wah=lambda t,l:np.clip(t/.05,0,1)*np.exp(-np.maximum(t-.05,0)/.16))
def reese(note,length,seed,move='down',bright=1.,**_):
    """Detuned saws and a square through a moving resonant filter, then overdriven."""
    rng=np.random.default_rng(seed);n=int((length+.05)*SR);t=clock(n);f=hz(note)
    x=unison(f,n,rng,4,13,.75)+.45*(saw(f,n,0.)-saw(f,n,.47))[:,None]
    cutoff=150*2**(4.7*bright*BASS_MOVES[move](t,length)+.35)
    y=np.tanh(1.9*sweep(sweep(x,cutoff,1.7),cutoff*1.4,.7))
    return filt(y,'low',5200)*gate(n,length,.003,.035)[:,None]

def lead(note,length,seed,start=None,bright=1.,vibrato=9.,**_):
    """Unison lead with an octave-down saw and a narrow pulse core; glides from `start` when notes are tied."""
    rng=np.random.default_rng(seed);n=int((length+.12)*SR);t=clock(n);glide=(start-note)*np.exp(-t/.014) if start else -.35*np.exp(-t/.012)
    f=hz(note+glide+vibrato/100*np.clip((t-.22)/.25,0,1)*np.sin(TAU*5.4*t))
    x=.85*unison(f,n,rng,6,17,1.)+(.45*saw(f/2,n,.1)+.36*(saw(f,n,0.)-saw(f,n,.31)))[:,None]
    cutoff=(1900+3800*np.exp(-t/.13))*bright*(note/80)**2
    return np.tanh(1.15*sweep(x,cutoff,1.1))*(gate(n,length,.003,.07)*(.6+.4*np.exp(-t/.13)))[:,None]

def chords(note,length,seed,cut=2600.,attack=.01,release=.12,pluck=0.,**_):
    """One voice of the wide saw chords; `pluck` adds a filter bite for stabs."""
    rng=np.random.default_rng(seed);n=int((length+release)*SR);t=clock(n)
    y=unison(hz(note),n,rng,5,15);y=sweep(y,cut*(1+pluck*np.exp(-t/.07)),.8) if pluck else filt(y,'low',cut)
    return y*gate(n,length,attack,release)[:,None]

def arp(note,length,seed,cut=2200.,**_):
    rng=np.random.default_rng(seed);n=int((length+.1)*SR);t=clock(n);f=hz(note)
    x=.5*saw(f*1.004,n,rng.random())+.5*saw(f*.996,n,rng.random())+.5*(saw(f,n,0.)-saw(f,n,.5))
    return sweep(x,cut*(.35+1.3*np.exp(-t/.045)),1.6)[:,0]*np.exp(-t/.13)*gate(n,length,.002,.05)

def glass(note,length,seed,**_):
    """Soft FM pluck that carries the hook in the breakdown."""
    n=int((length+1.2)*SR);t=clock(n);f=hz(note)
    y=np.sin(TAU*f*t+1.5*np.exp(-t/.12)*np.sin(TAU*2*f*t))*np.exp(-t/.5)+.35*np.sin(TAU*f/2*t)*np.exp(-t/.7)+.16*np.sin(TAU*3.01*f*t)*np.exp(-t/.1)
    return y*np.minimum(1,t/.002)*np.clip((n/SR-t)/.05,0,1)

def brass(note,length,seed,bright=1.,**_):
    """Additive brass section: the spectrum blooms open after the attack, with a lip scoop."""
    rng=np.random.default_rng(seed);n=int((length+.2)*SR);t=clock(n);f0=hz(note);out=np.zeros((n,2))
    fc=(250+2300*bright*(1-np.exp(-t/.04))*(.78+.22*np.exp(-t/.25)))*(1+.25*f0/440)
    for v in range(3):
        ph=TAU*np.cumsum(f0*2**(((v-1)*7+rng.normal(0,1)-35*np.exp(-t/.025))/1200))/SR+rng.random()*TAU
        y=sum(np.sin(h*ph)*np.exp(-h*f0/fc)/h**.7 for h in range(1,min(30,int(SR*.4/f0))+1))
        th=((v-1)*.45+1)*math.pi/4;out[:,0]+=y*math.cos(th);out[:,1]+=y*math.sin(th)
    return np.tanh(out*.9)*(gate(n,length,.025,.16)*.6)[:,None]

VOWEL_AH=((710,100,1.),(1100,120,.55),(2600,170,.3),(3300,250,.16))
def choir(note,length,seed,attack=.35,**_):
    rng=np.random.default_rng(seed);n=int((length+.7)*SR);f=hz(note)
    x=unison(f*2**(.09*np.sin(TAU*5.1*clock(n))/12),n,rng,6,14)+rng.normal(0,.05,(n,2))
    y=sum(g*filt(x,'band',(c-w/2,c+w/2),1) for c,w,g in VOWEL_AH)*3+filt(x,'low',min(4*f,900),1)*.25
    return y*gate(n,length,attack,.6)[:,None]

def kick(seed,**_):
    rng=np.random.default_rng(seed);n=int(.42*SR);t=clock(n)
    body=np.sin(TAU*np.cumsum(48+95*np.exp(-t/.02)+700*np.exp(-t/.0035))/SR)*np.exp(-np.maximum(t-.045,0)/.055)
    click=filt(rng.normal(0,1,n)*np.exp(-t/.0018),'band',(1500,8000))*.35
    return (np.tanh(2.*body)*.9+click)*np.minimum(1,t/.0004)*np.clip((n/SR-t)/.02,0,1)

def snare(seed,pitch=1.,**_):
    rng=np.random.default_rng(seed);n=int(.4*SR);t=clock(n)
    body=np.sin(TAU*pitch*np.cumsum(188+90*np.exp(-t/.008))/SR)*np.exp(-t/.06)*.8+.3*np.sin(TAU*pitch*331*t+1.3)*np.exp(-t/.035)
    wires=filt(rng.normal(0,1,n),'band',(1400,9500))*(.6*np.exp(-t/.035)+.4*np.exp(-t/.12))*.65
    return np.tanh(1.5*(body+wires))*np.minimum(1,t/.0005)*np.clip((n/SR-t)/.02,0,1)*.7

def clap(seed,**_):
    rng=np.random.default_rng(seed);n=int(.35*SR);t=clock(n);x=filt(rng.normal(0,1,(n,2))*.7+rng.normal(0,1,(n,1))*.7,'band',(850,5200))
    env=sum(np.where(t>=d,np.exp(-np.maximum(t-d,0)/.006),0) for d in (0.,.009,.019))*.8+np.where(t>=.028,np.exp(-np.maximum(t-.028,0)/.075),0)
    return x*(env*np.minimum(1,t/.0005)*np.clip((n/SR-t)/.02,0,1))[:,None]

def hat(seed,decay=.028,**_):
    rng=np.random.default_rng(seed);n=int(decay*6*SR);t=clock(n)
    metal=sum(np.sign(np.sin(TAU*205.3*r*t+rng.random()*TAU)) for r in (2,3,4.16,5.43,6.79,8.21))/6
    return filt(metal*.7+rng.normal(0,.45,n),'band',(7000,15000))*np.exp(-t/decay)*np.minimum(1,t/.0005)*np.clip((n/SR-t)/.005,0,1)

STEEL=((1.,1.,1.),(1.51,.55,.8),(2.32,.8,.6),(3.19,.4,.45),(4.27,.45,.3),(5.53,.25,.2),(7.1,.18,.12))
def steel(seed,pitch=520.,decay=.16,**_):
    """Struck plate: inharmonic partials that ring for longer the lower they are, plus a hard contact burst."""
    rng=np.random.default_rng(seed);n=int(decay*5*SR);t=clock(n)
    y=sum(a*np.sin(TAU*pitch*r*(1+rng.normal(0,.004))*t+rng.random()*TAU)*np.exp(-t/(decay*d)) for r,a,d in STEEL)*.4
    return np.tanh(1.6*(y+filt(rng.normal(0,1,n)*np.exp(-t/.004),'band',(900,6000))*.6))*np.minimum(1,t/.0006)*np.clip((n/SR-t)/.02,0,1)

def servo(seed,length=.12,low=260.,high=820.,**_):
    """Geared motor chirp: a commutated tone that runs from `low` to `high`."""
    n=int(length*SR);t=clock(n);f=low*(high/low)**np.clip(t/length*1.15,0,1);ph=TAU*np.cumsum(f)/SR
    return np.sin(ph+1.4*np.sin(2*ph)+.5*np.sin(7*ph))*(.7+.3*np.sign(np.sin(ph/4)))*np.sin(np.clip(t/length,0,1)*math.pi)**.6

def tom(seed,pitch=90.,**_):
    rng=np.random.default_rng(seed);n=int(.6*SR);t=clock(n);ph=TAU*np.cumsum(pitch*(1+.7*np.exp(-t/.03)))/SR
    y=np.sin(ph)*np.exp(-t/.16)+.3*np.sin(ph*1.59)*np.exp(-t/.06)+filt(rng.normal(0,1,n),'band',(400,3000))*np.exp(-t/.015)*.5
    return np.tanh(1.4*y)*np.minimum(1,t/.0008)*np.clip((n/SR-t)/.02,0,1)

def crash(seed,length=2.6,**_):
    rng=np.random.default_rng(seed);n=int(length*SR);t=clock(n);y=filt(rng.normal(0,1,(n,2)),'high',3200)*.6
    for f,d,p in zip(rng.uniform(2500,11000,48),rng.uniform(.3,1.6,48),rng.random(48)):
        s=np.sin(TAU*f*t+rng.random()*TAU)*np.exp(-t/d)*.05;y[:,0]+=s*(1-p);y[:,1]+=s*p
    return y*((.55*np.exp(-t/.16)+.45*np.exp(-t/.9))*np.minimum(1,t/.0015)*np.clip((length-t)/.05,0,1))[:,None]

def boom(seed,**_):
    rng=np.random.default_rng(seed);n=int(1.8*SR);t=clock(n)
    y=np.sin(TAU*np.cumsum(41.2+90*np.exp(-t/.06))/SR)*np.exp(-t/.5)+filt(rng.normal(0,1,n),'low',220)*np.exp(-t/.2)*.6
    return np.tanh(y*1.5)*np.minimum(1,t/.001)*np.clip((n/SR-t)/.05,0,1)

def riser(length,seed,top=8000.,tone=0.,**_):
    """Noise (and an optional rising saw) whose filter opens from 300 Hz to `top` while it grows."""
    rng=np.random.default_rng(seed);n=int(length*SR);t=clock(n);u=t/length;x=rng.normal(0,.5,(n,2))
    if tone:x=x+tone*unison(hz(52+24*u),n,rng,4,20)
    return filt(sweep(x,300*(top/300)**u,1.4),'high',250)*(u**2*np.clip((length-t)/.008,0,1))[:,None]

def swell(length,seed,**_):
    """Reversed cymbal that peaks at the end of `length`."""
    rng=np.random.default_rng(seed);n=int(length*SR);t=clock(n);return filt(rng.normal(0,1,(n,2)),'band',(2800,13000))*((t/length)**3*np.clip((length-t)/.006,0,1))[:,None]

def hall(rt,seed,predelay=.02,damp=.45):
    """Stereo impulse response: decorrelated noise decaying faster in the treble, plus sparse early reflections."""
    rng=np.random.default_rng(seed);n=int(min(rt*1.5,5.)*SR);t=clock(n);noise=rng.normal(0,1,(n,2))
    low=filt(noise,'low',500);high=filt(noise,'high',4000)
    ir=low*np.exp(-6.9*t/rt)[:,None]+(noise-low-high)*np.exp(-6.9*t/rt)[:,None]+high*np.exp(-6.9*t/(rt*damp))[:,None]
    ir*=np.minimum(1,t/.012)[:,None]
    for _ in range(14):
        d=rng.uniform(.004,.07);ir[int(d*SR),rng.integers(0,2)]+=rng.uniform(.3,1)*(1-d/.08)*3*rng.choice((-1,1))
    ir=np.vstack((np.zeros((int(predelay*SR),2)),ir))
    return ir/np.sqrt(np.sum(ir**2)/2)

def reverb(x,ir):
    """Circular convolution, so tails longer than the loop's end return at its start."""
    m=x@np.array([[.75,.25],[.25,.75]]);return irfft(rfft(m,axis=0)*rfft(ir,len(x),axis=0),len(x),axis=0)

def pingpong(x,delay,feedback=.45,repeats=6):
    """Echoes that alternate sides and get darker; np.roll keeps them on the loop."""
    out=np.zeros_like(x);y=cfilt(x.mean(1),'high',320)
    for k in range(1,repeats+1):y=cfilt(y,'low',5200/k**.4,1)*feedback**(k>1);out[:,k%2]+=np.roll(y,delay*k);out[:,1-k%2]+=.25*np.roll(y,delay*k)
    return out

def loudness(x):
    """Integrated loudness (ITU-R BS.1770-4 K-weighting at 48 kHz, 400 ms blocks, absolute and relative gates)."""
    y=lfilter([1.53512485958697,-2.69169618940638,1.19839281085285],[1,-1.69065929318241,.73248077421585],x,axis=0)
    y=lfilter([1.,-2.,1.],[1,-1.99004745483398,.99007225036621],y,axis=0)
    c=np.concatenate(([0.],np.cumsum((y**2).sum(1))));block,hop=int(.4*SR),int(.1*SR)
    power=np.array([(c[i+block]-c[i])/block for i in range(0,len(y)-block+1,hop)]);lufs=-.691+10*np.log10(np.maximum(power,1e-12))
    rel=-.691+10*np.log10(power[lufs>-70].mean())-10
    return -.691+10*np.log10(power[(lufs>-70)&(lufs>rel)].mean())

def biquad(kind,f0,db,q=.707):
    A=10**(db/40);w=TAU*f0/SR;cw=math.cos(w);alpha=math.sin(w)/(2*q);sa=2*math.sqrt(A)*alpha
    if kind=='peak':b,a=[1+alpha*A,-2*cw,1-alpha*A],[1+alpha/A,-2*cw,1-alpha/A]
    elif kind=='low':b,a=[A*((A+1)-(A-1)*cw+sa),2*A*((A-1)-(A+1)*cw),A*((A+1)-(A-1)*cw-sa)],[(A+1)+(A-1)*cw+sa,-2*((A-1)+(A+1)*cw),(A+1)+(A-1)*cw-sa]
    else:b,a=[A*((A+1)+(A-1)*cw+sa),-2*A*((A-1)+(A+1)*cw),A*((A+1)+(A-1)*cw-sa)],[(A+1)-(A-1)*cw+sa,2*((A-1)-(A+1)*cw),(A+1)-(A-1)*cw-sa]
    return np.array(b)/a[0],np.array(a)/a[0]

def tone(x,bands):
    """EQ: (kind, Hz, dB[, Q]) shelves and peaks, warmed up on the loop's tail like `cfilt`."""
    w=min(len(x),SR);y=np.concatenate((x[-w:],x))
    for band in bands:b,a=biquad(*band);y=lfilter(b,a,y,axis=0)
    return y[w:]

def true_peak(x):return 20*math.log10(float(np.max(np.abs(resample_poly(x,4,1,axis=0)))))

def follow(level,rise,fall):
    """One-pole follower with separate coefficients, run twice around the loop so its start matches its end."""
    out=np.empty_like(level);cur=float(level.mean())
    for _ in range(2):
        for i,v in enumerate(level):cur+=(v-cur)*(rise if v>cur else fall);out[i]=cur
    return out

def glue(x,threshold,ratio=2.,attack=.012,release=.16,block=48):
    """Bus compressor keyed by the high-passed level, so the kick does not pump the whole mix."""
    nb=len(x)//block;key=cfilt(x,'high',90,1)[:nb*block];power=(key**2).mean(1).reshape(nb,block).mean(1)
    level=10*np.log10(follow(power,1-math.exp(-block/(attack*SR)),1-math.exp(-block/(release*SR)))+1e-12)
    gain=10**(-np.maximum(level-threshold,0)*(1-1/ratio)/20)
    return x*np.interp(np.arange(len(x)),(np.arange(-1,nb+1)+.5)*block,np.concatenate((gain[-1:],gain,gain[:1])))[:,None]

def clip(x,drive):
    """Soft clipper, oversampled so the harmonics it adds do not fold back."""
    w=4800;y=resample_poly(np.concatenate((x[-w:],x,x[:w])),2,1,axis=0);return resample_poly(np.tanh(y*drive)/drive,1,2,axis=0)[w:-w]

def limit(x,ceiling,release=.12,block=32):
    """Look-ahead peak limiter run on the loop with its tail prepended, so the gain is continuous at the seam."""
    w=SR;ext=np.concatenate((x[-w:],x));nb=len(ext)//block+1;peak=np.zeros(nb*block);peak[:len(ext)]=np.max(np.abs(ext),axis=1)
    need=minimum_filter1d(np.minimum(1,ceiling/np.maximum(peak.reshape(nb,block).max(1),1e-9)),9)
    g=np.empty(nb);cur=1.;coef=1-math.exp(-block/(release*SR))
    for i,v in enumerate(need):cur=v if v<cur else cur+(v-cur)*coef;g[i]=cur
    gain=uniform_filter1d(np.repeat(g,block)[:len(ext)],block*4)
    return np.clip(ext*gain[:,None],-ceiling,ceiling)[w:]

def master(x,eq=(),target=-18.,peak=-1.5):
    x=tone(cfilt(x,'high',28),eq);x=x*10**((-14-loudness(x))/20)
    x=clip(glue(x,-19.),1.5);x=x*10**((target-loudness(x))/20);ceiling=peak-.5
    for _ in range(6):
        y=limit(x,10**(ceiling/20));level,tp=loudness(y),true_peak(y)
        if tp>peak:ceiling-=tp-peak+.05
        elif abs(level-target)>.1:x=x*10**((target-level)/20)
        else:break
    return y,{'lufs':round(float(level),2),'true_peak_dbtp':round(tp,2)}

class Score:
    def __init__(self,bpm,bars,seed,swing=0.):
        self.step=15/bpm;self.bar=16*self.step;self.n=int(round(bars*self.bar*SR));self.swing=swing;self.bus={};self.cache={};self.kicks=[]
        self.rng=np.random.default_rng(seed);self.stems=None
    def at(self,bar,step=0.):
        """Seconds at a bar and sixteenth; odd sixteenths swing late together, so layers never flam."""
        return bar*self.bar+(step+(self.swing if step%2==1 else 0))*self.step
    def put(self,bus,at,sig,gain=1.,pan=0.):
        if sig.ndim==1:th=(pan+1)*math.pi/4;sig=np.column_stack((sig*math.cos(th),sig*math.sin(th)))*math.sqrt(2)
        elif pan:sig=sig*np.array([min(1,1-pan),min(1,1+pan)])
        sig=sig*gain;out=self.bus.setdefault(bus,np.zeros((self.n,2),np.float32));i=int(round(at*SR))%self.n
        while len(sig):k=min(len(sig),self.n-i);out[i:i+k]+=sig[:k];sig=sig[k:];i=0
    def play(self,bus,at,fn,*args,gain=1.,pan=0.,jitter=0.,**kw):
        """Render (cached by its arguments) and place one note or hit; notes past the end wrap to the start."""
        args=tuple(round(a,4) if isinstance(a,float) else a for a in args);key=(fn.__name__,)+args+tuple(sorted(kw.items()))
        if key not in self.cache:self.cache[key]=fn(*args,seed=zlib.crc32(repr(key).encode()),**kw)
        self.put(bus,at+(self.rng.normal(0,jitter) if jitter else 0),self.cache[key],gain,pan)
    def hit(self,bus,at,fn,gain=1.,pan=0.,**kw):self.play(bus,at,fn,gain=gain*self.rng.uniform(.94,1.06),pan=pan,variant=int(self.rng.integers(0,4)),**kw)
    def kick(self,at,gain=1.,duck=1.):self.play('kick',at,kick,gain=gain);self.kicks.append((at,duck))
    def mix(self,buses,verbs,ride):
        """Sum the buses with their inserts, ducking and sends; `ride` is the fader move in dB for every bar."""
        n=self.n;dry=np.zeros((n,2));sends={k:np.zeros((n,2)) for k in verbs};duck={}
        # The low layers clear quickly so every bass note still speaks; the wide layers breathe for most of a beat.
        for speed,(hold,release) in dict(tight=(.03,.1),wide=(.04,.21)).items():
            t=clock(int((hold+release)*SR));shape=np.minimum(1,t/.002)*np.clip(1-(t-hold)/release,0,1)**1.6;d=duck[speed]=np.zeros(n)
            for at,depth in self.kicks:i=(int(round(at*SR))+np.arange(len(t)))%n;d[i]=np.maximum(d[i],shape*depth)
        levels={}
        for name,cfg in buses.items():
            if name not in self.bus:continue
            x=self.bus.pop(name)*cfg.get('gain',1.)
            if 'hp' in cfg:x=cfilt(x,'high',cfg['hp'])
            if 'lp' in cfg:x=cfilt(x,'low',cfg['lp'])
            if 'drive' in cfg:x=np.tanh(x*cfg['drive'])/cfg['drive']
            if 'eq' in cfg:x=tone(x,cfg['eq'])
            if 'width' in cfg:x=x@np.array([[1+cfg['width'],1-cfg['width']],[1-cfg['width'],1+cfg['width']]])/2
            if 'duck' in cfg:x=x*(1-cfg['duck'][1]*duck[cfg['duck'][0]])[:,None]
            dry+=x;levels[name]=round(10*math.log10(np.mean(x**2)+1e-12),1)
            if self.stems is not None:self.stems[name]=x.astype(np.float32)
            for k,amount in cfg.get('send',{}).items():sends[k]+=x*amount
        for k,cfg in verbs.items():
            wet=pingpong(sends[k],int(round(cfg[1]*self.step*SR)),cfg[2]) if cfg[0]=='delay' else reverb(sends[k],hall(*cfg[1:]))
            wet=cfilt(wet,'high',220)*(1-.35*duck['wide'])[:,None];dry+=wet
            if self.stems is not None:self.stems['~'+k]=wet.astype(np.float32)
        fader=uniform_filter1d(np.repeat(10**(np.array(ride)/20),n//len(ride)),int(.03*SR),mode='wrap')
        # Keep everything under 130 Hz in the centre.
        side=cfilt((dry[:,0]-dry[:,1])/2,'high',130);mid=dry.mean(1);return np.column_stack((mid+side,mid-side))*fader[:,None],levels

# Arena theme: E minor, 128 BPM (a sixteenth is exactly 5625 samples), 56 bars. Notes are (step, length, MIDI) in
# sixteenths. The last bar's B7 leads back to the E minor of bar one.
CELL=(0,3,6,8,10)
PARTS=(('intro','Em Em Em Em Em Em C D'),('hook','Em C G D Em C Am B'),('build','Am Bm C D/B'),('drop','Em Em Em Em Em Em F B'),
       ('second','C D Em G C D Am B'),('break','Em C G D Am C D B'),('final','Em C G D Em C Am B'),('turn','Em C Am B'))
ROOTS=dict(Em=28,F=29,G=31,Am=33,B=35,Bm=35,C=36,D=38)
VOICINGS=dict(Em=(55,59,64,67),C=(55,60,64,67),G=(55,59,62,67),D=(54,57,62,66),Am=(57,60,64,69),B=(54,59,63,66),Bm=(54,59,62,66),F=(53,57,60,65))
ARPS=dict(Em=(64,67,71,76),C=(64,67,72,76),G=(62,67,71,74),D=(62,66,69,74),Am=(64,69,72,76),B=(63,66,71,75),Bm=(62,66,71,74),F=(65,69,72,77))
def cell(*notes,last=6):return [(s,l,p) for s,l,p in zip(CELL,(3,3,2,2,last),notes)]
HOOK=[cell(76,76,79,78,83),[(0,3,79),(3,3,81),(6,2,79),(8,4,76),(12,2,74),(14,2,76)],
      cell(79,79,83,81,86),[(0,3,81),(3,3,83),(6,2,81),(8,4,78),(12,2,76),(14,2,74)],
      cell(76,76,79,78,83),[(0,3,84),(3,3,83),(6,2,79),(8,4,76),(12,2,76),(14,2,79)],
      cell(81,81,84,83,88),[(0,3,87),(3,3,87),(6,2,85),(8,7,83)]]
HARMONY=[cell(71,71,76,74,79),[(0,3,76),(3,3,76),(6,2,76),(8,4,72),(12,2,71),(14,2,72)],
         cell(74,74,79,78,83),[(0,3,78),(3,3,79),(6,2,78),(8,4,74),(12,2,72),(14,2,71)],
         cell(71,71,76,74,79),[(0,3,79),(3,3,79),(6,2,76),(8,4,72),(12,2,72),(14,2,76)],
         cell(76,76,81,79,84),[(0,3,83),(3,3,83),(6,2,81),(8,7,78)]]
# The second theme and the finale's counter-melody: the cell at half speed, 6+6+4 | 4+12.
SECOND=[[(0,6,76),(6,6,79),(12,4,84)],[(0,4,86),(4,12,81)],[(0,6,79),(6,6,83),(12,4,88)],[(0,4,86),(4,12,83)],
        [(0,6,88),(6,6,86),(12,4,84)],[(0,4,86),(4,6,81),(10,6,78)],[(0,6,84),(6,6,83),(12,4,81)],[(0,4,78),(4,11,83)]]
COUNTER=[[(0,6,59),(6,6,64),(12,4,67)],[(0,4,64),(4,12,60)],[(0,6,59),(6,6,62),(12,4,67)],[(0,4,66),(4,12,62)],
         [(0,6,59),(6,6,64),(12,4,67)],[(0,4,67),(4,12,64)],[(0,6,64),(6,6,69),(12,4,72)],[(0,4,71),(4,12,66)]]
ANSWERS={1:(62,62,66,64,69),3:(67,67,71,69,74),5:(62,62,66,64,69),7:(59,59,63,61,66)}
CLIMB=[cell(69,69,72,71,76),cell(72,72,76,74,79),cell(74,74,78,76,81),[(0,3,78),(3,3,78),(6,2,81),(8,4,83)]]
RIFF=dict(Em=([(0,3,28),(3,3,28),(6,2,31),(8,2,30),(10,4,35),(14,1,40),(15,1,38)],[(0,3,28),(3,3,28),(6,2,31),(8,2,33),(10,2,31),(12,2,30),(14,2,26)]),
          C=([(0,3,36),(3,3,36),(6,2,40),(8,2,38),(10,4,31),(14,2,35)],),D=([(0,3,38),(3,3,38),(6,2,42),(8,2,40),(10,4,33),(14,2,30)],),
          Am=([(0,3,33),(3,3,33),(6,2,36),(8,2,35),(10,4,40),(14,2,38)],),B=([(0,3,35),(3,3,35),(6,2,39),(8,2,37),(10,3,42),(13,1,35),(14,1,33),(15,1,30)],),
          F=([(0,3,29),(3,3,29),(6,2,33),(8,2,31),(10,3,36),(13,1,29),(14,2,33)],))
DROP=([(0,2,28),(3,2,28),(6,2,31),(8,2,30),(10,2,35),(12,1,28),(13,1,28),(14,1,38),(15,1,40)],[(0,2,28),(3,2,28),(6,1,28),(7,1,40),(8,2,31),(10,2,33),(12,2,35),(14,2,38)],
      [(0,1,28),(1,1,28),(3,2,28),(6,2,31),(8,1,30),(9,1,30),(10,2,35),(12,1,33),(13,1,34),(14,2,35)],[(0,2,28),(3,2,28),(6,2,31),(8,2,33),(10,1,35),(11,1,35),(12,1,38),(13,1,35),(14,2,40)],
      cell(28,28,31,30,35),[(0,1,28),(1,1,28),(3,2,28),(6,1,28),(7,1,40),(8,2,31),(10,2,33),(12,1,35),(13,1,35),(14,1,38),(15,1,30)])

def roll(root,approach):return [(0,2,root),(3,2,root),(6,1,root+12),(7,1,root),(8,2,root),(10,2,root+12),(12,1,root),(13,1,root),(14,2,approach)]
def gallop(root,approach):return [n for b in (0,4,8,12) for n in ((b,2,root),(b+2,1,root),(b+3,1,approach if b==12 else root+12 if b==4 else root))]
APPROACH={28:30,29:28,31:30,33:35,35:34,36:38,38:36}  # last bass note of a bar, by the next root
def fold(note):
    while note>39:note-=12
    return note

MIX=dict(kick=dict(gain=.94,send=dict(room=.03)),drums=dict(gain=.9,hp=80,drive=1.1,send=dict(room=.16)),hats=dict(gain=.62,hp=5000,send=dict(room=.05)),
         steel=dict(gain=.42,hp=350,lp=9000,send=dict(room=.3,echo=.08)),sub=dict(gain=.45,lp=400,duck=('tight',.92)),
         growl=dict(gain=.32,hp=300,duck=('tight',.4),width=1.6,send=dict(room=.2)),
         bass=dict(gain=.4,hp=85,duck=('tight',.6),eq=(('low',150,2.5),('peak',320,-3.,.9))),pads=dict(gain=.115,hp=230,width=1.5,duck=('wide',.8),send=dict(hall=.25)),
         stab=dict(gain=.24,hp=220,width=1.5,duck=('wide',.3),send=dict(room=.2,echo=.12)),arp=dict(gain=.36,width=1.2,hp=350,duck=('wide',.5),send=dict(echo=.22,hall=.08)),
         lead=dict(gain=.47,hp=240,width=1.35,duck=('wide',.2),send=dict(hall=.13,echo=.2)),harmony=dict(gain=.3,hp=260,width=1.8,duck=('wide',.3),send=dict(hall=.2,echo=.1)),
         brass=dict(gain=.42,hp=130,width=1.4,duck=('wide',.35),send=dict(hall=.25)),choir=dict(gain=.13,hp=220,width=1.5,duck=('wide',.5),send=dict(hall=.5)),
         glass=dict(gain=.15,hp=250,send=dict(hall=.3,echo=.4)),fx=dict(gain=.36,hp=60,send=dict(hall=.2)))
RIDE=[0]*8+[0]*8+[-.5,-.5,-.5,0]+[1.8]*8+[0]*8+[-3.5,-3.5,-3,-2.5]+[-2.5,-2,-1.5,-.5]+[.8]*8+[.3,0,0,0]
VERBS=dict(hall=('hall',2.4,5,.024,.45),room=('hall',.8,6,.006,.5),echo=('delay',3,.5))

def ramp(i,start,stops):
    """Per-bar automation: linear between the values listed for each bar of a section."""
    return float(round(np.interp(i-start,np.linspace(0,stops[-1],len(stops)-1),stops[:-1])/50)*50)

def melody(s,bus,bar,notes,fn,gain=1.,pan=0.,shift=0,trim=.03,**kw):
    """Play one bar of a line; notes that touch the previous one at a new pitch glide from it."""
    before=None
    for step,length,pitch in notes:
        tied={'start':before[1]+shift} if fn is lead and before and before[0]==step and before[1]!=pitch else {}
        s.play(bus,s.at(bar,step),fn,pitch+shift,length*s.step-trim,gain=gain*(1.06 if step in (0,8) else 1),pan=pan,**tied,**kw);before=(step+length,pitch)

def bassline(s,bar,notes,bright,gain=1.,low=1.,growl=0.):
    for k,(step,length,pitch) in enumerate(notes):
        at=s.at(bar,step);L=length*s.step-.008;move='wah' if length>=3 else 'up' if length==2 and k%3==2 else 'down'
        s.play('bass',at,reese,pitch+12,L,move=move,bright=round(bright*(1. if step in CELL else .82),2),gain=gain*(1. if step in CELL else .8))
        s.play('sub',at,sub,fold(pitch),L,gain=low)
        if growl:s.play('growl',at,reese,pitch+24,L*.9,move='up' if length>=2 else 'down',bright=.95,gain=growl*(1. if step in CELL else .7))

def drums(s,bar,part,j):
    """One bar of kit; `j` is the bar within its section."""
    fill=(part in ('intro','hook','drop','second','final') and j==7) or (part=='turn' and j==3);sparse=part=='intro' and j<2
    kicks={'drop':((0,3,6,10),(0,3,6,8,11),(0,3,6,10,11),(0,3,6,8,14),(0,4,6,8,12,14),(0,4,8,11,12),(0,4,8,12),(0,4,8,12))[j],'final':(0,4,8,12)+((15,) if j%2 else ()),'hook':(0,4,8,12)+((14,) if j%4==3 else ())}.get(part,(0,4,8,12))
    for k in kicks:
        if not (fill and k>=12):s.kick(s.at(bar,k),1. if k%4==0 else .82,1. if k%4==0 else .8)
    if not sparse:
        for b in (4,12):
            if fill and b==12:continue
            s.hit('drums',s.at(bar,b),clap,.62);s.hit('drums',s.at(bar,b),snare,.8 if part in ('drop','final') else .5)
        for b,g in ((3,.12),(7,.2),(9,.16),(15,.24)) if j%2 else ((7,.12),(9,.18),(15,.16)):s.hit('drums',s.at(bar,b),snare,g,pan=.1,pitch=1.12)
    for k in range(16) if not (part=='intro' and j<2) else (2,6,10,14):
        if fill and k>=10:break
        level=(.55,.46,.85,.52)[k%4]*(.75 if part in ('intro','turn') else 1);s.hit('hats',s.at(bar,k),hat,level*(1.1 if k in CELL else .95),pan=.3 if k%2 else -.2,jitter=.0012)
    if part in ('second','final','drop') or (part=='hook' and j>=4):
        for k in (2,6,10,14):
            if not (fill and k>=10):s.hit('hats',s.at(bar,k),hat,.6,pan=.05,decay=.11)
    if part=='intro' and j==3:
        for b,g in ((13,.3),(14,.4),(15,.5)):s.hit('drums',s.at(bar,b),snare,g)
    if part=='final':
        for k in range(0,16,2):s.hit('steel',s.at(bar,k),steel,.16 if k%4 else .22,pan=-.35,pitch=2350.,decay=.22)
    # The steel hammers the cell; pitches and panning alternate so two bars never match.
    level={'intro':1.,'hook':.42,'drop':.85,'second':.3,'final':.5,'turn':.7}[part]
    for k,b in enumerate(CELL):
        if fill and b>=8:continue
        s.hit('steel',s.at(bar,b),steel,level*(1. if b in (0,10) else .7),pan=(-.4,.35,-.2,.5,0.)[k],pitch=(392.,392.,494.,466.,587.)[k]*(1. if j%2==0 else .75),decay=.2 if b==10 else .09)
    if j%2 and not fill:s.hit('steel',s.at(bar,13),servo,.3,pan=.5,length=.13);s.hit('steel',s.at(bar,15),servo,.24,pan=.3,length=.1,low=820.,high=340.)
    if fill:
        for k,(b,p) in enumerate(((8,150.),(10,150.),(11,125.),(12,125.),(13,105.),(14,88.))):s.hit('drums',s.at(bar,b),tom,.6+.05*k,pan=.45-.18*k,pitch=p)
        for b in (10,12,13,14,14.5,15,15.5):s.hit('drums',s.at(bar,b),snare,.25+.05*(b-10),pitch=1.05)
        for b in (12,14):s.hit('steel',s.at(bar,b),steel,.7,pan=.3-.05*b,pitch=330.,decay=.12)

def arena_theme():
    plan=[(part,j,c) for part,names in PARTS for j,c in enumerate(names.split())];s=Score(128,len(plan),2028,swing=.07);S=s.step
    first={part:next(i for i,p in enumerate(plan) if p[0]==part) for part,_ in PARTS}
    for i,(part,j,name) in enumerate(plan):
        halves=[(0,name.split('/')[0],8),(8,name.split('/')[1],8)] if '/' in name else [(0,name,16)]
        name=halves[0][1];root=ROOTS[name];start=first[part]
        approach=APPROACH[ROOTS[plan[(i+1)%len(plan)][2].split('/')[0]]]
        # Harmony: ducked saw chords, stabs on the cell, an arpeggio whose filter moves through every section.
        pad={'intro':ramp(i,start,(700,1500,2200,7)),'hook':2400.,'build':ramp(i,start,(1200,2200,3800,3)),'second':3000.,'break':ramp(i,start,(1100,1500,2000,4200,7)),'final':3400.,'turn':ramp(i,start,(2600,1000,3))}.get(part)
        for step,c,length in halves:
            if pad:
                soft=part=='break' and j<4;level=dict(intro=.6 if j>=4 else .35,build=.9,turn=.75).get(part,1.)
                length-=4*(part=='break' and j==7)  # leave the last beat of the climb empty
                for p in VOICINGS[c]:s.play('pads',s.at(i,step),chords,p,length*S*(1. if soft else .985),cut=pad,attack=.12 if soft else .012,release=.3 if soft else .1,gain=level)
                if part in ('final','second'):s.play('pads',s.at(i,step),chords,VOICINGS[c][1]+12,length*S*.985,cut=pad,gain=.45)
            if part in ('break','final') or (part=='drop' and j%4==0):
                for p in VOICINGS[c][1:]:s.play('choir',s.at(i,step),choir,p,length*S*(.9 if part!='drop' else .5),attack=.3 if part=='break' else .06,gain=1. if part!='final' else .8)
        if part in ('intro','drop','final','build','turn'):
            for k,b in enumerate(CELL):
                c=halves[-1][1] if b>=8 else name
                for p in VOICINGS[c][1:]:s.play('stab',s.at(i,b),chords,p+12*(part!='drop' and k>=2),S*(.9 if b!=10 else 1.8),cut=ramp(i,start,(900,3000,3)) if part=='build' else 1200. if part=='intro' and j<4 else 1700.,pluck=1.6,gain=.55 if part=='final' or (part=='intro' and j<4) else .75)
        cut={'intro':ramp(i,start,(1100,1600,3000,7)),'hook':ramp(i,start,(2000,3000,7)),'build':ramp(i,start,(1500,5200,3)),'second':2600.,'break':ramp(i,start,(900,1400,2600,5200,7)),'final':3200.,'turn':ramp(i,start,(3000,900,3))}.get(part)
        if cut:
            order=((3,1,0,3,1,0,2,1,3,1,2,0,1,2,0,1),(0,1,2,3,1,2,3,0,2,1,3,2,0,1,2,3))[j%2];level=dict(hook=.85,final=.8,second=.85).get(part,.85)
            for k in range(16):
                if part in ('build','break') and i in (19,43) and k>=12:break
                c=halves[-1][1] if k>=8 else name
                s.play('arp',s.at(i,k),arp,ARPS[c][order[k]]+(12 if part=='final' or (part=='second' and j>=4) else 0),S*.8,cut=cut,gain=level*(1. if k in CELL else .62),pan=.45 if k%2 else -.45)
        # Bass
        if part in ('intro','turn'):bassline(s,i,RIFF[name][j%len(RIFF[name])],{'intro':.84+.02*j,'turn':.95-.08*j}[part],growl=.75 if part=='turn' or j>=2 else .5)
        if part=='hook':bassline(s,i,roll(root,approach),.72,.85)
        if part=='second':bassline(s,i,gallop(root,approach),.74,.85)
        if part=='final':bassline(s,i,roll(root,approach),.82,.95)
        if part=='drop':bassline(s,i,DROP[j] if j<6 else RIFF[name][0],1.,1.15,growl=1.)
        if part=='build':
            for step,c,length in halves:s.play('sub',s.at(i,step),sub,39 if step else ROOTS[c],(length-.2 if not step else 4)*S,gain=.7)
            for k in range(0,12 if j==3 else 16,2):s.play('bass',s.at(i,k),reese,(39 if k>=8 and j==3 else root)+12,S*1.5,move='down',bright=round(.4+.08*j+.004*k,2),gain=.7)
        if part=='break':s.play('sub',s.at(i),sub,root,(15 if j!=7 else 11.5)*S,gain=.6)
        # Melodies
        if part=='hook':
            melody(s,'lead',i,HOOK[j],lead)
            if j>=4:melody(s,'harmony',i,HOOK[j],lead,shift=-12,bright=.9,gain=.8)
        if part=='second':
            melody(s,'lead',i,SECOND[j],lead,bright=1.1,vibrato=14.);melody(s,'harmony',i,SECOND[j],lead,shift=-12,bright=1.,gain=.8)
            if j in ANSWERS:
                for (b,l),p in zip(((4,3),(7,3),(10,2),(12,2),(14,2)),ANSWERS[j]):s.play('brass',s.at(i,b),brass,p,l*S*.9,bright=1.,gain=1.2)
        if part=='final':
            melody(s,'lead',i,HOOK[j] if j<7 else HOOK[7][:3]+[(8,2,83),(10,6,87)],lead,bright=1.15,vibrato=12.);melody(s,'harmony',i,HARMONY[j] if j<7 else HARMONY[7][:3]+[(8,2,78),(10,6,83)],lead,bright=1.,gain=.82)
            melody(s,'brass',i,COUNTER[j],brass,bright=.85,gain=.8)
            if j>=4:
                melody(s,'glass',i,HOOK[j],glass,shift=12,gain=.55)
                for k,b in enumerate((2,5,7,11)):s.hit('drums',s.at(i,b),tom,.3,pan=(-.5,.5,-.3,.3)[k],pitch=(98.,82.,98.,73.)[k])
        if part=='break':
            if j<4:melody(s,'glass',i,HOOK[j],glass)
            else:
                melody(s,'lead',i,CLIMB[j-4],lead,bright=(.45,.6,.8,1.)[j-4],gain=(.6,.72,.85,.95)[j-4]);melody(s,'glass',i,CLIMB[j-4],glass,shift=12,gain=.5)
        if part=='build':
            for b,l,p in ([(0,16,(76,78,79)[j])] if j<3 else [(0,8,81),(8,4,83)]):
                for k in range(l):s.play('lead',s.at(i,b+k),lead,p-12,S*.7,bright=round(.5+.18*j+.01*k,2),gain=(.45+.12*j)*(1. if (b+k)%16 in CELL else .65))
        if part=='drop':
            for b,ps in ((0,(52,59,64)),(3,(52,59,64)))+(((10,(59,66,71)),) if j%2==0 else ()) if j<6 else ():
                for p in ps:s.play('brass',s.at(i,b),brass,p,S*1.7,bright=1.1,gain=.62)
            if j in (1,3,5):melody(s,'lead',i,{1:[(6,2,79),(8,2,78),(10,2,83),(12,1,83),(13,1,83),(14,2,83)],3:[(6,2,79),(8,2,81),(10,2,83),(12,4,86)],5:[(6,2,79),(8,2,78),(10,2,83),(12,2,81),(14,2,79)]}[j],lead,bright=1.2,gain=.9)
            if j>=6:
                line=cell(77,77,81,79,84,last=5) if j==6 else cell(71,71,75,73,78,last=5);melody(s,'lead',i,line,lead,bright=1.15);melody(s,'harmony',i,line,lead,shift=-12)
        if part=='turn':
            if j==0:s.play('lead',s.at(i),lead,88,11*S,bright=1.,vibrato=14.,gain=.9);s.play('harmony',s.at(i),lead,79,11*S,gain=.8)
            else:melody(s,'brass',i,cell(*{1:(60,60,64,62,67),2:(57,57,60,59,64),3:(59,59,63,61,66)}[j]),brass,bright=.9,gain=.9)
            if j==3:melody(s,'lead',i,cell(71,71,75,73,78,last=5),lead,bright=.9,gain=.8)
        if part=='intro' and j in (1,3,5,7):melody(s,'glass',i,cell(76,76,79,78,83) if j<7 else cell(74,74,78,76,81),glass,gain=1.6)
        # Drums and transitions
        if part in ('intro','hook','drop','second','final','turn'):drums(s,i,part,j)
        if part in ('build','break') and (part=='build' or j>=4):
            q=j if part=='build' else j-4;stop=12 if q==3 else 16
            for b in np.arange(0,stop,(4,2,1,.5)[q]):
                u=(q*16+b)/60;s.hit('drums',s.at(i,float(b)),snare,.18+.5*u*u,pan=.12 if int(b*2)%2 else -.12,pitch=round(1+.35*u,2))
            if part=='build' or q<2:
                for b in range(0,stop,4) if q<2 else ():s.kick(s.at(i,b),.7,.7)
            for b in (12,14) if q==3 else ():s.hit('steel',s.at(i,b),steel,.9,pan=.3 if b==14 else -.3,pitch=294. if b==12 else 392.,decay=.1)
        if part=='break' and j<4:
            for k,b in enumerate(CELL):s.hit('steel',s.at(i,b),steel,.3,pan=(-.5,.5)[k%2],pitch=784.*(1 if k%2 else .75),decay=.05)
            for b,g in ((0,.6),(3,.4)):s.hit('drums',s.at(i,b),tom,g,pitch=62.)
            s.hit('steel',s.at(i,13),servo,.3,pan=-.5,length=.2)
    for bar,g in ((0,.6),(8,.7),(20,.9),(28,.8),(36,.5),(44,1.),(48,.4),(52,.6)):s.hit('fx',s.at(bar),crash,g)
    for bar,g in ((0,.5),(20,.9),(36,.8),(44,1.)):s.hit('fx',s.at(bar),boom,g)
    for end,length,g,t in ((s.at(8),16,.3,0.),(s.at(19,12),56,.6,.5),(s.at(28),16,.3,0.),(s.at(43,12),60,.65,.5),(s.at(56),16,.4,0.)):s.play('fx',end-length*S,riser,length*S,gain=g,tone=t)
    for end,length,g in ((8,8,.45),(20,8,.6),(28,8,.5),(36,16,.4),(44,8,.6),(56,8,.5)):s.play('fx',s.at(end)-length*S,swell,length*S,gain=g)
    return s

THEMES={'arena-theme':(arena_theme,dict(style='driving-electronic',key='E minor',bpm=128,bars=56),
                       (('high',8000,1.),))}

def ffmpeg():
    found=shutil.which('ffmpeg')
    if found:return found
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:return next((str(p) for p in ROOT.glob('.venv/lib/python*/site-packages/imageio_ffmpeg/binaries/ffmpeg-*')),None)

def export(name,pcm,out,preview=None):
    rng=np.random.default_rng(1);dither=(rng.random(pcm.shape)-rng.random(pcm.shape))/32768
    data=np.clip(np.round((pcm+dither)*32767),-32768,32767).astype('<i2')
    with tempfile.TemporaryDirectory(prefix='arena-score-') as directory:
        wav=Path(directory)/'source.wav'
        with wave.open(str(wav),'wb') as f:f.setparams((2,2,SR,len(pcm),'NONE','not compressed'));f.writeframes(data.tobytes())
        if preview:shutil.copy(wav,Path(preview)/(name+'.wav'))
        # afconvert's priming metadata decodes sample-exact in Chrome, so the Web Audio loop has no gap.
        target,encoder=out/(name+'.m4a'),ffmpeg()
        if shutil.which('afconvert'):subprocess.run(['afconvert','-f','m4af','-d','aac','-b','192000','-q','127','-s','2',str(wav),str(target)],check=True)
        else:subprocess.run([encoder or 'ffmpeg','-v','error','-y','-i',str(wav),'-c:a','aac','-b:a','192k','-movflags','+faststart','-metadata','title=Arena-1 '+name,str(target)],check=True)
        if encoder:subprocess.run([encoder,'-v','error','-y','-i',str(wav),'-c:a','libmp3lame','-b:a','192k','-metadata','title=Arena-1 '+name,str(out/(name+'.mp3'))],check=True)
        else:print('No ffmpeg: skipped the MP3 twin of',name,flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--output',type=Path,default=ROOT/'frontend/public/assets/audio')
    parser.add_argument('--only',nargs='*',choices=list(THEMES));parser.add_argument('--preview',type=Path,help='also keep the 16-bit WAV masters here')
    args=parser.parse_args();args.output.mkdir(parents=True,exist_ok=True)
    meta=args.output/'broadcast-themes.json';info=json.loads(meta.read_text()) if meta.exists() else {}
    for name,(compose,config,eq) in THEMES.items():
        if args.only and name not in args.only:continue
        score=compose();mix,levels=score.mix(MIX,VERBS,RIDE);pcm,stats=master(mix,eq)
        export(name,pcm,args.output,args.preview)
        info[name]={**config,'seconds':round(len(pcm)/SR,3),**stats,'bus_rms_db':levels};print('Composed',name,info[name],flush=True)
    meta.write_text(json.dumps(info,indent=2)+'\n')
