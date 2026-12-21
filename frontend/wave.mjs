// Original ordered-dither field for the whole window. No assets or network requests.
const BAYER=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
const CELL=5, MAX_CELLS=60_000, FRAME_MS=1000/22;
const DRIFT_PER_MS=2*Math.PI/28_000;
export const WAVE_SUBPIXELS=4;

// Twilight and royal blue keep the quiet field close to black. The brightest
// square crest keeps the brand cobalt; halftone echoes shift slightly cooler.
const SQUARE_BLUE=[[18,36,85],[25,56,139],[34,76,190],[37,97,251]];
const ECHO_BLUE=[[23,42,92],[33,64,147],[48,90,198],[74,123,225]];
const ALPHA_SHIFT=new Uint8Array(new Uint32Array([1]).buffer)[0]===1?24:0;
const RGB_BITS=~(255<<ALPHA_SHIFT);
const DOT_COVERAGE=[.31,.395,.468].map(radius=>{
  const samples=4,sub=WAVE_SUBPIXELS;
  return Uint8Array.from({length:sub*sub},(_,i)=>{
    const x=i%sub,y=Math.floor(i/sub);
    let inside=0;
    // Supersample only this small stencil, once. Each animation frame can then
    // stamp real rounded dots and perfect squares into the same canvas.
    for(let dy=0;dy<samples;dy++)for(let dx=0;dx<samples;dx++){
      const px=(x+(dx+.5)/samples)/sub-.5,py=(y+(dy+.5)/samples)/sub-.5;
      inside+=Number(px*px+py*py<=radius*radius);
    }
    return inside;
  });
});
const clamp=(x, min=0, max=1)=>Math.max(min,Math.min(max,x));
function smooth(x){ x=clamp(x); return x*x*(3-2*x); }

export function waveGrid(width,height){
  width=Math.max(1,Math.ceil(width)); height=Math.max(1,Math.ceil(height));
  let cell=Math.max(CELL,Math.ceil(Math.sqrt(width*height/MAX_CELLS)),Math.ceil(Math.max(width,height)/MAX_CELLS));
  let w=Math.ceil(width/cell),h=Math.ceil(height/cell);
  while(w*h>MAX_CELLS){cell++;w=Math.ceil(width/cell);h=Math.ceil(height/cell);}
  return {w,h,cell,width,height};
}

// Fade smoothly from the medial line of text-shaped capsules. The plot
// receives a shallow oval. Add their density, never select the darkest
// rectangle, so overlaps cannot draw a seam or turn into opaque panels.
export function quietWaveMask(grid,regions){
  const {w,h,width,height}=grid, density=new Float32Array(w*h);
  const floor=.13;
  for(const {left,top,right,bottom,quiet,falloff,ellipse} of regions){
    if(right<=left||bottom<=top||falloff<=0)continue;
    const fromX=clamp(Math.floor((left-falloff)/width*w),0,w);
    const toX=clamp(Math.ceil((right+falloff)/width*w),0,w);
    const fromY=clamp(Math.floor((top-falloff)/height*h),0,h);
    const toY=clamp(Math.ceil((bottom+falloff)/height*h),0,h);
    const cx=(left+right)/2,cy=(top+bottom)/2,rx=(right-left)/2,ry=(bottom-top)/2;
    const armX=Math.max(0,rx-ry),armY=Math.max(0,ry-rx),reach=Math.min(rx,ry)+falloff;
    const strength=Math.log((1-floor)/(clamp(quiet,floor+.02,1)-floor));
    const divideX=1/(ellipse?rx+falloff:reach),divideY=1/(ellipse?ry+falloff:reach);
    for(let y=fromY;y<toY;y++){
      const py=Math.abs((y+.5)*height/h-cy);
      const dy=(ellipse?py:Math.max(0,py-armY))*divideY;
      for(let x=fromX;x<toX;x++){
        const px=Math.abs((x+.5)*width/w-cx);
        const dx=(ellipse?px:Math.max(0,px-armX))*divideX;
        const weight=1-dx*dx-dy*dy;
        if(weight>0)density[y*w+x]+=strength*weight*weight*weight;
      }
    }
  }
  for(let i=0;i<density.length;i++)density[i]=floor+(1-floor)*Math.exp(-density[i]);
  return density;
}

