"""Build Arena Plate, the display face of the interface.

A condensed, chamfered cut modelled on the number stickers of a robot's armour plates. Every glyph is a set of
centre lines stroked at one weight, so the two weights share one drawing. Digits, capitals and a little
punctuation only: lower case and Chinese fall through to the system UI font.

Requires fontTools (with brotli for WOFF2) at asset-build time only.
"""
from pathlib import Path
import math,sys
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

UPM,H=1000,720
OUT=Path(__file__).resolve().parents[2]/'frontend/public/assets/fonts'

def offset(points,d,closed):
    """Mitred parallel of a polyline, `d` to the left of its direction."""
    n=len(points);out=[]
    for i,p in enumerate(points):
        a=points[i-1] if i or closed else None;b=points[(i+1)%n] if i<n-1 or closed else None
        def normal(u,v):
            x,y=v[0]-u[0],v[1]-u[1];l=math.hypot(x,y);return -y/l,x/l
        if a is None:m=normal(p,b);k=1
        elif b is None:m=normal(a,p);k=1
        else:
            u,v=normal(a,p),normal(p,b);m=(u[0]+v[0],u[1]+v[1]);k=2/(m[0]**2+m[1]**2)
        out.append((p[0]+m[0]*k*d,p[1]+m[1]*k*d))
    return out
def clip(poly,lo,hi):
    for bound,sign in ((lo,1),(hi,-1)):
        out=[]
        for i,p in enumerate(poly):
            q=poly[i-1];a,b=(q[1]-bound)*sign,(p[1]-bound)*sign
            if (a>=0)!=(b>=0):t=a/(a-b);out.append((q[0]+(p[0]-q[0])*t,bound))
            if b>=0:out.append(p)
        poly=out
    return poly
def area(p):return sum(p[i-1][0]*p[i][1]-p[i][0]*p[i-1][1] for i in range(len(p)))/2

