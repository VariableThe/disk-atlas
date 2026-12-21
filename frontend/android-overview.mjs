import { readSharedAccess } from './android-shared-access.mjs';

const units = ['B','KiB','MiB','GiB','TiB','PiB','EiB'];
const maxLong = (1n << 63n) - 1n;

function decimal(value) {
  if (typeof value !== 'string' || !value.length || value.length > 19 || /\D/.test(value) ||
      (value.length > 1 && value[0] === '0')) return null;
  const bytes = BigInt(value);
  return bytes <= maxLong ? bytes : null;
}
function count(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function formatOverviewBytes(bytes) {
  let unit = 0, scale = 1n;
  while (unit < units.length - 1 && bytes >= scale * 1024n) { scale *= 1024n; unit++; }
  if (!unit) return bytes.toLocaleString('en') + ' B';
  const tenths = (bytes * 10n + scale / 2n) / scale;
  const fraction = tenths % 10n;
  return (tenths / 10n).toString() + (fraction ? '.' + fraction.toString() : '') + ' ' + units[unit];
}

/** Primary-volume estimates never imply a complete file map. */
export function readAndroidOverview(value) {
  if (value?.scope !== 'primary_internal') return {capacity:null,coverage:null};
  const total = decimal(value.total_bytes), free = decimal(value.free_bytes), used = decimal(value.used_bytes);
  const capacity = value.availability === 'available' && total !== null && total > 0n &&
      free !== null && used !== null && used + free === total
    ? {total,free,used,cacheIncluded:value.free_includes_reclaimable_cache === true}
    : null;

  const map = value.coverage;
  let coverage = null;
  if (map?.scope === 'none' && map.logical_bytes === null &&
      map.files === 0 && map.folders === 0 && map.completion === 'not_mapped' && map.limited === false) {
    coverage = {scope:'none'};
  } else if ((map?.scope === 'selected_folder' ||
      (map?.scope === 'shared_storage' && readSharedAccess(value)?.state === 'ready')) &&
      count(map.files) && count(map.folders) &&
      ['partial','complete'].includes(map.completion) && typeof map.limited === 'boolean') {
    const logical = decimal(map.logical_bytes);
    if (logical !== null) {
      coverage = {scope:map.scope,logical,files:map.files,folders:map.folders,
        limited:map.limited || map.completion === 'partial'};
    }
  }
  return {capacity,coverage};
}

export function attachAndroidOverview(panel, invoke, layout = () => {}, onSharedAccess = () => {}, hasSharedMap = () => false) {
  const get = id => panel.querySelector('#' + id);
  const loading = get('overview-status'), totals = get('overview-capacity');
  const cache = get('overview-cache'), coverageText = get('overview-coverage');
  const usage = get('overview-usage');
  let waiting = Promise.resolve(), coverageGeneration = 0;

  const countCopy = (value, word) => value.toLocaleString('en') + ' ' + word + (value === 1 ? '' : 's');
  const coverageCopy = map => {
    if (!map) return 'Folder coverage has not been confirmed.';
    if (map.scope === 'none') return 'No folder mapped. Choose a folder to map it.';
    const heading = map.scope === 'shared_storage'
      ? (map.limited ? 'Partial shared-storage map · ' : 'Shared-storage map · ')
      : (map.limited ? 'Partial folder map · ' : 'Selected folder · ');
    return heading +
      formatOverviewBytes(map.logical) + ' in reported file sizes · ' +
      countCopy(map.files,'file') + ' · ' + countCopy(map.folders,'folder') + '.';
  };
  const showCoverage = map => {
    const label = get('overview-coverage-title');
    if (label) label.textContent = map?.scope === 'shared_storage' ? 'Shared storage map' : 'Folder map';
    coverageText.textContent = coverageCopy(map);
  };
  const showTotals = capacity => {
    totals.hidden = !capacity;
    cache.hidden = !capacity?.cacheIncluded;
    loading.textContent = capacity ? '' : 'Android did not report the device totals. Folder scans still work.';
    if (!capacity) return;
    for (const name of ['total','used','free']) get('overview-' + name).textContent = formatOverviewBytes(capacity[name]);
    // This ratio is derived only from Android's device totals, never from a folder map.
    usage.style.inlineSize = (Number(capacity.used * 10_000n / capacity.total) / 100) + '%';
  };

  return {
    show(visible) { panel.hidden = !visible; },
    invalidateCoverage() {
      coverageGeneration++;
      showCoverage(null);
    },
    refresh() {
      const generation = coverageGeneration;
      // The native command allows one request at a time. Queue explicit refreshes;
      // nothing in the panel starts a scan, requests access, or polls.
      waiting = waiting.then(async () => {
        panel.setAttribute('aria-busy','true');
        try {
          const result = await invoke('storage_overview');
          const {capacity,coverage} = readAndroidOverview(result);
          showTotals(capacity);
          if (generation === coverageGeneration) {
            const rendered = coverage?.scope === 'shared_storage' && !hasSharedMap() ? null : coverage;
            showCoverage(rendered);
            onSharedAccess(readSharedAccess(result),rendered);
          }
        } catch {
          showTotals(null);
          if (generation === coverageGeneration) {
            showCoverage(null);
            onSharedAccess(null,null);
          }
        } finally {
          panel.setAttribute('aria-busy','false');
          layout();
        }
      });
      return waiting;
    },
  };
}
