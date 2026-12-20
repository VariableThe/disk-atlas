import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orbitDemo, orbitLayout, orbitScene, sectorPath, PLATE } from '../frontend/orbit.mjs';
import { platePixels } from '../frontend/plate-wave.mjs';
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

test('orbital plate wave paints crisp cobalt cells without obscuring the center', () => {
  const w=136,h=115,rgba=platePixels(w,h);
  assert.equal(rgba.length,w*h*4);
  assert.equal(rgba[((Math.floor(h/2)*w+Math.floor(w/2))*4)+3],0);
  let cobalt=0;
  for(let i=0;i<rgba.length;i+=4)if(rgba[i+2]===251&&rgba[i+3]>90)cobalt++;
  assert(cobalt>w*h*.09);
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
