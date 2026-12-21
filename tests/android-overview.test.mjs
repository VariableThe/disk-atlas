import assert from 'node:assert/strict';
import test from 'node:test';
import {attachAndroidOverview,formatOverviewBytes,readAndroidOverview} from '../frontend/android-overview.mjs';

const noMap={scope:'none',logical_bytes:null,files:0,folders:0,completion:'not_mapped',limited:false};
const folderMap={scope:'selected_folder',logical_bytes:'1500',files:1,folders:2,completion:'partial',limited:false};
const reported=(overrides={})=>({scope:'primary_internal',availability:'available',
  total_bytes:'137438953472',free_bytes:'68719476736',used_bytes:'68719476736',
  free_includes_reclaimable_cache:true,coverage:noMap,...overrides});

test('primary internal total remains independent of the selected folder, even with larger logical sizes',()=>{
  const input=reported({total_bytes:'9007199254740993',used_bytes:'9007199254740993',free_bytes:'0',
    whole_device_mapped:true,unscanned_bytes:'17',shared_access:'ready',
    coverage:{...folderMap,logical_bytes:'9223372036854775807'}});
  assert.deepEqual(readAndroidOverview(input),{
    capacity:{total:9007199254740993n,free:0n,used:9007199254740993n,cacheIncluded:true},
    coverage:{scope:'selected_folder',logical:9223372036854775807n,files:1,folders:2,limited:true},
  });
  assert.equal(formatOverviewBytes(0n),'0 B');
  assert.equal(formatOverviewBytes(1500n),'1.5 KiB');
  assert.equal(formatOverviewBytes(137438953472n),'128 GiB');
  assert.match(formatOverviewBytes(9223372036854775807n),/^8 EiB$/);
});

test('unknown, out-of-range and inconsistent capacity cannot become zero or corrupt valid scoped coverage',()=>{
  for(const override of [
    {availability:'unavailable',total_bytes:null}, {availability:'unsupported'}, {availability:'unknown'},
    {total_bytes:'0',free_bytes:'0',used_bytes:'0'}, {free_bytes:0}, {free_bytes:'00'}, {free_bytes:' 0'},
    {free_bytes:'-1'}, {free_bytes:'0\n'}, {free_bytes:'1.0'}, {total_bytes:'9223372036854775808'}, {free_bytes:'8'},
  ]) {
    const {capacity,coverage}=readAndroidOverview(reported({...override,coverage:folderMap}));
    assert.equal(capacity,null,JSON.stringify(override));
    assert.deepEqual(coverage,{scope:'selected_folder',logical:1500n,files:1,folders:2,limited:true});
  }
  assert.deepEqual(readAndroidOverview(reported({scope:'removable'})),{capacity:null,coverage:null});
  assert.deepEqual(readAndroidOverview(null),{capacity:null,coverage:null});
});

test('malformed, missing or broader coverage never changes the internal totals or the known no-map state',()=>{
  const {capacity}=readAndroidOverview(reported());
  assert.deepEqual(readAndroidOverview(reported()).coverage,{scope:'none'});
  for(const coverage of [undefined,null,{...noMap,logical_bytes:'0'},{...folderMap,scope:'shared_storage'},
    {...folderMap,files:-1},{...folderMap,folders:1.5},{...folderMap,logical_bytes:'unknown'},
    {...folderMap,completion:'not_mapped'},{...folderMap,limited:null}]) {
    assert.deepEqual(readAndroidOverview(reported({coverage})),{capacity,coverage:null});
  }
  assert.deepEqual(readAndroidOverview(reported({coverage:{...folderMap,logical_bytes:'0',
    files:0,completion:'complete'}})).coverage,
    {scope:'selected_folder',logical:0n,files:0,folders:2,limited:false});
});

function syntheticPanel(){
  const attrs=new Map();
  const nodes=new Map(['status','capacity','cache','coverage','usage','total','used','free']
    .map(name=>[name,{hidden:true,textContent:'',style:{}}]));
  const panel={hidden:true,setAttribute:(key,value)=>attrs.set(key,value),
    querySelector:selector=>nodes.get(selector.replace('#overview-',''))};
  return {panel,nodes,attrs};
}

test('explicit overview refreshes queue; a stale map cannot reappear between scans',async()=>{
  const {panel,nodes,attrs}=syntheticPanel();
  const requests=[];
  let layouts=0;
  const overview=attachAndroidOverview(panel,command=>new Promise(resolve=>requests.push({command,resolve})),()=>layouts++);
  overview.show(true);
  assert.equal(panel.hidden,false);
  assert.equal(requests.length,0);
  const old=overview.refresh();
  await Promise.resolve();
  assert.equal(attrs.get('aria-busy'),'true');
  assert.deepEqual(requests.map(call=>call.command),['storage_overview']);
  overview.invalidateCoverage();
  const next=overview.refresh();
  assert.equal(requests.length,1,'do not request while the previous capacity read is in flight');
  requests[0].resolve(reported({coverage:{...folderMap,logical_bytes:'1048576'}}));
  await old;
  assert.match(nodes.get('coverage').textContent,/not been confirmed/);
  assert.equal(nodes.get('usage').style.inlineSize,'50%');
  await Promise.resolve();
  assert.deepEqual(requests.map(call=>call.command),['storage_overview','storage_overview']);
  requests[1].resolve(reported({coverage:folderMap}));
  await next;
  assert.equal(nodes.get('free').textContent,'64 GiB');
  assert.equal(nodes.get('cache').hidden,false);
  assert.match(nodes.get('coverage').textContent,/Partial folder map · 1.5 KiB in reported file sizes · 1 file · 2 folders/);
  assert.equal(attrs.get('aria-busy'),'false');
  assert.equal(layouts,2);
});

test('a report error hides totals, and an unavailable read still shows native-confirmed selected folder coverage',async()=>{
  const {panel,nodes}=syntheticPanel();
  const values=[reported(),new Error('no local result'),reported({availability:'unsupported',coverage:folderMap})];
  const overview=attachAndroidOverview(panel,async()=>{
    const snapshot=values.shift();
    if(snapshot instanceof Error)throw snapshot;
    return snapshot;
  });
  const capacity=nodes.get('capacity'), status=nodes.get('status'), map=nodes.get('coverage');
  await overview.refresh();
  assert.equal(capacity.hidden,false);
  assert.equal(status.textContent,'');
  assert.match(map.textContent,/No folder mapped/);
  await overview.refresh();
  assert.equal(capacity.hidden,true);
  assert.equal(nodes.get('cache').hidden,true);
  assert.match(status.textContent,/did not report/);
  assert.doesNotMatch(status.textContent,/no local result/);
  await overview.refresh();
  assert.equal(capacity.hidden,true);
  assert.match(status.textContent,/Folder scans still work/);
  assert.match(map.textContent,/Partial folder map/);
});
