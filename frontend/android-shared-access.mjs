const STATES = new Set(['needs_permission','ready','unsupported']);

// A declaration from the packaged native bridge, not user-agent detection.
export function readSharedAccess(value) {
  if (value?.scope !== 'primary_internal' || value.shared_capability !== true ||
      value.whole_device_mapped !== false || value.unscanned_bytes !== null ||
      !STATES.has(value.shared_access) || typeof value.shared_granted !== 'boolean') return null;
  if ((value.shared_access === 'ready' && !value.shared_granted) ||
      (value.shared_access === 'needs_permission' && value.shared_granted)) return null;
  return {state:value.shared_access,granted:value.shared_granted};
}

export function allowSharedAction(action, access) {
  if (action === 'scan_shared_storage') return access?.state === 'ready' && access.granted === true;
  if (action === 'request_shared_storage_access') {
    return access?.state === 'needs_permission' || access?.granted === true;
  }
  return false;
}

// Keep "Rescan shared storage" on the same explicit consent path as the first scan.
export function androidRescanCommand(scope, pickAgain = false) {
  if (scope === 'shared_storage') return 'scan_shared_storage';
  return pickAgain ? 'choose_scan_root' : 'rescan_root';
}

// A native result may arrive after the app stops, permission is revoked, or the view is
// awaiting its next paint. Only shared presentation is invalidated; SAF picker results still land.
export function createAndroidScanAttempts() {
  let epoch = 0;
  return {
    retireShared() { epoch++; },
    begin(command, retireMap = () => false) {
      const shared = command === 'scan_shared_storage', generation = ++epoch;
      const scope = shared ? 'shared_storage' : 'folder';
      return {
        shared, retiredShared:retireMap(),
        current:() => !shared || generation === epoch,
        read(message) {
          const phase = message?.phase;
          if (!shared && (phase === 'shared_confirmation' || phase === 'shared_closed')) {
            throw new Error('The scanner returned an unexpected status.');
          }
          if (phase === 'ready' && message.snapshot?.scope !== scope) {
            throw new Error('The Android scanner returned a different scope.');
          }
          return phase;
        },
      };
    },
  };
}

export function attachAndroidSharedAccess(panel, {blocked,openSettings,scan}) {
  if (!panel) return null;
  const settings = panel.querySelector('#overview-shared-permission');
  const start = panel.querySelector('#overview-shared-scan');
  const state = panel.querySelector('#overview-shared-state');
  let current = null, pending = false;
  function update() {
    panel.hidden = !current;
    settings.hidden = !allowSharedAction('request_shared_storage_access',current);
    start.hidden = !allowSharedAction('scan_shared_storage',current);
    settings.disabled = start.disabled = pending || blocked();
    settings.textContent = current?.granted ? 'Manage access' : 'Open Android settings';
    state.textContent = current?.state === 'ready'
      ? 'Access is on. Scan when you’re ready.'
      : current?.state === 'unsupported'
        ? 'Android can’t list shared storage safely here. Device totals and selected folders still work.'
        : current?.state === 'needs_permission'
          ? 'Access is off. You can keep using device totals and selected folders.'
          : '';
  }
  async function perform(action,run) {
    if (pending || blocked() || !allowSharedAction(action,current)) return;
    pending = true; update();
    let failed = false;
    try { await run(); }
    catch { failed = true; }
    finally {
      pending = false; update();
      if (failed && current) state.textContent = 'That action is unavailable. Device totals and selected-folder scans still work.';
    }
  }
  settings.addEventListener('click',()=>void perform('request_shared_storage_access',openSettings));
  start.addEventListener('click',()=>void perform('scan_shared_storage',scan));
  update();
  return {
    setAccess(access) { current = access; update(); },
    sync: update,
  };
}
