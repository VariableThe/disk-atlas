import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { DEFAULT_PREFS, PALETTES, PREF_KEY, paletteFor, readPreferences, savePreferences, validatePreferences } from '../frontend/preferences.mjs';
import { contrastInk, contrastRatio, hexToRgb, hsvToRgb, hueAt, inputNumber, normalizeHex, rgbToHex, rgbToHsv } from '../frontend/color.mjs';
import { orbitDemo, orbitLayout, orbitScene, sectorPath, PLATE, ORBIT_START } from '../frontend/orbit.mjs';
import { orbitMorphFrame, orbitFanSector } from '../frontend/orbit-morph.mjs';
import { waveGrid, quietWaveMask, releaseQuietMask, wavePixels, rasterizeWave, WAVE_SUBPIXELS } from '../frontend/wave.mjs';
import {
  bytes, KiB, MiB, GiB, day, createIndex, filePath, branch, stageReview,
  summaryOf, largest, searchFiles, possibleCopies, ageBand, ageGroups, chartItems, squarify, sampleSnapshot,
} from '../frontend/model.mjs';

const stamp = 1_800_000_000;
const model = () => createIndex(sampleSnapshot(stamp));
const find = (index, name) => index.nodes.findIndex(node => node.name === name);

test('sizes are byte-accurate for common units', () => {
  assert.equal(bytes(0), '0 B');
  assert.equal(bytes(1023), '1,023 B');
  assert.equal(bytes(KiB), '1 KiB');
  assert.equal(bytes(1.5 * GiB), '1.5 GiB');
});

test('path and branch follow the scanner parent indexes', () => {
  const index=model(), id=find(index,'studio-sequence.mov');
  assert.deepEqual(branch(index,id).map(n=>index.nodes[n].name),['Demo disk','Projects','Renders','studio-sequence.mov']);
  assert.equal(filePath(index,id),'/Demo disk/Projects/Renders/studio-sequence.mov');
});

test('search uses path tokens, sorts, and honors the size filter', () => {
  const index=model();
  const hits=searchFiles(index,'project sequence','allocated',MiB);
  assert.deepEqual(hits.map(id=>index.nodes[id].name),['studio-sequence.mov','preview-sequence.mov']);
  assert.equal(searchFiles(index,'missing','logical').length,0);
  assert.equal(largest(index,'logical')[0],find(index,'studio-sequence.mov'));
});

test('review totals avoid overlapping parents and children', () => {
  const index=model(), id=find(index,'studio-sequence.mov'), p=find(index,'Renders');
  const staged=stageReview(index,stageReview(index,[],id),p);
  assert.deepEqual(staged,[p]);
  assert.equal(stageReview(index,staged,id),staged);
  assert.equal(summaryOf(index,staged).allocated,index.nodes[p].allocated);
  assert.equal(stageReview(index,staged,0),staged);
});

test('copy grouping excludes empty files and hard-link aliases', () => {
  const snapshot=sampleSnapshot(stamp);
  const node=snapshot.nodes.find(n=>n.name==='linux-disk-image.iso');
  snapshot.nodes.push({...node, name:'its third link.iso',hard_link_alias:true});
  snapshot.nodes.push({...node, name:'empty-2',logical:0,allocated:0});
  const index=createIndex(snapshot), groups=possibleCopies(index);
  assert.equal(groups.length,1);
  assert.equal(groups[0].ids.length,2);
  assert(groups[0].ids.every(id=>index.nodes[id].logical===groups[0].size));
});

test('age is based on modification time and preserves unknown values', () => {
  assert.equal(ageBand({modified:null},stamp),'unknown');
  assert.equal(ageBand({modified:stamp-30*day},stamp),'middle');
  assert.equal(ageBand({modified:stamp-365*day},stamp),'old');
  const index=model();
  assert.equal(ageGroups(index,'allocated').reduce((n,g)=>n+g.count,0),index.files.length);
});

test('grouping preserves total represented footprint', () => {
  const index=model(), items=chartItems(index,0,'logical',3);
  assert.equal(items.length,3);
  assert.equal(items[2].id,null);
  assert.equal(items.reduce((n,g)=>n+g.value,0),index.nodes[0].logical);
});

test('startup Data path anchors preserve real hierarchy paths', () => {
  const snapshot=sampleSnapshot(stamp);
  snapshot.root='/';
  const data=find({nodes:snapshot.nodes},'Projects');
  snapshot.nodes[data].name='Mac Data';
  snapshot.nodes[data].anchor='/System/Volumes/Data';
  const index=createIndex(snapshot), file=find(index,'studio-sequence.mov');
  assert.equal(filePath(index,file),'/System/Volumes/Data/Renders/studio-sequence.mov');
  assert.deepEqual(branch(index,file).map(id=>index.nodes[id].name),['Demo disk','Mac Data','Renders','studio-sequence.mov']);
});

