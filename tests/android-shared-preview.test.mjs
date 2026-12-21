import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { preview } from '../scripts/preview.mjs';
import { androidRescanCommand, attachAndroidSharedAccess, createAndroidScanAttempts, readSharedAccess } from '../frontend/android-shared-access.mjs';
import { connectAndroidBridge } from '../frontend/android-bridge.mjs';
import { attachAndroidOverview, readAndroidOverview } from '../frontend/android-overview.mjs';

const report = (access,granted,extra={})=>({
  scope:'primary_internal',availability:'available',total_bytes:'4096',free_bytes:'3072',used_bytes:'1024',
  free_includes_reclaimable_cache:true,shared_capability:true,shared_access:access,shared_granted:granted,
  whole_device_mapped:false,unscanned_bytes:null,...extra,
});

test('only an explicit native declaration permits optional storage commands',async()=>{
  let reply=report('ready',true,{shared_capability:false});
  const calls=[];
  const bridge={
    postMessage(raw){
      const req=JSON.parse(raw); calls.push(req);
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({id:req.id,result:req.method==='storage_overview'?reply:null})}));
    },
  };
  const invoke=connectAndroidBridge(bridge);
  await assert.rejects(invoke('scan_shared_storage'),/Not available/);
  await invoke('storage_overview');
  await assert.rejects(invoke('request_shared_storage_access'),/Not available/);
  reply=report('needs_permission',false);
  await invoke('storage_overview');
  await assert.rejects(invoke('scan_shared_storage'),/Not available/);
  await invoke('request_shared_storage_access',{path:'/not-accepted'});
  assert.deepEqual(calls.at(-1),{id:3,method:'request_shared_storage_access'});
  reply=report('ready',true);
  await invoke('storage_overview');
  assert.equal(calls.filter(x=>x.method==='scan_shared_storage').length,0,'grant never triggers a scan');
  await invoke('scan_shared_storage',{path:'/not-accepted'});
  assert.deepEqual(calls.at(-1),{id:5,method:'scan_shared_storage'});
  reply=report('needs_permission',false);
  await invoke('storage_overview');
  await assert.rejects(invoke('scan_shared_storage'),/Not available/);
  reply=report('unsupported',true);
  await invoke('storage_overview');
  await assert.rejects(invoke('scan_shared_storage'),/Not available/);
  await invoke('request_shared_storage_access');
});

test('ordinary, malformed or revoked reports never present old shared coverage',()=>{
  const coverage={scope:'shared_storage',logical_bytes:'5000',files:4,folders:2,completion:'partial',limited:true};
  const ready=report('ready',true,{coverage});
  assert.equal(readAndroidOverview(ready).coverage.scope,'shared_storage');
  assert.equal(readAndroidOverview(ready).capacity.used,1024n,'do not subtract logical sizes from used');
  for(const value of [
    {...ready,shared_capability:undefined}, {...ready,shared_capability:false}, {...ready,shared_granted:false},
    {...ready,shared_access:'needs_permission',shared_granted:false}, {...ready,shared_access:'unsupported'},
    {...ready,unscanned_bytes:'0'}, {...ready,whole_device_mapped:true},
  ]) {
    assert.equal(readAndroidOverview(value).coverage,null);
    assert.equal(readAndroidOverview(value).capacity.used,1024n);
  }
  assert.equal(readSharedAccess(report('needs_permission',false)).state,'needs_permission');
  assert.equal(readSharedAccess(report('unsupported',true)).state,'unsupported');
});

