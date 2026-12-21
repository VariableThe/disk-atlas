// Measure actual text, never a whole pane. A range gives the rendered line
// bounds even when its element is a full-width button or a block heading.
const TEXT_ZONES=[
  ['.brand strong,.global-find span,.global-find kbd,.top-right span,.top-right button,.side-label,#nav .nav-item,.scan-source',.34,31],
  ['#hero-title',.27,52],
  ['#hero-copy,#scope-hint,.hero .actions button,#status-title,#status-description,.status .quiet,.scan-notes-head,.scan-notes-list p,.summary .stat,.summary button',.30,39],
  ['.android-layout .storage-overview h2,.android-layout .storage-overview dt,.android-layout .storage-overview dd,.android-layout .storage-overview strong,.android-layout .storage-overview p',.31,31],
  ['#view-title,#view-description,.view-controls button,.view-controls .depth-control span,.crumbs,.rollup-note,.scope-focus,.orbit-readout,.selection,footer',.31,33],
  // In dense lists, overlap consecutive line halos so they read as one
  // gradual gradient along each populated column rather than a row of stripes.
  ['.list-head span,.row .filename strong,.row .filename small,.row .size,.row-share',.40,42],
  ['.filter-line label,.filter-line button,.filter-line output,.filter-line > span,.group summary,.notice,.empty,.more,.age-band,.chartbar > span:first-child,.chartbar > span:last-child',.33,30],
];
// Bound worst-case layout work, including scrolling a wide index or showing
// extra results. The backing grid and the 22 FPS render budget are unchanged.
const MAX_TEXT_ZONES=200;
const CLIP_SELECTOR='.list-body,.bars-chart,.scan-notes-list,#nav,.filename,.crumbs,.hero-inner';

function intersect(a,b){
  const left=Math.max(a.left,b.left),right=Math.min(a.right,b.right);
  const top=Math.max(a.top,b.top),bottom=Math.min(a.bottom,b.bottom);
  return right>left&&bottom>top?{left,right,top,bottom}:null;
}
export function measureQuietZones(doc=document){
  const browser=doc.defaultView;
  const viewport={left:0,top:0,right:browser.innerWidth,bottom:browser.innerHeight};
  const range=doc.createRange(),edges=new Map(),zones=[];
  for(const [selector,quiet,falloff] of TEXT_ZONES){
    for(const element of doc.querySelectorAll(selector)){
      if(zones.length>=MAX_TEXT_ZONES)break;
      let visible=intersect(viewport,element.getBoundingClientRect());
      if(!visible)continue;
      // The ordinary rect of a row child can extend past its scroll viewport.
      // Allow its ink halo to feather out, but not for hidden text itself.
      for(let clip=element.closest(CLIP_SELECTOR);clip&&visible;clip=clip.parentElement?.closest(CLIP_SELECTOR)){
        if(!edges.has(clip))edges.set(clip,clip.getBoundingClientRect());
        visible=intersect(visible,edges.get(clip));
      }
      if(!visible)continue;
      const nodes=doc.createTreeWalker(element,4);
      for(let node=nodes.nextNode();node&&zones.length<MAX_TEXT_ZONES;node=nodes.nextNode()){
        if(!node.textContent.trim())continue;
        range.selectNodeContents(node);
        const rects=range.getClientRects();
        for(let i=0;i<rects.length&&zones.length<MAX_TEXT_ZONES;i++){
          const actual=intersect(visible,rects[i]);
          if(actual)zones.push({...actual,quiet,falloff});
        }
      }
    }
  }
  if(doc.body.classList.contains('mac-overlay')){
    // These bounds leave legibility around native traffic lights only.
    zones.push({left:18,top:22,right:74,bottom:36,quiet:.47,falloff:24});
  }
  // A broad, gentle oval under the circular plot, not a rectangular chart mat.
  const outline=doc.querySelector('.orbit-outline:not(.orbit-dashed)');
  if(outline){
    const {left,top,right,bottom}=outline.getBoundingClientRect();
    if(right>left&&bottom>top)zones.push({left,top,right,bottom,quiet:.51,falloff:132,ellipse:true});
  }
  return zones;
}

