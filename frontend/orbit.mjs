import { bytes, chartItems, GiB, day, sampleSnapshot } from './model.mjs';
import { contrastInk, contrastRatio } from './color.mjs';

// A sector's angle measures bytes. Depth is an actual folder level.
const TAU = 2 * Math.PI;
export const ORBIT_START = -Math.PI / 2;
const RING_BUDGETS = [32, 90, 126, 152, 152];
export const ORBIT_PALETTE = ['#2561FB','#4C5D78','#3A4861','#5F6F88','#354158','#4B5870','#68778C','#465975'];
export const PLATE = Object.freeze({ width:680, height:576, x:340, y:287, inner:83, outer:242 });

const rounded = n => Math.round(n*1000)/1000;
const point = (r,a) => [rounded(PLATE.x+Math.cos(a)*r),rounded(PLATE.y+Math.sin(a)*r)];
const pickColor = (n,accent) => n%ORBIT_PALETTE.length===0?accent:ORBIT_PALETTE[n%ORBIT_PALETTE.length];
const clamp = (n,low,high) => Math.min(high,Math.max(low,n));
const hex = n => Math.round(clamp(n,0,255)).toString(16).padStart(2,'0');
const asRGB = h => [1,3,5].map(i=>parseInt(h.slice(i,i+2),16));

function shade(color, depth, ordinal){
  const t=depth===0?0:clamp(.06+depth*.083+((ordinal%4)-1.5)*.077,.035,.53);
  const paper=[156,173,207], rgb=asRGB(color);
  return '#'+rgb.map((c,i)=>hex(c+(paper[i]-c)*t)).join('');
}

function inkFor(fill){
  const color=asRGB(fill),light='#f7fbff',dark='#0a1932';
  const lightContrast=contrastRatio(color,asRGB(light)),darkContrast=contrastRatio(color,asRGB(dark));
  if(lightContrast>=4.5&&lightContrast>=darkContrast)return light;
  if(darkContrast>=4.5)return dark;
  return contrastInk(color);
}

export function sectorPath(first,last,inner,outer){
  // Two half arcs also support a single-child circle.
  const span=last-first;
  const end=first+Math.min(span,TAU-.00001);
  const mid=(first+end)/2;
  const [p,m,q,u,n,v]=[point(outer,first),point(outer,mid),point(outer,end),point(inner,end),point(inner,mid),point(inner,first)];
  const arc=(r,s,x)=>'A'+r+','+r+' 0 0 '+s+' '+x.join(',');
  return 'M'+p.join(',')+arc(outer,1,m)+arc(outer,1,q)+'L'+u.join(',')+arc(inner,0,n)+arc(inner,0,v)+'Z';
}

function letterPath(first,last,r){
  const pad=Math.min(.013,(last-first)/6);
  const a=first+pad,b=last-pad,mid=(a+b)/2;
  const start=point(r,a), end=point(r,b), relay=point(r,mid);
  // Flow reversed across the lower half so text remains upright.
  const flip=Math.sin(mid)>.02;
  const from=flip?end:start, to=flip?start:end, sweep=flip?0:1;
  return 'M'+from.join(',')+'A'+r+','+r+' 0 0 '+sweep+' '+relay.join(',')+'A'+r+','+r+' 0 0 '+sweep+' '+to.join(',');
}

function abbreviate(name,arcLength,px){
  const chars=Array.from(name);
  const allowance=Math.floor((arcLength-12)/(px*.62));
  if(allowance<5)return '';
  return chars.length<=allowance?name:chars.slice(0,allowance-1).join('')+'…';
}

function pack(index,id,metric,span,max,threshold){
  const candidates=chartItems(index,id,metric,Math.max(2,max));
  if(!candidates.length)return [];
  const total=Math.max(index.nodes[id][metric],candidates.reduce((n,item)=>n+item.value,0));
  if(!total)return [];
  const result=[];let compact=0,count=0;
  for(const item of candidates){
    if(result.length<max-1 && item.id!==null && item.value/total*span>=threshold){
      result.push(item);
    }else{compact+=item.value;count++;}
  }
  if(compact>0){
    const single=candidates.find(c=>c.id===null&&c.value===compact&&count===1);
    result.push(single??{id:null,name:'Grouped detail',value:compact});
  }
  return result.map(x=>({...x,fraction:x.value/total}));
}

