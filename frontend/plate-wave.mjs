// Original low-resolution dither field for the ring plate. No asset downloads.
const BAYER=[0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
export function platePixels(w,h,phase=.9){
    const out=new Uint8ClampedArray(w*h*4),aspect=w/h;
    for(let y=0;y<h;y++){
      const v=y/h;
      for(let x=0;x<w;x++){
        if(x===0||y===0||x===w-1||y===h-1)continue;
        const u=x/w,rad=Math.hypot((u-.5)*aspect,v-.50);
        const perimeter=Math.max(0,Math.min(1,(rad-.37)*9));
        const s=v-.52+(u-.5)*.72;
        const crest=Math.sin(u*8.4-phase)*.16+Math.sin(u*16+phase*.57)*.071;
        const distance=Math.abs(s-crest);
        const flow=Math.max(0,1-distance*4.4)*.91;
        const ripple=Math.max(0,.75-Math.abs(s-crest-.30)*4.1)*.59;
        // Let the wave die out before the viewport edge. The plate has no frame
        // to catch a hard cropped line; the pixels belong to the same surface.
        const xFade=Math.min(1,Math.min(u,1-u)*14);
        const yFade=Math.min(1,Math.min(v,1-v)*14);
        const t=Math.max(flow,ripple)*perimeter*xFade*yFade*1.26;
        if(t<(BAYER[(x%4)+(y%4)*4]+.5)/16)continue;
        const light=Math.max(0,t-.52);
        const i=(y*w+x)*4;
        out[i]=37+18*light;out[i+1]=97+45*light;out[i+2]=251;
        out[i+3]=82+Math.min(.99,t)*155;
      }
    }
    return out;
}
export function plateWave(canvas, enabled){
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  let running=enabled,alive=true,visible=true,frame=0,last=0,phase=.9;
  function draw(){
    const w=canvas.width,h=canvas.height;
    if(w<2||h<2)return;
    ctx.putImageData(new ImageData(platePixels(w,h,phase),w,h),0,0);
  }
  function animate(t){
    frame=0;
    if(!alive||!running||!visible||document.hidden)return;
    if(t-last>1000/22){
      phase+=Math.min(.045,last?(t-last)/2650:0);last=t;draw();
    }
    frame=requestAnimationFrame(animate);
  }
  function sync(){
    if(frame)cancelAnimationFrame(frame);
    frame=0;last=0;draw();
    if(alive&&running&&visible&&!document.hidden)frame=requestAnimationFrame(animate);
  }
  const resize=new ResizeObserver(()=>{
    const rect=canvas.getBoundingClientRect();
    canvas.width=Math.max(1,Math.ceil(rect.width/6));
    canvas.height=Math.max(1,Math.ceil(rect.height/6));sync();
  });
  const observe=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();});
  resize.observe(canvas);observe.observe(canvas);
  document.addEventListener('visibilitychange',sync);
  return {
    setMotion(value){running=!!value;sync();},
    close(){alive=false;if(frame)cancelAnimationFrame(frame);resize.disconnect();observe.disconnect();document.removeEventListener('visibilitychange',sync);},
  };
}