test('overflow contributes to visible chart area, not searchable files or copies', () => {
  const snapshot=sampleSnapshot(stamp);
  snapshot.unindexed=10;
  snapshot.nodes[0].rollup={entries:10,allocated:98765,logical:67890};
  snapshot.nodes[0].allocated+=98765;
  snapshot.nodes[0].logical+=67890;
  const index=createIndex(snapshot);
  const chart=chartItems(index,0,'logical');
  assert.deepEqual(chart.find(item=>item.id===null),{id:null,value:67890,name:'Unindexed entries'});
  assert.equal(chart.reduce((total,item)=>total+item.value,0),snapshot.nodes[0].logical);
  assert.equal(searchFiles(index,'Unindexed','logical').length,0);
  assert.equal(possibleCopies(index).length,1);
});

test('orbital preview preserves angles and contains five real hierarchy levels', () => {
  const index=createIndex(orbitDemo());
  const layout=orbitLayout(index,0,'logical',5);
  const highest=Math.max(...layout.sectors.map(item=>item.depth));
  const first=layout.sectors.filter(item=>item.depth===0);
  const sum=first.reduce((total,s)=>total+s.last-s.first,0);
  assert.equal(highest,4);
  assert(Math.abs(sum-2*Math.PI)<1e-7);
  for(const s of first)assert(Math.abs((s.last-s.first)/(2*Math.PI)-s.value/index.nodes[0].logical)<1e-9);
  assert(layout.sectors.length<560);
  assert(layout.sectors.filter(s=>s.label).length>8);
  const map=new Map(layout.sectors.map(s=>[s.key,s]));
  for(const s of layout.sectors.filter(s=>s.depth)){
    const parent=map.get(s.parentKey);
    assert(parent.first-1e-10<=s.first&&parent.last+1e-10>=s.last);
    assert(s.outer<=PLATE.outer+1e-10);
    assert.equal(s.branch,parent.branch);
  }
  assert(!sectorPath(0,2*Math.PI,20,30).includes('NaN'));
  assert.equal(orbitScene(layout).tag,'svg');
  assert.equal(Math.max(...orbitLayout(index,0,'logical',2).sectors.map(s=>s.depth)),1);
});

test('preferences accept only known display choices, survive reload, and fail quietly when storage is blocked', () => {
  const map=new Map();
  const storage={getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,value)};
  const full={accent:'teal',texture:'soft',motion:'paused',map:'Treemap',metric:'logical',customAccent:null};
  assert.deepEqual(readPreferences(storage),DEFAULT_PREFS);
  assert.equal(savePreferences({...full,path:'/ignored',newField:true},storage),true);
  assert.deepEqual(JSON.parse(map.get(PREF_KEY)),full);
  assert.deepEqual(readPreferences(storage),full);
  map.set(PREF_KEY,'{"accent":"__proto__","texture":"orphan","motion":"system","map":"Rings","metric":42}');
  assert.deepEqual(readPreferences(storage),DEFAULT_PREFS);
  map.set(PREF_KEY,'x'.repeat(1025));
  assert.deepEqual(readPreferences(storage),DEFAULT_PREFS);
  const denied={getItem(){throw Error('denied');},setItem(){throw Error('denied');}};
  assert.deepEqual(readPreferences(denied),DEFAULT_PREFS);
  assert.equal(savePreferences(full,denied),false);
  assert.deepEqual(validatePreferences({accent:'red; background: url(https://invalid.example)',map:'Icicle'}),{...DEFAULT_PREFS,map:'Icicle'});
});

