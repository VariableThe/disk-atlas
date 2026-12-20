// Generate platform icons with standard Node libraries. Source artwork: frontend/atlas.svg.
import { mkdir, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';

const dir=new URL('../src-tauri/icons/',import.meta.url);
await mkdir(dir,{recursive:true});

function int(value){const b=Buffer.alloc(4);b.writeUInt32BE(value>>>0);return b;}
function crc(buffer){
  let acc=0xffffffff;
  for(const n of buffer){
    acc^=n;
    for(let bit=0;bit<8;bit++)acc=(acc>>>1)^((acc&1)?0xedb88320:0);
  }
  return (acc^0xffffffff)>>>0;
}
function chunk(type,buf){
  const frame=Buffer.concat([Buffer.from(type),buf]);
  return Buffer.concat([int(buf.length),frame,int(crc(frame))]);
}
function shape(x,y) {
  const inRect=(l,t,r,b)=> x>=l&&x<r&&y>=t&&y<b;
  if(inRect(44,44,52,52)) return [165,193,255,255];
  if(inRect(12,32,20,48)||inRect(20,24,28,40)||inRect(28,16,52,24)||
    inRect(28,24,32,32)||inRect(28,40,40,48)||inRect(36,32,52,40)) return [243,247,255,255];
  const cx=Math.max(14,Math.min(50,x)),cy=Math.max(14,Math.min(50,y));
  return [37,97,251,Math.hypot(x-cx,y-cy)<=14?255:0];
}
function png(size){
  const stride=size*4+1,raw=Buffer.alloc(size*stride);
  for(let j=0;j<size;j++)for(let i=0;i<size;i++){
    const rgb=shape((i+.5)*64/size,(j+.5)*64/size);
    raw.set(rgb,j*stride+1+i*4);
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([int(size),int(size),Buffer.from([8,6,0,0,0])])),
    chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0)),
  ]);
}
const png128=png(128),png256=png(256),png512=png(512);
function icnsChunk(kind,source){return Buffer.concat([Buffer.from(kind),int(source.length+8),source]);}
const contents=Buffer.concat([icnsChunk('ic07',png128),icnsChunk('ic08',png256),icnsChunk('ic09',png512)]);
for(const [name,value] of [
  ['32x32.png',png(32)],['128x128.png',png128],['128x128@2x.png',png256],['icon.png',png512],
  ['icon.icns',Buffer.concat([Buffer.from('icns'),int(contents.length+8),contents])],
]) await writeFile(new URL(name,dir),value);
console.log('Disk Atlas icons generated.');
