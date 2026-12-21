// Keep the original buttons, labels and event handlers. This rearranges only the
// packaged Android surface, including its safe, bridge-free demo fallback.
export function arrangeAndroidShell(document, androidBridge, location) {
  const packagedAndroid = location.origin === 'https://appassets.androidplatform.net' &&
    location.pathname === '/assets/index.html';
  if (!androidBridge && !packagedAndroid) return false;

  const byId = id => document.getElementById(id);
  document.body.classList.add('android-layout');
  byId('titlebar-brand').append(byId('mode'));
  // Match the physical and keyboard reading order: status, settings, search.
  byId('titlebar-controls').after(byId('global-find'));
  byId('choose').after(byId('rescan'));
  return true;
}
