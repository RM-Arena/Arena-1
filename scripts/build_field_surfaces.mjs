// Deterministic 2027 arena materials, in metres. Rebuild with node scripts/build_field_surfaces.mjs.
// R = height, G = roughness, B = linear albedo multiplier / 2. Bake once, outside the render loop.
import {deflateSync} from 'node:zlib';
import {writeFileSync} from 'node:fs';

const N=1024;
const byte=v=>Math.min(255,Math.max(0,Math.round(v)));
function synthesize(panels){
  let state=panels?2027:777;
  const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
  const value=(x,y)=>(x&1023)+N*(y&1023);
  const smooth=t=>t*t*(3-2*t);
  // The entire material repeats. Wrap the octave lattices, pores and tire scuffs at the boundary.
  function noise(size){
    const field=Float32Array.from({length:size*size},()=>random()*2-1);
    return (x,y)=>{
      const u=x*size/N,v=y*size/N,i=u|0,j=v|0,a=smooth(u-i),b=smooth(v-j);
      const r=j*size,s=((j+1)%size)*size,k=(i+1)%size;
      return (field[r+i]*(1-a)+field[r+k]*a)*(1-b)+(field[s+i]*(1-a)+field[s+k]*a)*b;
    };
  }
  const [cloud,patch,stone,grit,chip]=[4,13,46,149,287].map(noise);
  const scuffs=new Float32Array(N*N),pores=new Float32Array(N*N);
  function mark(map,cx,cy,r,power){
    const R=Math.ceil(r);
    for(let y=-R;y<=R;y++)for(let x=-R;x<=R;x++){
      const dist=((x+(cx|0)-cx)**2+(y+(cy|0)-cy)**2)/(r*r);
      if(dist<1){
        const p=value((cx|0)+x,(cy|0)+y);
        map[p]=Math.max(map[p],power*(1-dist));
      }
    }
  }
  for(let n=0;n<(panels?8400:25000);n++)mark(pores,N*random(),N*random(),.55+random()**4*(panels?2.6:1.15),random());
  for(let n=0;n<(panels?170:255);n++){
    const x=random()*N,y=random()*N,angle=random()*Math.PI*2;
    const radius=35+random()*250,length=7+random()**2*138,width=.4+random()**3*6;
    const intensity=.16+.79*random(),step=.6/radius;
    for(let d=0;d<length;d+=.6){
      const theta=angle+step*d/.6;
      mark(scuffs,x+radius*Math.cos(theta),y+radius*Math.sin(theta),width,
        intensity*(.3+.7*random())*Math.sin(Math.PI*d/length));
    }
  }
  const perPanel=Array.from({length:36},()=>random()-.5);
  const pixels=Buffer.alloc((3*N+1)*N);
  const seam=v=>Math.abs(v*6/N-Math.round(v*6/N))*N/6;
  for(let y=0;y<N;y++)for(let x=0;x<N;x++){
    const index=value(x,y),p=index*3+y+1;
    const worn=scuffs[index],pit=pores[index],fleck=random()-.5;
    const wide=cloud(x,y)*.55+patch(x,y)*.45;
    const mid=stone(x,y)*.6+grit(x,y)*.4;
    const fine=chip(x,y)*.55+fleck;
    let shade,height,rough;
    if(panels){
      const dist=Math.min(seam(x),seam(y)),joint=Math.max(0,1-dist/1.08);
      const rim=Math.max(0,1-Math.abs(dist-1.55));
      const cast=perPanel[Math.floor(x*6/N)+Math.floor(y*6/N)*6];
      const stain=Math.max(0,-wide-mid*.32-.23);
      shade=128+wide*24+mid*18+fine*18+cast*13-joint*41+rim*10-pit*51-stain*30-worn*30;
      height=130+fine*24+mid*14-joint*54+rim*12-pit*77;
      rough=210+wide*19+mid*14-worn*34+pit*28+joint*20;
    }else{
      // Dark PVC sheet. Scuffed patches catch light at grazing angles.
      const gloss=Math.max(0,wide+mid*.27-.27);
      shade=128+wide*12+mid*10+fine*21+pit*84+worn*18+gloss*40;
      height=123+fine*27+mid*12+pit*32-worn*8;
      rough=198+wide*10+mid*16-worn*39-gloss*56;
    }
    pixels[p]=byte(height);pixels[p+1]=byte(rough);pixels[p+2]=byte(shade);
  }
  return pixels;
}

// 8-bit RGB PNG with no colour profile. Texture data are numeric channels.
const u32=x=>{const out=Buffer.alloc(4);out.writeUInt32BE(x>>>0);return out;};
function chunk(type,data){
  const b=Buffer.concat([Buffer.from(type),data]);
  let crc=-1;
  for(const v of b){crc^=v;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
  return Buffer.concat([u32(data.length),b,u32(~crc)]);
}
for(const name of ['concrete','pvc']){
  const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([u32(N),u32(N),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(synthesize(name==='concrete'),{level:9})),chunk('IEND',Buffer.alloc(0))]);
  writeFileSync(new URL('../frontend/public/assets/court-'+name+'-2027.png',import.meta.url),png);
  console.log(name,png.length);
}
