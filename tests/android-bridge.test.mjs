import assert from 'node:assert/strict';
import test from 'node:test';
import {connectAndroidBridge} from '../frontend/android-bridge.mjs';

function fixture(reply) {
  const calls = [];
  const channel = {
    postMessage(raw) {
      const message = JSON.parse(raw);
      calls.push(message);
      queueMicrotask(() => this.onmessage({data: JSON.stringify({id: message.id, ...reply(message)})}));
    },
  };
  return {calls, invoke:connectAndroidBridge(channel)};
}

test('Android bridge can neither request a path nor route desktop-only commands', async () => {
  const {calls, invoke} = fixture(() => ({result:null}));
  assert.equal(connectAndroidBridge(null), null);
  for (const unsupported of ['scan_this_device','scan_home','scan_mount','restore_last_scan','list_mounts','scan_shared_storage','request_shared_storage_access','constructor']) {
    await assert.rejects(invoke(unsupported), /Not available/);
  }
  await invoke('choose_scan_root',{path:'/fake',uri:'content://fake'});
  assert.deepEqual(calls,[{id:1,method:'choose_folder'}]);
});

test('Android capacity read sends only its two permitted fields and preserves decimal bytes', async () => {
  const result = {scope:'primary_internal',total_bytes:'9223372036854775807',
    free_bytes:'0',used_bytes:'9223372036854775807'};
  const {calls,invoke} = fixture(() => ({result}));
  assert.deepEqual(await invoke('storage_overview',{path:'/fake',example:true}), result);
  assert.deepEqual(calls,[{id:1,method:'storage_overview'}]);
});

test('Android bridge assembles bounded pages of logical-only provider results', async () => {
  const rows = Array.from({length:193}, (_,i) => ({name:'file '+i,allocated:null,logical:i}));
  const {calls, invoke} = fixture(({method, offset}) => method==='scan_status'
    ? {result:{phase:'ready', count:rows.length,revision:8,snapshot:{root:'Selected folder',logical_only:true}}}
    : {result:{nodes:rows.slice(offset,offset+192)}});
  const result = await invoke('scan_status');
  assert.equal(result.snapshot.logical_only,true);
  assert.deepEqual(result.snapshot.nodes,rows);
  assert.deepEqual(calls.slice(1).map(({method,revision,offset})=>[method,revision,offset]),
    [['scan_page',8,0],['scan_page',8,192]]);
});

test('invalid count, incomplete pages, and explicit errors do not become scan results', async () => {
  for (const count of [0,24_001,1]) {
    const {invoke} = fixture(({method}) => method==='scan_status'
      ? {result:{phase:'ready', count, revision:1,snapshot:{logical_only:true}}}
      : {result:{nodes:[]}});
    await assert.rejects(invoke('scan_status'), /index/);
  }
  const {invoke} = fixture(() => ({error:'Folder selection is unavailable.'}));
  await assert.rejects(invoke('rescan_root'), /Folder selection is unavailable/);
});