// New labels are protected on the first frame. Where a label goes away,
// restore the same underlying wave gently instead of cutting to full ink.
export function releaseQuietMask(from,target,out,progress){
  const position=smooth(progress);
  for(let i=0;i<out.length;i++)out[i]=target[i]<=from[i]?target[i]:from[i]+(target[i]-from[i])*position;
  return out;
}

export function wavePixels(grid,phase=.85,quiet=null,out=new Uint8ClampedArray(grid.w*grid.h*4),marks=null,inks=null){
  const {w,h}=grid;
  const square=inks?.square??SQUARE_BLUE,echo=inks?.echo??ECHO_BLUE;
  out.fill(0);
  marks?.fill(0);
  for(let x=0;x<w;x++){
    const u=(x+.5)/w;
    const lead=.73-.43*u+Math.sin(u*8+.45-phase)*.14+Math.sin(u*18+.4+phase*.53)*.043;
    const fork=lead+.215+Math.sin(u*13+1.5-phase*.42)*.062;
    const curl=lead-.32+Math.sin(u*9-1.4+phase*.67)*.11;
    // Bring a thinner, quieter crest above the main plot. Per-control
    // attenuation still sets how much reaches the foreground text.
    const high=.118+Math.sin(u*8.3+1.7-phase*.4)*.060+Math.sin(u*17-phase*.31)*.017;
    const crest=.79+.055*Math.sin(u*8.3+1.7+phase*.22);
    const wake=.86+Math.sin(u*10+phase*.8)*.078;
    const echoBias=.46+.54*smooth((u-.17)/.66);
    for(let y=0;y<h;y++){
      const v=(y+.5)/h;
      const primary=.965*smooth(1-Math.abs(v-lead)/.218);
      const forkInk=.71*smooth(1-Math.abs(v-fork)/.164);
      const curlInk=.65*smooth(1-Math.abs(v-curl)/.143);
      const north=crest*smooth(1-Math.abs(v-high)/.101);
      const wakeInk=.48*smooth(1-Math.abs(v-wake)/.116);
      const energy=Math.max(.106,primary,forkInk,curlInk,north,wakeInk);
      const threshold=(BAYER[(x&3)+(y&3)*4]+.5)/16;
      // Set the number of printed dots separately from the ink's strength.
      // The density ceiling keeps dark gaps even at the strongest crest.
      const density=Math.min(.81,.095+.85*energy);
      if(density<threshold)continue;
      // Round the quieter wake and side waves, not the main or upper ridges.
      // Blend the two dot screens along those contours instead of scattering
      // randomly across text and data.
      const tail=Math.max(forkInk,wakeInk,.79*curlInk);
      const center=Math.max(primary,north);
      const dotMix=.83*echoBias*smooth((tail-center+.035)/.35)*smooth((v-.22)/.14);
      const dotGate=(BAYER[((x+1)&3)+((y+2)&3)*4]+.5)/16;
      const round=dotMix>dotGate;
      const toneGate=(BAYER[((x+2)&3)+((y+1)&3)*4]+.5)/16;
      const tone=Math.min(3,Math.floor(3*clamp((energy-.12)/.64)+toneGate));
      const [red,green,blue]=(round?echo:square)[tone];
      const cell=y*w+x,rgba=cell*4,e2=energy*energy;
      const ink=6+163*energy-17*e2*e2*energy;
      if(round&&marks)marks[cell]=energy<.42?1:energy<.64?2:3;
      out[rgba]=red;out[rgba+1]=green;out[rgba+2]=blue;
      out[rgba+3]=ink*(quiet?.[cell]??1);
    }
  }
  return out;
}

