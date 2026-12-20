// sRGB math, independent of the DOM. The saved hex always represents the exact pick.
const clamp=(value,lo,hi)=>Math.min(hi,Math.max(lo,value));
const byte=value=>Math.round(clamp(value,0,255));
const MATTE=[9,10,13],WHITE=[255,255,255],BLACK=[0,0,0];

export function normalizeHex(value){
  if(typeof value!=='string'||value.length>24)return null;
  const m=/^#?([0-9a-f]{6})$/i.exec(value.trim());
  return m?'#'+m[1].toUpperCase():null;
}
export function hexToRgb(value){
  const hex=normalizeHex(value);
  if(!hex)return null;
  return [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
}
export function rgbToHex(rgb){
  return '#'+rgb.map(v=>byte(v).toString(16).padStart(2,'0')).join('').toUpperCase();
}
export function wrapHue(h){return ((h%360)+360)%360;}
export function hsvToRgb({h,s,v}){
  h=wrapHue(h)/60;
  s=clamp(s,0,100)/100;v=clamp(v,0,100)/100;
  const c=v*s,x=c*(1-Math.abs((h%2)-1)),m=v-c;
  const channels=[[c,x,0],[x,c,0],[0,c,x],[0,x,c],[x,0,c],[c,0,x]][Math.floor(h)];
  return channels.map(n=>byte((n+m)*255));
}
export function rgbToHsv(rgb,rememberedHue=0){
  const [r,g,b]=rgb.map(n=>clamp(n,0,255)/255);
  const max=Math.max(r,g,b),min=Math.min(r,g,b),delta=max-min;
  let h=rememberedHue;
  if(delta)h=60*(r===max?(g-b)/delta:g===max?2+(b-r)/delta:4+(r-g)/delta);
  return {h:wrapHue(h),s:max===0?0:100*delta/max,v:100*max};
}
export function hueAt(dx,dy){
  if(dx===0&&dy===0)return null;
  return wrapHue(Math.atan2(dx,-dy)*180/Math.PI);
}
export function inputNumber(text,min,max,whole=false){
  if(typeof text!=='string'||!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(text.trim()))return null;
  const n=Number(text);
  return Number.isFinite(n)&&n>=min&&n<=max&&(!whole||Number.isInteger(n))?n:null;
}
export function luminance(rgb){
  const linear=rgb.map(v=>{
    const s=v/255;
    return s<=.04045?s/12.92:((s+.055)/1.055)**2.4;
  });
  return .2126*linear[0]+.7152*linear[1]+.0722*linear[2];
}
export function contrastRatio(a,b){
  const x=luminance(a),y=luminance(b);
  return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
}
export function contrastInk(rgb){
  return contrastRatio(rgb,BLACK)>contrastRatio(rgb,WHITE)?'#000000':'#FFFFFF';
}
function blend(a,b,weight){
  return a.map((v,i)=>byte(v+(b[i]-v)*weight));
}
function liftOnMatte(rgb,minimum){
  if(contrastRatio(rgb,MATTE)>=minimum)return rgb;
  let low=0,high=1;
  for(let i=0;i<18;i++){
    const t=(low+high)/2;
    if(contrastRatio(blend(rgb,WHITE,t),MATTE)>=minimum)high=t;
    else low=t;
  }
  return blend(rgb,WHITE,high);
}
export function customPalette(raw){
  const color=hexToRgb(raw)??hexToRgb('#2561FB');
  const action=liftOnMatte(color,3.5),ink=contrastInk(action);
  const text=ink==='#FFFFFF'?WHITE:BLACK;
  let hover=blend(action,ink==='#FFFFFF'?WHITE:BLACK,.12);
  if(contrastRatio(hover,text)<4.5||contrastRatio(hover,MATTE)<3.2)hover=action;
  const hsv=rgbToHsv(color);
  const square=[24,40,59,84].map(v=>hsvToRgb({h:hsv.h,s:Math.min(hsv.s,91),v}));
  const echo=[27,43,60,80].map(v=>hsvToRgb({h:hsv.h,s:Math.max(0,Math.min(hsv.s,76)-8),v}));
  return {name:'Custom',accent:rgbToHex(action),hover:rgbToHex(hover),ink,
    focus:rgbToHex(liftOnMatte(color,5.5)),value:rgbToHex(liftOnMatte(color,6.2)),wave:{square,echo}};
}