test('the optional panel never initiates Settings or a scan on visibility, grant, deny or revoke',async()=>{
  const els=Object.fromEntries(['permission','scan','state'].map(n=>['#overview-shared-'+n,{
    hidden:false,disabled:false,textContent:'',addEventListener(_k,fn){this.click=fn;},
  }]));
  const panel={hidden:false,querySelector:key=>els[key]};
  let settings=0, scans=0, blocked=false;
  const controller=attachAndroidSharedAccess(panel,{
    blocked:()=>blocked,openSettings:async()=>{settings++;},scan:async()=>{scans++;},
  });
  const permission=els['#overview-shared-permission'], scan=els['#overview-shared-scan'];
  assert.equal(panel.hidden,true);
  controller.setAccess({state:'needs_permission',granted:false});
  assert.equal(scan.hidden,true);
  assert.equal(permission.hidden,false);
  assert.equal(settings,0);
  scan.click();permission.click();
  await new Promise(queueMicrotask);
  assert.equal(settings,1);
  assert.equal(scans,0);
  controller.setAccess({state:'ready',granted:true});
  assert.equal(scan.hidden,false);
  assert.equal(scans,0);
  blocked=true;controller.sync();
  scan.click();
  assert.equal(scans,0);
  blocked=false;controller.sync();scan.click();
  await new Promise(queueMicrotask);
  assert.equal(scans,1);
  controller.setAccess({state:'needs_permission',granted:false});scan.click();
  assert.equal(scans,1);
  controller.setAccess({state:'unsupported',granted:true});
  assert.equal(scan.hidden,true);
  assert.equal(permission.hidden,false,'Settings remain available to revoke the OS grant');
  controller.setAccess(null);
  assert.equal(panel.hidden,true);
});


test('the normal browser preview serves the new transitive module over its real localhost route', async t => {
  const server=await preview(0);
  t.after(()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())));
  const origin='http://127.0.0.1:'+server.address().port;
  const entry=await fetch(origin+'/?demo=1');
  assert.equal(entry.status,200);
  assert.match(await entry.text(),/<script type="module" src="\.\/app\.mjs"/);
  for(const name of ['app','android-bridge','android-overview']){
    const module=await fetch(origin+'/'+name+'.mjs');
    assert.equal(module.status,200);
    assert.match(await module.text(),/from '\.\/android-shared-access\.mjs'/);
  }
  const asset=await fetch(origin+'/android-shared-access.mjs');
  assert.equal(asset.status,200);
  assert.match(asset.headers.get('content-type'),/^text\/javascript/);
  assert.equal(asset.headers.get('x-content-type-options'),'nosniff');
  assert.equal(await asset.text(),await readFile(new URL('../frontend/android-shared-access.mjs',import.meta.url),'utf8'));
});

test('starting or canceling a shared rescan retires the old map and never selects a prior SAF folder',()=>{
  const scans=createAndroidScanAttempts();
  let displayed='shared_storage';
  const retireMap=()=> {
    if(displayed!=='shared_storage')return false;
    displayed=null;
    return true;
  };
  const scope=phase=>({phase});
  const sharedResult={phase:'ready',snapshot:{scope:'shared_storage'}};
  const folderResult={phase:'ready',snapshot:{scope:'folder'}};
  const sharedRescan=androidRescanCommand(displayed);
  assert.equal(sharedRescan,'scan_shared_storage');
  const declined=scans.begin(sharedRescan,retireMap);
  assert.equal(declined.retiredShared,true);
  assert.equal(displayed,null);
  assert.equal(declined.read(scope('shared_confirmation')),'shared_confirmation');
  assert.equal(declined.read(scope('shared_closed')),'shared_closed');
  assert.equal(displayed,null);
  for(const terminal of ['stopped','error']){
    displayed='shared_storage';
    const retry=scans.begin(androidRescanCommand(displayed),retireMap);
    assert.equal(retry.read(scope(terminal)),terminal);
    assert.equal(displayed,null);
    assert.throws(()=>retry.read(folderResult),/different scope/);
  }
  const late=scans.begin('scan_shared_storage',retireMap);
  assert.equal(late.read(sharedResult),'ready');
  assert.equal(late.current(),true);
  scans.retireShared(); // Native has stopped, revoked, or retired the WebView projection.
  assert.equal(late.current(),false,'a ready response waiting for paint can no longer paint');
  assert.equal(displayed,null);

  displayed='shared_storage';
  const choose=scans.begin('choose_scan_root',retireMap);
  assert.equal(choose.retiredShared,true);
  assert.equal(choose.read(scope('choosing')),'choosing');
  scans.retireShared(); // The full-screen picker can stop the Activity behind it.
  assert.equal(choose.read(scope('picker_closed')),'picker_closed');
  assert.equal(choose.current(),true,'do not drop SAF results while hiding a previous shared map');
  assert.equal(choose.read(folderResult),'ready');
  assert.throws(()=>choose.read(sharedResult),/different scope/);
  assert.throws(()=>choose.read(scope('shared_closed')),/unexpected status/);
  displayed='folder';
  const rescanFolder=scans.begin(androidRescanCommand(displayed),retireMap);
  assert.equal(rescanFolder.retiredShared,false);
  assert.equal(displayed,'folder');
  assert.equal(androidRescanCommand(displayed),'rescan_root');
  assert.equal(androidRescanCommand(displayed,true),'choose_scan_root');
});