export function orbitLayout(index, folder, metric, wanted=5, accent=ORBIT_PALETTE[0]){
  const levels=clamp(Math.trunc(wanted)||5,1,5);
  const width=(PLATE.outer-PLATE.inner)/levels;
  const sectors=[];
  const branches=new Map();
  let frontier=[{id:folder,first:ORBIT_START,last:ORBIT_START+TAU,key:'root',branch:null}];
  for(let depth=0;depth<levels&&frontier.length;depth++){
    const next=[];
    let remaining=RING_BUDGETS[depth];
    // Larger visible parents receive the limited number of rendered slots first.
    frontier.sort((a,b)=>(b.last-b.first)-(a.last-a.first));
    for(const parent of frontier){
      if(remaining<1)break;
      const cap=depth===0?Math.min(remaining,32):Math.min(remaining,18);
      const items=pack(index,parent.id,metric,parent.last-parent.first,cap,depth===0?.012:.008+depth*.0021);
      let first=parent.first;
      for(const [ordinal,item] of items.entries()){
        const last=Math.min(parent.last,first+item.fraction*(parent.last-parent.first));
        if(last-first<.000075){first=last;continue;}
        const inner=PLATE.inner+depth*width+.62,outer=inner+width-1.24;
        const branch=depth===0?(item.id??-1):parent.branch;
        const base=depth===0?(item.id===null?'#5B6D96':pickColor(ordinal,accent)):(branches.get(branch)??'#4A566E');
        if(depth===0)branches.set(branch,base);
        const fill=item.id===null?'#323E53':shade(base,depth,ordinal);
        const key=parent.key+'-'+ordinal;
        const fontSize=depth===0?13:depth<3?11:9;
        const mid=(inner+outer)/2;
        const label=item.id===null?'':abbreviate(item.name,(last-first)*mid,fontSize);
        const sector={
          ...item,key,parentKey:parent.key,branch,depth,first,last,inner,outer,fill,ink:inkFor(fill),label,fontSize,
          path:sectorPath(first,last,inner,outer),
          labelPath:label?letterPath(first,last,mid):null,
          percentage:index.nodes[folder][metric]>0?100*item.value/index.nodes[folder][metric]:0,
        };
        sectors.push(sector);
        remaining--;
        if(item.id!==null&&index.nodes[item.id].kind==='folder'&&last-first>.020)
          next.push({id:item.id,key,first,last,branch});
        first=last;
      }
    }
    frontier=next;
  }
  return {sectors,branches,levels,folder,metric,value:index.nodes[folder][metric],label:index.nodes[folder].name};
}