// Fill at 4 subpixels per axis, independent of the device pixel ratio,
// so the one visible canvas never exceeds 60,000 * 16 pixels.
export function rasterizeWave(grid,rgba,marks,out){
  const sub=WAVE_SUBPIXELS,{w,h}=grid,stride=w*sub;
  const dst=new Uint32Array(out.buffer,out.byteOffset,out.length/4);
  const colors=new Uint32Array(rgba.buffer,rgba.byteOffset,rgba.length/4);
  dst.fill(0);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const cell=y*w+x,alpha=rgba[cell*4+3];
    if(!alpha)continue;
    let p=y*sub*stride+x*sub;
    const word=colors[cell],kind=marks[cell];
    if(!kind){
      for(let iy=0;iy<sub;iy++,p+=stride)dst[p]=dst[p+1]=dst[p+2]=dst[p+3]=word;
    }else{
      const rgb=word&RGB_BITS,stencil=DOT_COVERAGE[kind-1];
      for(let iy=0;iy<sub;iy++,p+=stride)for(let ix=0;ix<sub;ix++){
        const coverage=stencil[iy*sub+ix];
        if(coverage)dst[p+ix]=rgb|(((alpha*coverage+8)>>4)<<ALPHA_SHIFT);
      }
    }
  }
  return out;
}

export function atlasWave(canvas,measureZones){
  const ctx=canvas.getContext('2d');
  if(!ctx)return {setMotion(){},setAppearance(){},layout(){}};
  let enabled=false,dirty=true,grid=null,gain=null,frame=0,last=0,phase=.85,image=null,colors=null,marks=null,inks=null,strength=1;
  let targetGain=null,fadeFrom=null,fadeAt=0,paintedAt=-Infinity;
  function layout(){
    dirty=true;
    if(frame===0&&strength>0&&!document.hidden)frame=requestAnimationFrame(draw);
  }
  function draw(timestamp){
    frame=0;
    if(document.hidden||strength===0)return;
    const paintDue=timestamp-paintedAt>=FRAME_MS;
    const relayout=dirty&&paintDue;
    if(relayout){
      const {width,height}=canvas.getBoundingClientRect();
      grid=waveGrid(width,height);
      const wide=grid.w*WAVE_SUBPIXELS,tall=grid.h*WAVE_SUBPIXELS;
      if(!image||canvas.width!==wide||canvas.height!==tall){
        canvas.width=wide;canvas.height=tall;
        image=ctx.createImageData(wide,tall);
        colors=new Uint8ClampedArray(grid.w*grid.h*4);
        marks=new Uint8Array(grid.w*grid.h);
        gain=null;fadeFrom=null;
      }
      const next=quietWaveMask(grid,measureZones());
      if(enabled&&gain){
        fadeFrom??=new Float32Array(gain.length);
        fadeFrom.set(gain);targetGain=next;fadeAt=timestamp;
      }else{
        gain=next;targetGain=null;
      }
      dirty=false;
    }
    const animate=enabled&&paintDue;
    if(relayout||animate){
      if(animate){phase+=last?Math.min(.028,(timestamp-last)*DRIFT_PER_MS):0;last=timestamp;}
      if(targetGain){
        const progress=(timestamp-fadeAt)/150;
        if(!enabled||progress>=1){gain=targetGain;targetGain=null;}
        else releaseQuietMask(fadeFrom,targetGain,gain,progress);
      }
      wavePixels(grid,phase,gain,colors,marks,inks);
      rasterizeWave(grid,colors,marks,image.data);
      ctx.putImageData(image,0,0);
      paintedAt=timestamp;
    }
    if(enabled||dirty)frame=requestAnimationFrame(draw);
  }
  const resize=new ResizeObserver(layout);
  resize.observe(canvas);
  const shell=document.querySelector('.shell');
  if(shell)resize.observe(shell);
  window.addEventListener('scroll',({target})=>{
    if(target===document||target===window||target.closest?.('.shell'))layout();
  },{passive:true,capture:true});
  document.addEventListener('visibilitychange',()=>{
    if(frame)cancelAnimationFrame(frame);
    frame=0;last=0;
    if(!document.hidden)layout();
  });
  document.fonts?.ready.then(layout);
  layout();
  return {
    layout,
    setMotion(on){enabled=!!on;last=0;layout();},
    setAppearance(nextInks,opacity){
      inks=nextInks;
      strength=opacity;
      canvas.style.opacity=String(strength);
      canvas.hidden=strength===0;
      if(frame)cancelAnimationFrame(frame);
      frame=0;last=0;
      layout();
    },
  };
}