class Face:
    def __init__(s,weight):
        s.w=weight;s.glyphs={}
        s.draw()
    def glyph(s,name,width,*shapes,bearing=None):
        s.glyphs[name]=(width,shapes,38 if bearing is None else bearing)
    # A stroke is (points, closed); a solid is a plain polygon.
    def draw(s):
        w,h=s.w,s.w/2;W=430;k=74+w*.12;g=s.glyph
        L,R,B,T,M=h,W-h,h,H-h,H/2
        up=lambda pts:(pts,False)
        ring=lambda x0,y0,x1,y1,c=k:([(x0+c,y0),(x1-c,y0),(x1,y0+c),(x1,y1-c),(x1-c,y1),(x0+c,y1),(x0,y1-c),(x0,y0+c)],True)
        box=lambda x0,y0,x1,y1:[(x0,y0),(x1,y0),(x1,y1),(x0,y1)]
        hook=k+h+34      # length of an open terminal below a corner
        flip=lambda shapes,W=W:[([(W-x,H-y) for x,y in p],c) for p,c in shapes]
        # digits
        g('zero',W,ring(L,B,R,T))
        x=W*.60;g('one',W,box(x-h,0,x+h,H),[(x-h,H),(x-h-128,H-104),(x-h-128,H-104-w*1.08),(x-h,H-w*1.12)],box(x-h-110,0,x+h+92,w*.94))
        g('two',W,up([(L,T-hook),(L,T-k),(L+k,T),(R-k,T),(R,T-k),(R,M+56),(L,B+112),(L,B),(W,B)]))
        c=k*.82
        g('three',W,up([(L,T-hook),(L,T-k),(L+k,T),(R-k,T),(R,T-k),(R,M+c),(R-c,M),(L+118,M)]),up([(R-c-1,M),(R-c,M),(R,M-c),(R,B+k),(R-k,B),(L+k,B),(L,B+k),(L,B+hook)]))
        xs=W-86;y=142
        g('four',W,box(xs-w,0,xs,H),box(0,y,W,y+w*.96),[(xs-w*.5,H),(xs-w*1.18,H),(0,y+w*.62),(0,y),(w*1.02,y+w*.8),(xs-w*.5,H-w*.7)])
        g('five',W,up([(W-16,T),(L,T),(L,M+44),(R-k,M+44),(R,M+44-k),(R,B+k),(R-k,B),(L+k,B),(L,B+k),(L,B+hook)]))
        six=[up([(R,T-hook),(R,T-k),(R-k,T),(L+k,T),(L,T-k),(L,B+k)]),ring(L,B,R,M+48)]
        six=[six[0],([(L,B+k),(L+k,B),(R-k,B),(R,B+k),(R,M+48-k),(R-k,M+48),(L,M+48)],True)]
        g('six',W,*six);g('nine',W,*flip(six))
        g('seven',W,up([(0,T),(R,T),(R,T-74),(W*.27,-60)]))
        g('eight',W,ring(L,B,R,M,k*.86),ring(L+8,M,R-8,T,k*.86))
        # capitals
        g('A',W,up([(L,0),(L,T-k*1.5),(L+k*1.5,T),(R-k*1.5,T),(R,T-k*1.5),(R,0)]),box(h,206,W-h,206+w*.92))
        g('B',W,([(L,B),(R-k,B),(R,B+k),(R,M-c),(R-c,M),(L,M)],True),([(L,M),(R-c-10,M),(R-10,M+c),(R-10,T-k),(R-10-k,T),(L,T)],True))
        g('C',W-10,up([(R-10,T-hook),(R-10,T-k),(R-10-k,T),(L+k,T),(L,T-k),(L,B+k),(L+k,B),(R-10-k,B),(R-10,B+k),(R-10,B+hook)]))
        g('D',W,([(L,B),(R-k,B),(R,B+k),(R,T-k),(R-k,T),(L,T)],True))
        E=W-48;bar=lambda y,x1:box(h,y-h*.96,x1,y+h*.96)
        g('E',E,box(0,0,w,H),bar(T,E),bar(M+6,E-34),bar(B,E));g('F',E,box(0,0,w,H),bar(T,E),bar(M-10,E-34))
        g('G',W,up([(R,T-hook),(R,T-k),(R-k,T),(L+k,T),(L,T-k),(L,B+k),(L+k,B),(R-k,B),(R,B+k),(R,M-6),(W*.5,M-6)]))
        g('H',W,box(0,0,w,H),box(W-w,0,W,H),box(h,M-h*.96,W-h,M+h*.96));g('I',w,box(0,0,w,H),bearing=48)
        J=W-50;g('J',J,up([(L,B+hook),(L,B+k),(L+k,B),(J-h-k,B),(J-h,B+k),(J-h,H)]))
        g('K',W+6,box(0,0,w,H),[(w*.6,M-62),(W-w*1.24,H),(W+2,H),(w*.6,M-62-w*1.5+36)],[(W*.36,M+18),(W*.36+w*.78,M+18+w*.86),(W+6,0),(W+6-w*1.26,0)])
        g('L',E-14,box(0,0,w,H),bar(B,E-14))
        N=W+118;d=w*1.2
        g('M',N,box(0,0,w,H),box(N-w,0,N,H),[(0,H),(d,H),(N/2+d*.42,212),(N/2-d*.42,212)],[(N,H),(N-d,H),(N/2-d*.42,212),(N/2+d*.42,212)])
        n=W+16;g('N',n,box(0,0,w,H),box(n-w,0,n,H),[(0,H),(w*1.16,H),(n,0),(n-w*1.16,0)])
        g('O',W,ring(L,B,R,T));P=M-24
        bowl=([(L,P),(R-k,P),(R,P+k),(R,T-k),(R-k,T),(L,T)],True)
        g('P',W,box(0,0,w,H),bowl);g('Q',W,ring(L,B,R,T),[(W*.52,176),(W*.52+w*.9,176+w*.3),(W+22,-44),(W+22-w*1.1,-44)])
        g('R',W,box(0,0,w,H),bowl,[(W*.40,P+h),(W*.40+w*1.16,P+h),(W+8,0),(W+8-w*1.2,0)])
        g('S',W,up([(R,T-hook+12),(R,T-k),(R-k,T),(L+k,T),(L,T-k),(L,M+k),(L+k,M),(R-k,M),(R,M-k),(R,B+k),(R-k,B),(L+k,B),(L,B+k),(L,B+hook-12)]))
        t=W-20;g('T',t,box(t/2-h,0,t/2+h,H),box(0,H-w*.96,t,H),bearing=20)
        g('U',W,up([(L,H),(L,B+k),(L+k,B),(R-k,B),(R,B+k),(R,H)]))
        v=W+34;q=w*1.14
        g('V',v,[(0,H),(q,H),(v/2+q*.46,0),(v/2-q*.46,0)],[(v,H),(v-q,H),(v/2-q*.46,0),(v/2+q*.46,0)],bearing=14)
        z=W+250;a=z*.27;o=q*.46
        g('W',z,[(0,H),(q,H),(a+o,0),(a-o,0)],[(z/2-o,H),(z/2+o,H),(a+o,0),(a-o,0)],[(z/2-o,H),(z/2+o,H),(z-a+o,0),(z-a-o,0)],[(z,H),(z-q,H),(z-a-o,0),(z-a+o,0)],bearing=14)
        e=w*1.26;g('X',v,[(0,H),(e,H),(v,0),(v-e,0)],[(v,H),(v-e,H),(0,0),(e,0)],bearing=14)
        g('Y',v,[(0,H),(e,H),(v/2+h,300),(v/2+h,230),(v/2-h,230),(v/2-h,300)],[(v,H),(v-e,H),(v/2-h,300),(v/2-h,230),(v/2+h,230),(v/2+h,300)],box(v/2-h,0,v/2+h,300),bearing=14)
        g('Z',W,box(0,H-w*.96,W,H),box(0,0,W,w*.96),[(W-w*1.36,H-w*.7),(W,H-w*.7),(w*1.36,w*.7),(0,w*.7)])
        # punctuation
        p=max(w*1.04,104)          # dots stay visible at 12 px in the light weight too
        g('period',p,box(0,0,p,p),bearing=42);g('colon',p,box(0,112,p,112+p),box(0,H-128-p,p,H-128),bearing=52)
        g('comma',p,[(0,p),(p,p),(p,0),(p*.45,-96),(0,-96)],bearing=34)
        g('hyphen',230,box(0,M-h*.9,230,M+h*.9),bearing=30);g('endash',360,box(0,M-h*.9,360,M+h*.9),bearing=30)
        g('slash',320,[(0,-60),(w*.94,-60),(320,H+40),(320-w*.94,H+40)],bearing=14)
        g('plus',380,box(0,M-h*.86-20,380,M+h*.86-20),box(190-h*.86,M-210,190+h*.86,M+170));m=w*.62
        g('multiply',330,[(m,130),(330,460-m),(330-m,460),(0,130+m)],[(330-m,130),(330,130+m),(m,460),(0,460-m)])
        r=150+w*.4;small=lambda x,y:([(x+h*.8+34,y+h*.8),(x+r-h*.8-34,y+h*.8),(x+r-h*.8,y+h*.8+34),(x+r-h*.8,y+r+50-h*.8-34),(x+r-h*.8-34,y+r+50-h*.8),(x+h*.8+34,y+r+50-h*.8),(x+h*.8,y+r+50-h*.8-34),(x+h*.8,y+h*.8+34)],True,.8)
        g('percent',r*2+190,small(0,H-r-50),small(r+190,0),[(r-6,0),(r-6+w*.86,0),(r+196,H),(r+196-w*.86,H)],bearing=26)
        g('exclam',p,box(0,206,p,H),box(0,0,p,p),bearing=40)
        g('periodcentered',p,box(0,M-p/2,p,M+p/2),bearing=60)
        g('parenleft',210,up([(210-h*.2,H-20+h*.4),(L,H-150),(L,150),(210-h*.2,20-h*.4)]),bearing=34)
        g('parenright',210,up([(h*.2,H-20+h*.4),(210-h,H-150),(210-h,150),(h*.2,20-h*.4)]),bearing=34)
        g('quotesingle',p*.86,box(0,H-250,p*.86,H),bearing=36)
        g('numbersign',500,box(40,180,500,180+w*.72),box(0,H-190-w*.72,460,H-190),[(86,0),(86+w*.72,0),(206+w*.72,H),(206,H)],[(294,0),(294+w*.72,0),(414+w*.72,H),(414,H)])
        g('question',W-20,up([(L,T-hook),(L,T-k),(L+k,T),(R-20-k,T),(R-20,T-k),(R-20,M+72),(W*.47,M-60),(W*.47,206)]),box(W*.47-p/2,0,W*.47+p/2,p))
        g('space',180,bearing=0)
    def outline(s,name):
        width,shapes,bearing=s.glyphs[name];pen=TTGlyphPen(None)
        for shape in shapes:
            if isinstance(shape,tuple):
                pts,closed,*scale=shape;d=s.w/2*(scale[0] if scale else 1)
                if closed:
                    if area(pts)<0:pts=pts[::-1]
                    loops=[offset(pts,-d,True)[::-1],offset(pts,d,True)]      # clockwise outside, counter inside
                else:
                    loop=offset(pts,d,False)+offset(pts,-d,False)[::-1]
                    loop=clip(loop,0,H);loops=[loop if area(loop)<0 else loop[::-1]]
            else:loops=[shape if area(shape)<0 else shape[::-1]]
            for loop in loops:
                pts=[(round(x+bearing),round(y)) for x,y in loop];pts=[p for i,p in enumerate(pts) if p!=pts[i-1]]
                if len(pts)<3:continue
                pen.moveTo(pts[0]);[pen.lineTo(p) for p in pts[1:]];pen.closePath()
        glyph=pen.glyph()
        if glyph.numberOfContours>0:glyph.flags[0]|=0x40          # overlapping contours
        return glyph,round(width+2*bearing)