const node=(tag,attrs={},children=[],text)=>({tag,attrs,children,text});
export function orbitScene(layout){
  const {x,y,outer,inner,width,height}=PLATE;
  const title=node('title',{id:'atlas-orbit-title'},[], 'Allocation rings');
  const desc=node('desc',{id:'atlas-orbit-desc'},[], 'Each ring is one folder level deeper. Arc lengths show each item’s share of the open folder.');
  const guide=[node('circle',{cx:x,cy:y,r:outer+10,class:'orbit-outline'}),
    node('circle',{cx:x,cy:y,r:outer+18,class:'orbit-outline orbit-dashed'})];
  for(let t=0;t<40;t++){
    const a=ORBIT_START+t*TAU/40,major=t%10===0;
    const p=point(outer+11,a),q=point(outer+(major?22:15),a);
    guide.push(node('line',{x1:p[0],y1:p[1],x2:q[0],y2:q[1],class:major?'orbit-tick major':'orbit-tick'}));
    if(major){
      const v=point(outer+31,a);
      guide.push(node('text',{x:v[0],y:v[1]+3,class:'orbit-scale'},[],t*2.5+'%'));
    }
  }
  const definitions=[];
  const cells=layout.sectors.map(mark=>{
    const attrs={class:'orbit-sector'+(mark.id===null?' grouped':''),'data-mark':mark.key,'data-branch':mark.branch};
    const pieces=[node('title',{},[],mark.name+' · '+bytes(mark.value))];
    pieces.push(node('path',{d:mark.path,fill:mark.fill,class:'orbit-shape'}));
    if(mark.label){
      const id='orbit-arc-'+mark.key;
      definitions.push(node('path',{id,d:mark.labelPath}));
      pieces.push(node('text',{fill:mark.ink,'font-size':mark.fontSize,class:'orbit-arc-name'},[
        node('textPath',{href:'#'+id,startOffset:'50%'},[],mark.label),
      ]));
    }
    return node('g',attrs,pieces);
  });
  const hub=node('g',{class:'orbit-hub','data-hub':'true'},[
    node('circle',{cx:x,cy:y,r:inner-8,class:'orbit-disc-shadow'}),
    node('circle',{cx:x,cy:y,r:inner-12,class:'orbit-disc'}),
    node('text',{x,y:y-19,class:'orbit-measure'},[],layout.metric==='allocated'?'On disk':'File sizes'),
    node('text',{x,y:y+13,class:'orbit-total'},[],bytes(layout.value)),
    node('text',{x,y:y+35,class:'orbit-dir'},[],layout.folder===0?'Selected scope':'Go up a folder'),
  ]);
  return node('svg',{viewBox:'0 0 '+width+' '+height,role:'group','aria-labelledby':'atlas-orbit-title atlas-orbit-desc'},[
    title,desc,node('defs',{},definitions),node('g',{'aria-hidden':'true'},guide),
    node('g',{class:'orbit-cells'},[
      node('g',{class:'orbit-primary'},cells.filter((_,i)=>layout.sectors[i].depth===0)),
      node('g',{class:'orbit-deeper'},cells.filter((_,i)=>layout.sectors[i].depth>0)),
    ]),hub,
  ]);
}

/** Larger intentionally synthetic fixture for a five-level design check. */
export function orbitDemo(){
  const snap=sampleSnapshot();
  const groups=[
    ['Projects','Composites',['Set A','Set B','Set C'],5.6,'frame'],
    ['Media','Source footage',['January','February','March'],5.1,'roll'],
    ['Archive','Snapshots',['Release A','Release B','Release C'],4.1,'part'],
    ['Packages','Toolkits',['Desktop','Mobile','Shared'],3.6,'bundle'],
    ['Downloads','Imports',['Images','Audio','Documents'],2.3,'sample'],
  ];
  let serial=1;
  function folder(parent,name){
    const id=snap.nodes.length;
    snap.nodes.push({parent,name,kind:'folder',logical:0,allocated:4096,modified:snap.generated-12*day,hard_link_alias:false,incomplete:false});
    return id;
  }
  for(const [bucket,branch,layers,weight,prefix] of groups){
    const anchor=snap.nodes.findIndex(n=>n.parent===0&&n.name===bucket);
    const child=folder(anchor,branch);
    for(const [order,name] of layers.entries()){
      const parent=folder(child,name);
      for(let pass=0;pass<3;pass++){
        const group=folder(parent,'Batch '+String.fromCharCode(65+pass));
        for(let i=0;i<5+((order+pass)%3);i++){
          const seed=serial++;
          const g=weight*(1+(i+pass)%4)/(26+order*12+pass*4);
          const logical=Math.round(g*GiB)+seed;
          snap.nodes.push({parent:group,name:prefix+'-'+String(seed).padStart(3,'0')+'.bin',kind:'file',
            logical,allocated:Math.ceil(logical/4096)*4096,modified:snap.generated-day*(3+seed*3),hard_link_alias:false,incomplete:false});
        }
      }
    }
  }
  for(const item of snap.nodes)if(item.kind==='folder'){item.logical=0;item.allocated=4096;}
  for(let id=snap.nodes.length-1;id>0;id--){
    const n=snap.nodes[id],p=snap.nodes[n.parent];p.logical+=n.logical;p.allocated+=n.allocated;
  }
  snap.files=snap.nodes.filter(n=>n.kind==='file').length;
  snap.folders=snap.nodes.filter(n=>n.kind==='folder').length;
  snap.examined=snap.nodes.length-1;
  return snap;
}