test('hex/RGB/HSV agree across sRGB and validate partial or out-of-range entries', () => {
  assert.equal(normalizeHex(' 00aF31 '),'#00AF31');
  for(const bad of [null,'#abc','#ABCDEF55','<bad>','rgb(1,2,3)','red; url(none)'])assert.equal(normalizeHex(bad),null);
  assert.equal(inputNumber('',0,255,true),null);
  assert.equal(inputNumber('256',0,255,true),null);
  assert.equal(inputNumber('4.5',0,255,true),null);
  assert.equal(inputNumber('0xff',0,255,true),null);
  assert.equal(inputNumber('39.5',0,100),39.5);
  assert.deepEqual(hsvToRgb({h:0,s:100,v:100}),[255,0,0]);
  assert.deepEqual(hsvToRgb({h:360,s:100,v:100}),[255,0,0]);
  assert.deepEqual(hsvToRgb({h:180,s:100,v:50}),[0,128,128]);
  assert.deepEqual(rgbToHsv([0,0,0],227),{h:227,s:0,v:0});
  assert.deepEqual(rgbToHsv([255,255,255]),{h:0,s:0,v:100});
  assert.equal(hueAt(0,-1),0);
  assert.equal(hueAt(1,0),90);
  assert.equal(hueAt(0,1),180);
  assert.equal(hueAt(-1,0),270);
  assert.equal(hueAt(0,0),null);
  for(const r of [0,19,128,216,255])for(const g of [0,53,128,214,255])for(const b of [0,52,180,250,255]){
    const rgb=[r,g,b];
    assert.deepEqual(hsvToRgb(rgbToHsv(rgb)),rgb);
    assert.equal(rgbToHex(hexToRgb(rgbToHex(rgb))),rgbToHex(rgb));
  }
});

test('custom color is normalized and retained without replacing a preset or storing arbitrary fields', () => {
  const exact=validatePreferences({accent:'custom',customAccent:'00af31',scannerScope:'not allowed'});
  assert.deepEqual(exact,{...DEFAULT_PREFS,accent:'custom',customAccent:'#00AF31'});
  const prep=validatePreferences({accent:'teal',customAccent:'00af31'});
  assert.equal(prep.accent,'teal');
  assert.equal(prep.customAccent,'#00AF31');
  assert.equal(paletteFor(prep),PALETTES.teal);
  assert.deepEqual(validatePreferences({accent:'custom',customAccent:'background-image'}),DEFAULT_PREFS);
});

test('arbitrary custom colors preserve exact saved hex but maintain readable foregrounds and distinguish focus', () => {
  const matte=hexToRgb('#090A0D');
  const rgb=v=>hexToRgb(v);
  for(const value of ['#000000','#020205','#FFFFFF','#FEFCFF','#FF0000','#FFFF00','#250063','#00FF00','#808080']){
    const prefs=validatePreferences({accent:'custom',customAccent:value});
    const p=paletteFor(prefs);
    assert.equal(prefs.customAccent,value);
    assert(contrastRatio(rgb(p.accent),rgb(p.ink))>=4.5,value);
    assert(contrastRatio(rgb(p.hover),rgb(p.ink))>=4.5,value);
    assert(contrastRatio(rgb(p.accent),matte)>=3.5,value);
    assert(contrastRatio(rgb(p.focus),matte)>=5.5,value);
    assert(contrastRatio(rgb(p.value),matte)>=6.2,value);
    assert(contrastRatio(rgb(value),rgb(contrastInk(rgb(value))))>=4.5,value);
  }
});

test('the accent colors the lead ring branch and is also used by the original wave', () => {
  const index=createIndex(orbitDemo());
  const accent=PALETTES.violet;
  const base=orbitLayout(index,0,'logical',5);
  const tinted=orbitLayout(index,0,'logical',5,accent.accent);
  assert.equal(tinted.sectors[0].fill,accent.accent.toLowerCase());
  assert.equal(tinted.value,base.value);
  assert.deepEqual(tinted.sectors.map(s=>s.path),base.sectors.map(s=>s.path));
  const grid=waveGrid(960,660);
  const cobalt=wavePixels(grid);
  const violet=wavePixels(grid,undefined,null,undefined,null,accent.wave);
  assert.notDeepEqual(violet,cobalt);
  for(let i=3;i<cobalt.length;i+=4)assert.equal(violet[i],cobalt[i],'preferences tint, but do not brighten, the underlying field');
});

test('the overlay is macOS-only and its replaced window array preserves the base window', () => {
  const json=path=>JSON.parse(readFileSync(new URL('../src-tauri/'+path,import.meta.url),'utf8'));
  const base=json('tauri.conf.json').app.windows[0];
  const overlay=json('tauri.macos.conf.json').app.windows[0];
  assert.equal(base.titleBarStyle,undefined);
  assert.equal(overlay.titleBarStyle,'Overlay');
  assert.equal(overlay.decorations,true);
  assert.equal(overlay.hiddenTitle,true);
  assert.deepEqual(overlay.trafficLightPosition,{x:18,y:22});
  for(const [name,value] of Object.entries(base))assert.equal(overlay[name],value);
  const cap=json('capabilities/macos-titlebar.json');
  assert.deepEqual(cap.platforms,['macOS']);
  assert.deepEqual(cap.windows,['main']);
  assert.deepEqual(cap.permissions,['core:window:allow-start-dragging','core:window:allow-internal-toggle-maximize']);
});

