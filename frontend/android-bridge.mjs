import { allowSharedAction, readSharedAccess } from './android-shared-access.mjs';

// The Android WebView supplies this object for the packaged atlas origin only.
const METHODS = Object.freeze({
  choose_scan_root: 'choose_folder',
  rescan_root: 'rescan',
  scan_status: 'scan_status',
  cancel_scan: 'cancel',
  storage_overview: 'storage_overview',
});
const SHARED_METHODS = Object.freeze({
  request_shared_storage_access:'request_shared_storage_access',
  scan_shared_storage:'scan_shared_storage',
});
const PAGE = 192;
const MAX_ROWS = 24_000;

export function connectAndroidBridge(channel) {
  if (typeof channel?.postMessage !== 'function') return null;
  let nextId = 0, sharedAccess = null, capabilityEpoch = 0, capabilityPending = false, sharedEpoch = 0;
  const pending = new Map();
  channel.onmessage = ({data}) => {
    let response;
    try { response = JSON.parse(data); }
    catch { return; }
    const request = pending.get(response?.id);
    if (!request) return;
    pending.delete(response.id);
    clearTimeout(request.timeout);
    if (typeof response.error === 'string') request.reject(new Error(response.error));
    else request.resolve(response.result);
  };
  function request(method, extras = {}) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error('The Android scan did not respond.'));
      }, 8000);
      pending.set(id, {resolve, reject, timeout});
      try { channel.postMessage(JSON.stringify({id, method, ...extras})); }
      catch(error) {
        pending.delete(id);
        clearTimeout(timeout);
        reject(error);
      }
    });
  }
  function setSharedAccess(access) {
    if (sharedAccess?.state === 'ready' && access?.state !== 'ready') sharedEpoch++;
    sharedAccess = access;
  }
  const invoke = async (command) => {
    if (Object.hasOwn(SHARED_METHODS,command)) {
      if (capabilityPending || !allowSharedAction(command,sharedAccess)) throw new Error('Not available in the Android preview.');
      return request(SHARED_METHODS[command]);
    }
    if (!Object.hasOwn(METHODS, command)) throw new Error('Not available in the Android preview.');
    if (command === 'storage_overview') {
      const epoch = ++capabilityEpoch;
      capabilityPending = true;
      try {
        const overview = await request(METHODS[command]);
        if (epoch === capabilityEpoch) setSharedAccess(readSharedAccess(overview));
        return overview;
      } catch (error) {
        if (epoch === capabilityEpoch) setSharedAccess(null);
        throw error;
      } finally {
        if (epoch === capabilityEpoch) capabilityPending = false;
      }
    }
    const epoch = sharedEpoch;
    const value = await request(METHODS[command]);
    if (command !== 'scan_status' || value?.phase !== 'ready') return value;
    const {count, revision, snapshot} = value;
    const checkScope = () => {
      if (snapshot?.scope === 'shared_storage' && (epoch !== sharedEpoch || sharedAccess?.state !== 'ready')) {
        throw new Error('Shared storage access has not been confirmed.');
      }
    };
    checkScope();
    if (!Number.isInteger(count) || count < 1 || count > MAX_ROWS ||
        !Number.isInteger(revision) || !snapshot?.logical_only) {
      throw new Error('The Android folder index could not be read.');
    }
    const nodes = [];
    for (let offset = 0; offset < count; offset += PAGE) {
      const page = await request('scan_page', {revision, offset});
      checkScope();
      if (!Array.isArray(page?.nodes) || page.nodes.length !== Math.min(PAGE, count - offset)) {
        throw new Error('The Android folder index was incomplete.');
      }
      nodes.push(...page.nodes);
    }
    return {phase:'ready', snapshot:{...snapshot, nodes}};
  };
  invoke.invalidateSharedAccess = () => {
    capabilityEpoch++;
    sharedEpoch++;
    capabilityPending = false;
    sharedAccess = null;
  };
  return invoke;
}
