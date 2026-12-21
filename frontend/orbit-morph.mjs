import { ORBIT_START, sectorPath } from './orbit.mjs';

export const ORBIT_MORPH_MS = 460;
const TURN = 2 * Math.PI;
const SVG = 'http://www.w3.org/2000/svg';
const mix = (a,b,t) => a + (b-a)*t;
function ease(t) {
  t=Math.max(0,Math.min(1,t));
  return t*t*(3-2*t);
}
const phase = (t,from,to) => ease((t-from)/(to-from));

export function orbitMorphFrame(anchor, topRing, t) {
  const open=phase(t,0,.83), swivel=phase(t,.12,.83);
  const mid=(anchor.first+anchor.last)/2, finalMid=ORBIT_START+TURN/2;
  // Choose the seam nearest the selected arc, so a narrow sector on the left
  // never sweeps the long way around to open the entire ring.
  const alignedMid=finalMid+Math.round((mid-finalMid)/TURN)*TURN;
  const center=mix(mid,alignedMid,swivel);
  const span=mix(anchor.last-anchor.first,TURN,open);
  const breath=Math.sin(Math.PI*open);
  return {
    band:{
      first:center-span/2,last:center+span/2,
      inner:mix(anchor.inner,topRing.inner,open)-3*breath,
      outer:mix(anchor.outer,topRing.outer,open)+6*breath,
    },
    siblings:1-phase(t,0,.42),
    anchor:1-phase(t,.37,.91),
    children:phase(t,.22,.85),
    deeper:phase(t,.63,1),
    labels:phase(t,.72,.98),
  };
}

export function orbitFanSector(sector,band) {
  const scale=(band.last-band.first)/TURN;
  return {
    ...sector,
    first:band.first+(sector.first-ORBIT_START)*scale,
    last:band.first+(sector.last-ORBIT_START)*scale,
    inner:band.inner,
    outer:band.outer,
  };
}

function part(tag,attrs={}) {
  const node=document.createElementNS(SVG,tag);
  for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);
  return node;
}

const arcPath = ({first,last,inner,outer}) => sectorPath(first,last,inner,outer);

export function startOrbitMorph(frame,graph,source,destination,onFinish) {
  const cells=graph.querySelector('.orbit-cells');
  const primary=cells.querySelector('.orbit-primary'), deeper=cells.querySelector('.orbit-deeper');
  const shapes=new Map([...primary.querySelectorAll('[data-mark]')].map(mark=>[
    mark.dataset.mark,mark.querySelector('.orbit-shape'),
  ]));
  const top=destination.sectors.filter(sector=>sector.depth===0);
  if(!top.length)return null;

  // The outgoing snapshot is decorative, with no cloned buttons, ids or
  // labels. Per animation frame only the lead arc and the bounded first ring
  // change geometry; the already-rendered deeper rings fade as one group.
  const overlay=part('g',{class:'orbit-morph-ghost','aria-hidden':'true'});
  const context=part('g');
  for(const sector of source.sectors) {
    if(sector.key===source.anchor.key)continue;
    const opacity=source.highlighted!=null&&source.highlighted!==String(sector.branch)?'.40':'1';
    context.append(part('path',{d:sector.path,fill:sector.fill,opacity}));
  }
  const anchor=part('path',{'data-morph-anchor':'',fill:source.anchor.fill});
  overlay.append(context,anchor);
  graph.insertBefore(overlay,cells);
  frame.setAttribute('data-orbit-morph','');

  let raf=null,started=null,ended=false;
  const displayed=new Map();
  function paint(t) {
    const step=orbitMorphFrame(source.anchor,top[0],t);
    anchor.setAttribute('d',arcPath(step.band));
    anchor.style.opacity=step.anchor;
    context.style.opacity=step.siblings;
    primary.style.opacity=step.children;
    primary.style.pointerEvents=step.children<.28?'none':'';
    deeper.style.opacity=step.deeper;
    deeper.style.pointerEvents=step.deeper<.34?'none':'';
    cells.style.setProperty('--orbit-morph-labels',step.labels);
    for(const sector of top) {
      const piece=orbitFanSector(sector,step.band),path=arcPath(piece);
      displayed.set(sector.key,{...piece,path});
      shapes.get(sector.key).setAttribute('d',path);
    }
  }
  function finish(discard=false) {
    if(ended)return;
    ended=true;
    if(raf!==null)cancelAnimationFrame(raf);
    if(discard)return;
    overlay.remove();
    frame.removeAttribute('data-orbit-morph');
    frame.removeAttribute('data-depth-change');
    for(const layer of [primary,deeper]){
      layer.style.removeProperty('opacity');
      layer.style.removeProperty('pointer-events');
    }
    cells.style.removeProperty('--orbit-morph-labels');
    for(const sector of top)shapes.get(sector.key).setAttribute('d',sector.path);
    onFinish();
  }
  function tick(time) {
    if(!frame.isConnected){finish(true);return;}
    started??=time;
    const t=(time-started)/ORBIT_MORPH_MS;
    if(t>=1){finish();return;}
    paint(t);
    raf=requestAnimationFrame(tick);
  }
  paint(0);
  raf=requestAnimationFrame(tick);
  return {
    finish,
    // A quick second click starts where its wedge is actually painted.
    capture:sector=>({
      anchor:displayed.get(sector.key)??sector,
      sectors:destination.sectors.map(mark=>displayed.get(mark.key)??mark),
    }),
  };
}