test('whole-window dither has more fine, quiet cobalt cells and still bounds oversized displays', () => {
  const grid=waveGrid(1440,990);
  assert.deepEqual(grid,{w:288,h:198,cell:5,width:1440,height:990});
  for(const [width,height] of [[0,0],[780,590],[7680,4320],[11309,641],[1,400000]]){
    const {w,h,cell}=waveGrid(width,height);
    assert(w>0&&h>0&&w*h<=60_000&&cell>=5);
  }
  const area=grid.w*grid.h,marks=new Uint8Array(area);
  const colors=new Uint8ClampedArray(area*4);
  const rgba=wavePixels(grid,undefined,null,colors,marks);
  assert.equal(rgba.length,area*4);
  const quadrant=[0,0,0,0],tones=new Set();
  let occupied=0,sum=0,peak=0,round=0;
  for(let y=0;y<grid.h;y++)for(let x=0;x<grid.w;x++){
    const i=(y*grid.w+x)*4,alpha=rgba[i+3];
    if(alpha>0){
      assert(rgba[i]<rgba[i+1]&&rgba[i+1]<rgba[i+2]);
      tones.add(rgba.slice(i,i+3).join(','));
      if(marks[i/4])round++;
      occupied++;sum+=alpha;peak=Math.max(peak,alpha);
    }
    if(alpha>40)quadrant[Number(x>=grid.w/2)+2*Number(y>=grid.h/2)]++;
  }
  assert(quadrant.every(count=>count>area*.025));
  assert(tones.size>=6&&tones.has('37,97,251'));
  assert(round/occupied>=.08&&round/occupied<=.24,'rounded echoes should remain an accent');
  assert(marks.subarray(0,grid.w*Math.floor(grid.h*.20)).every(d=>d===0),'the northern crest stays square');
  // 0.4.0 filled 39% of this same view, with a peak alpha of 198
  // and a mean alpha of 132 per occupied cell.
  assert(occupied/area>=.46&&occupied/area<=.52);
  assert(peak>=130&&peak<=150);
  assert(sum/occupied<103&&sum/area<49);
  const reuse=new Uint8ClampedArray(rgba.length);
  assert.equal(wavePixels(grid,1.05,null,reuse),reuse);
  assert.notDeepEqual(reuse,rgba);
});

test('halftone marks rasterize as soft circles without blurring the square dither', () => {
  const sub=WAVE_SUBPIXELS,grid={w:2,h:1};
  assert.equal(sub,4);
  const rgba=Uint8ClampedArray.of(37,97,251,149,74,123,225,110);
  const out=new Uint8ClampedArray(grid.w*grid.h*4*sub*sub);
  assert.equal(rasterizeWave(grid,rgba,Uint8Array.of(0,3),out),out);
  const alpha=(x,y)=>out[(y*grid.w*sub+x)*4+3];
  for(let y=0;y<sub;y++)for(let x=0;x<sub;x++)assert.equal(alpha(x,y),149);
  assert.equal(alpha(sub+1,1),110);
  assert(alpha(sub,0)<alpha(sub+1,0)&&alpha(sub+1,0)<alpha(sub+1,1));
  const max=waveGrid(7680,4320);
  assert(max.w*max.h*sub*sub<=960_000);
});

test('text halos keep a soft edge, additive overlaps, and full ink in unoccupied areas', () => {
  const grid=waveGrid(1440,990),raw=wavePixels(grid);
  const first={left:205,top:301,right:480,bottom:324,quiet:.22,falloff:44};
  const second={left:430,top:319,right:620,bottom:343,quiet:.27,falloff:42};
  const only=quietWaveMask(grid,[first]),quiet=quietWaveMask(grid,[first,second]);
  const by=(x,y)=>Math.floor(y/grid.height*grid.h)*grid.w+Math.floor(x/grid.width*grid.w);
  const center=only[by(307,312)],corner=only[by(206,302)];
  assert(center>.21&&center<.24);
  assert(corner>center+.026,'a text bounding box corner is not the same tone as the line');
  assert(quiet[by(458,324)]<only[by(458,324)],'overlap feathers into a stronger local fade');
  assert(quiet[by(458,324)]>.13,'overlap remains translucent');
  assert.equal(quiet[by(720,323)],1,'an empty gap between text and adjacent columns is not shaded');
  const across=[...Array(19)].map((_,i)=>only[by(307,313+i*5)]);
  assert(across.every((gain,i)=>i===0||(gain>=across[i-1]&&gain-across[i-1]<.165)));
  const dimmed=wavePixels(grid,undefined,quiet);
  let quieter=0;
  for(let i=3;i<raw.length;i+=4){
    assert(dimmed[i]<=raw[i]);
    if(raw[i]-dimmed[i]>24)quieter++;
  }
  assert(quieter>45);
});

