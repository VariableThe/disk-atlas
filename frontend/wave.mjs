// Original ordered-dither field for the whole window. No assets or network requests.
const BAYER=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
const CELL=6, MAX_CELLS=60_000, FRAME_MS=1000/22;
const clamp=(x, min=0, max=1)=>Math.max(min,Math.min(max,x));
function smooth(x){ x=clamp(x); return x*x*(3-2*x); }

export function waveGrid(width,height){
  width=Math.max(1,Math.ceil(width)); height=Math.max(1,Math.ceil(height));
  let cell=Math.max(CELL,Math.ceil(Math.sqrt(width*height/MAX_CELLS)),Math.ceil(Math.max(width,height)/MAX_CELLS));
  let w=Math.ceil(width/cell),h=Math.ceil(height/cell);
  while(w*h>MAX_CELLS){cell++;w=Math.ceil(width/cell);h=Math.ceil(height/cell);}
  return {w,h,cell,width,height};
}

// Soft pockets dim the wave under actual controls, not whole rectangular panes.
// Regions are viewport coordinates; scrolling/resize uses the same fixed field.
export function quietWaveMask(grid,regions){
  const {w,h,width,height}=grid, gain=new Float32Array(w*h).fill(1);
  for(const {left,top,right,bottom,quiet,falloff,ellipse} of regions){
    if(right<=left||bottom<=top||falloff<=0)continue;
    const fromX=clamp(Math.floor((left-falloff)/width*w),0,w);
    const toX=clamp(Math.ceil((right+falloff)/width*w),0,w);
    const fromY=clamp(Math.floor((top-falloff)/height*h),0,h);
    const toY=clamp(Math.ceil((bottom+falloff)/height*h),0,h);
    const cx=(left+right)/2,cy=(top+bottom)/2,rx=(right-left)/2,ry=(bottom-top)/2;
    for(let y=fromY;y<toY;y++){
      const py=(y+.5)*height/h;
      for(let x=fromX;x<toX;x++){
        const px=(x+.5)*width/w;
        const distance=ellipse
          ? (Math.hypot((px-cx)/rx,(py-cy)/ry)-1)*Math.min(rx,ry)
          : Math.hypot(Math.max(0,left-px,px-right),Math.max(0,top-py,py-bottom));
        const factor=quiet+(1-quiet)*smooth(distance/falloff);
        const i=y*w+x;
        gain[i]=Math.min(gain[i],factor);
      }
    }
  }
  return gain;
}

export function wavePixels(grid,phase=.85,quiet=null,out=new Uint8ClampedArray(grid.w*grid.h*4)){
  const {w,h}=grid;
  out.fill(0);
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
    for(let y=0;y<h;y++){
      const v=(y+.5)/h;
      const energy=Math.max(
        .106,
        .965*smooth(1-Math.abs(v-lead)/.218),
        .71*smooth(1-Math.abs(v-fork)/.164),
        .65*smooth(1-Math.abs(v-curl)/.143),
        crest*smooth(1-Math.abs(v-high)/.101),
        .48*smooth(1-Math.abs(v-wake)/.116),
      );
      const threshold=(BAYER[(x&3)+(y&3)*4]+.5)/16;
      if(energy*.86<threshold)continue;
      const light=smooth((energy-.48)/.52),cell=y*w+x,rgba=cell*4;
      out[rgba]=37+12*light;out[rgba+1]=97+25*light;out[rgba+2]=251;
      out[rgba+3]=(10+195*energy)*(quiet?.[cell]??1);
    }
  }
  return out;
}

export function atlasWave(canvas,measureZones){
  const ctx=canvas.getContext('2d');
  if(!ctx)return {setMotion(){},layout(){}};
  let enabled=false,dirty=true,grid=null,gain=null,frame=0,last=0,phase=.85,image=null;
  function layout(){
    dirty=true;
    if(frame===0&&!document.hidden)frame=requestAnimationFrame(draw);
  }
  function draw(timestamp){
    frame=0;
    if(document.hidden)return;
    const relayout=dirty;
    if(relayout){
      const {width,height}=canvas.getBoundingClientRect();
      grid=waveGrid(width,height);
      if(!image||canvas.width!==grid.w||canvas.height!==grid.h){
        canvas.width=grid.w;canvas.height=grid.h;
        image=ctx.createImageData(grid.w,grid.h);
      }
      gain=quietWaveMask(grid,measureZones());
      dirty=false;
    }
    const animate=enabled&&(!last||timestamp-last>=FRAME_MS);
    if(relayout||animate){
      if(animate){phase+=last?Math.min(.055,(timestamp-last)/2150):0;last=timestamp;}
      wavePixels(grid,phase,gain,image.data);
      ctx.putImageData(image,0,0);
    }
    if(enabled)frame=requestAnimationFrame(draw);
  }
  const resize=new ResizeObserver(layout);
  resize.observe(canvas);
  const shell=document.querySelector('.shell');
  if(shell)resize.observe(shell);
  window.addEventListener('scroll',layout,{passive:true});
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
  };
}