CHARS={'space':' \u00a0','period':'.','colon':':','comma':',','hyphen':'-','endash':'–','slash':'/','plus':'+','multiply':'×','percent':'%','exclam':'!','periodcentered':'·','parenleft':'(','parenright':')','quotesingle':"'",'numbersign':'#','question':'?',
    **dict(zip('zero one two three four five six seven eight nine'.split(),'0123456789')),**{c:c for c in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'}}

def build(weight,style,css):
    face=Face(weight);order=['.notdef',*face.glyphs];fb=FontBuilder(UPM,isTTF=True);fb.setupGlyphOrder(order)
    fb.setupCharacterMap({ord(c):name for name,cs in CHARS.items() for c in cs})
    drawn={n:face.outline(n) for n in face.glyphs};empty=TTGlyphPen(None).glyph()
    fb.setupGlyf({'.notdef':empty,**{n:g for n,(g,_) in drawn.items()}})
    glyf=fb.font['glyf'];fb.setupHorizontalMetrics({'.notdef':(300,0),**{n:(a,glyf[n].xMin if glyf[n].numberOfContours else 0) for n,(_,a) in drawn.items()}})
    fb.setupHorizontalHeader(ascent=900,descent=-220);fb.setupOS2(sTypoAscender=900,sTypoDescender=-220,sTypoLineGap=0,usWinAscent=900,usWinDescent=220,usWeightClass=css,sCapHeight=H,sxHeight=H)
    fb.setupNameTable({'familyName':'Arena Plate','styleName':style});fb.setupPost()
    OUT.mkdir(parents=True,exist_ok=True)
    fb.font.flavor='woff2';fb.save(OUT/f'arena-plate-{css}.woff2')

if __name__=='__main__':
    build(118,'Bold',700);build(84,'Regular',400)
    print(*(f'{p.name} {p.stat().st_size} B' for p in sorted(OUT.glob('*.woff2'))),sep='\n')