test('a view change protects new labels immediately and eases the release of old halos', () => {
  const from=Float32Array.of(.2,.8,.5),target=Float32Array.of(.9,.25,.5),out=new Float32Array(3);
  assert.equal(releaseQuietMask(from,target,out,0),out);
  assert.deepEqual(out,Float32Array.of(.2,.25,.5));
  releaseQuietMask(from,target,out,.5);
  assert(Math.abs(out[0]-.55)<.0001);
  assert.equal(out[1],.25);
  assert.deepEqual(releaseQuietMask(from,target,out,1),target);
});

test('treemap uses valid, disjoint rectangles and preserves area', () => {
  const items=[13,8,5,3,2,1].map((value,i)=>({id:i,value}));
  const boxes=squarify(items,900,500);
  assert.equal(boxes.length,items.length);
  let area=0;
  boxes.forEach((box,i)=>{
    assert(box.x>=0&&box.y>=0&&box.w>0&&box.h>0);
    assert(box.x+box.w<=900.001&&box.y+box.h<=500.001);
    area+=box.w*box.h;
    for (const b of boxes.slice(i+1)) {
      const horizontal=Math.min(box.x+box.w,b.x+b.w)-Math.max(box.x,b.x);
      const vertical=Math.min(box.y+box.h,b.y+b.h)-Math.max(box.y,b.y);
      assert(horizontal<1e-7||vertical<1e-7,'treemap boxes must not overlap');
    }
  });
  assert(Math.abs(area-450_000)<1e-6);
  assert.deepEqual(squarify([],900,500),[]);
});

test('the opened wedge stays anchored first, then fans into proportional child sectors',()=>{
  const index=createIndex(orbitDemo());
  const outer=orbitLayout(index,0,'logical',5);
  const anchor=outer.sectors.find(s=>s.name==='Composites');
  assert(anchor&&anchor.depth>0);
  const children=orbitLayout(index,anchor.id,'logical',5).sectors.filter(s=>s.depth===0);
  assert(children.length>2);
  const start=orbitMorphFrame(anchor,children[0],0);
  assert(Math.abs(start.band.first-anchor.first)<1e-12);
  assert(Math.abs(start.band.last-anchor.last)<1e-12);
  assert.equal(start.band.inner,anchor.inner);
  assert.equal(start.band.outer,anchor.outer);
  assert.equal(start.children,0);
  assert.equal(start.anchor,1);
  assert.equal(start.deeper,0);
  assert.equal(start.labels,0);
  const midway=orbitMorphFrame(anchor,children[0],.50);
  const middleWidth=midway.band.last-midway.band.first;
  assert(middleWidth>anchor.last-anchor.first&&middleWidth<2*Math.PI);
  assert(midway.anchor>0&&midway.children>0&&midway.labels===0);
  const growing=children.map(s=>orbitFanSector(s,midway.band));
  assert.equal(growing[0].first,midway.band.first);
  for(const [i,sector] of growing.entries()){
    const original=children[i];
    assert(Math.abs((sector.last-sector.first)/middleWidth-(original.last-original.first)/(2*Math.PI))<1e-12);
    assert.equal(sector.fill,original.fill);
    assert(sector.inner>0&&sector.outer>sector.inner);
    if(i)assert(sector.first>=growing[i-1].last-1e-12);
  }
  const final=orbitMorphFrame(anchor,children[0],1);
  assert.equal(final.anchor,0);
  assert.equal(final.children,1);
  assert.equal(final.deeper,1);
  assert.equal(final.labels,1);
  assert.equal(final.band.inner,children[0].inner);
  assert.equal(final.band.outer,children[0].outer);
  const offset=final.band.first-ORBIT_START;
  assert(Math.abs(offset/(2*Math.PI)-Math.round(offset/(2*Math.PI)))<1e-12);
  const originalMid=(anchor.first+anchor.last)/2, settledMid=(final.band.first+final.band.last)/2;
  assert(Math.abs(originalMid-settledMid)<=Math.PI,'use the closest seam, not a full turn');
});