test('revoke forgets an older grant reply and prevents already-started shared paging even after regrant', async()=>{
  const calls=[];
  const channel={postMessage(raw){calls.push(JSON.parse(raw));}};
  const invoke=connectAndroidBridge(channel);
  const respond=(method,result)=>{
    const id=calls.findLast(call=>call.method===method).id;
    channel.onmessage({data:JSON.stringify({id,result})});
  };
  const oldGrant=invoke('storage_overview');
  invoke.invalidateSharedAccess();
  respond('storage_overview',report('ready',true));
  await oldGrant;
  await assert.rejects(invoke('scan_shared_storage'),/Not available/);
  assert.deepEqual(calls.map(call=>call.method),['storage_overview']);

  const granted=invoke('storage_overview');
  respond('storage_overview',report('ready',true));await granted;
  const shared=invoke('scan_status');
  const stopped=assert.rejects(shared,/access has not been confirmed/);
  respond('scan_status',{phase:'ready',count:193,revision:1,snapshot:{scope:'shared_storage',logical_only:true}});
  await Promise.resolve();
  assert.equal(calls.at(-1).method,'scan_page');

  invoke.invalidateSharedAccess();
  const denied=invoke('storage_overview');
  respond('storage_overview',report('needs_permission',false));await denied;
  await assert.rejects(invoke('scan_shared_storage'),/Not available/);
  const givenAgain=invoke('storage_overview');
  respond('storage_overview',report('ready',true));await givenAgain;
  respond('scan_page',{nodes:Array(192).fill({})});
  await stopped;
  assert.equal(calls.filter(call=>call.method==='scan_page').length,1,'do not request another page from the retired revision');

  const saf=invoke('scan_status');
  respond('scan_status',{phase:'ready',count:1,revision:2,snapshot:{scope:'folder',logical_only:true}});
  await Promise.resolve();
  invoke.invalidateSharedAccess();
  respond('scan_page',{nodes:[{name:'disposable SAF test folder'}]});
  assert.equal((await saf).snapshot.scope,'folder','a selected-folder page does not need shared access');
});

test('only a currently rendered shared map changes the real overview label', async()=>{
  const nodes = new Map(['status','capacity','cache','coverage','usage','total','used','free','coverage-title']
    .map(name=>[name,{hidden:true,textContent:'',style:{}}]));
  const panel={setAttribute(){},querySelector:selector=>nodes.get(selector.replace('#overview-',''))};
  const map={scope:'shared_storage',logical_bytes:'5000',files:4,folders:2,completion:'partial',limited:true};
  let shown=false, reply=report('ready',true,{coverage:map});
  const overview=attachAndroidOverview(panel,async()=>reply,()=>{},()=>{},()=>shown);
  await overview.refresh();
  assert.equal(nodes.get('coverage-title').textContent,'Folder map');
  assert.match(nodes.get('coverage').textContent,/not been confirmed/);
  assert.equal(nodes.get('used').textContent,'1 KiB');
  shown=true;
  await overview.refresh();
  assert.equal(nodes.get('coverage-title').textContent,'Shared storage map');
  assert.match(nodes.get('coverage').textContent,/Partial shared-storage map/);
  shown=false;
  overview.invalidateCoverage();
  reply=report('needs_permission',false,{coverage:map});
  await overview.refresh();
  assert.equal(nodes.get('coverage-title').textContent,'Folder map');
  assert.doesNotMatch(nodes.get('coverage').textContent,/shared-storage map/i);
  assert.equal(nodes.get('used').textContent,'1 KiB');
});
