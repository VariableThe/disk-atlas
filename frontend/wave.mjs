// Original decorative Canvas animation. It does not use React Bits code.
const bayer = [
  0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5,
];
const CELL = 6;
const RATE = 1000 / 24;

export function atlasWave(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let enabled = !motion.matches;
  let visible = true;
  let raf;
  let previous = 0;
  let seed = 1.3;
  function paint() {
    const w = canvas.width, h = canvas.height;
    if (!w || !h) return;
    const pixels = ctx.createImageData(w,h);
    for (let y=0; y<h; y++) {
      const v=y/h;
      for (let x=0; x<w; x++) {
        const u=x/w;
        const crest=.57+Math.sin(u*9.5-seed)*.24+Math.sin(u*4+seed*.65)*.10;
        const top=.31+Math.sin(u*8.8+seed*.75)*.19;
        const bottom=.79+Math.sin(u*7.5-seed*.9)*.16;
        const core=Math.max(0,1-Math.abs(v-crest)*7.3);
        const ridge=Math.max(0,1-Math.abs(v-top)*9.0);
        const echo=Math.max(0,1-Math.abs(v-bottom)*9.7);
        const weave = core*.96 + ridge*.62 + echo*.47;
        const amplitude=weave*(.32+.76*u);
        const threshold=(bayer[(x%4)+(y%4)*4]+.5)/16;
        if (amplitude < threshold) continue;
        const i=(y*w+x)*4;
        const highlight = Math.max(0,Math.min(1,(amplitude-.45)*2));
        pixels.data[i] = 37 + 24*highlight;
        pixels.data[i+1] = 97 + 27*highlight;
        pixels.data[i+2] = 251;
        pixels.data[i+3] = 90 + 155*Math.min(amplitude,1);
      }
    }
    ctx.putImageData(pixels,0,0);
  }
  function loop(t) {
    raf=undefined;
    if (!enabled || !visible || document.hidden) return;
    if (t-previous > RATE) {
      seed += Math.min(previous ? (t-previous)/1450 : 0, .08);
      previous=t;
      paint();
    }
    if (raf === undefined) raf=requestAnimationFrame(loop);
  }
  function sync() {
    if (raf !== undefined) cancelAnimationFrame(raf);
    raf=undefined;
    previous=0;
    paint();
    if (enabled && visible && !document.hidden) raf=requestAnimationFrame(loop);
  }
  const resize=new ResizeObserver(() => {
    const {width,height}=canvas.getBoundingClientRect();
    canvas.width=Math.max(1,Math.ceil(width/CELL));
    canvas.height=Math.max(1,Math.ceil(height/CELL));
    sync();
  });
  resize.observe(canvas);
  const intersection=new IntersectionObserver(([e]) => { visible=e.isIntersecting; sync(); });
  intersection.observe(canvas);
  document.addEventListener('visibilitychange',sync);
  return next => { enabled=!!next && !motion.matches; sync(); };
}
