export const KiB = 1024;
export const MiB = KiB ** 2;
export const GiB = KiB ** 3;
export const day = 86_400;

export function bytes(value, places = 1) {
  const n = Math.max(0, Number(value) || 0);
  if (n < KiB) return n.toLocaleString('en') + ' B';
  const step = Math.min(4, Math.floor(Math.log(n) / Math.log(KiB)));
  const label = ['B', 'KiB', 'MiB', 'GiB', 'TiB'][step];
  return (n / KiB ** step).toFixed(places).replace(/\.0$/, '') + ' ' + label;
}

export const ageBands = Object.freeze([
  ['recent', 'Under 30 days'],
  ['middle', '30–364 days'],
  ['old', '1 year or more'],
  ['unknown', 'Unknown date'],
]);

export function ageBand(node, stamp) {
  if (!Number.isFinite(node.modified)) return 'unknown';
  const elapsed = Math.max(0, stamp - node.modified);
  return elapsed < 30 * day ? 'recent' : elapsed < 365 * day ? 'middle' : 'old';
}

export function createIndex(snapshot) {
  const children = snapshot.nodes.map(() => []);
  const files = [];
  const paths = new Map([[0, snapshot.root]]);
  for (let id = 1; id < snapshot.nodes.length; id++) {
    const n = snapshot.nodes[id];
    children[n.parent].push(id);
    if (n.anchor) paths.set(id, n.anchor);
    if (n.kind === 'file') files.push(id);
  }
  return { snapshot, nodes: snapshot.nodes, children, files, paths, rankings: new Map() };
}

export function filePath(index, id) {
  if (index.paths.has(id)) return index.paths.get(id);
  const missing = [];
  let next = id;
  while (!index.paths.has(next)) { missing.push(next); next = index.nodes[next].parent; }
  let path = index.paths.get(next);
  while (missing.length) {
    const child = missing.pop();
    path = path.replace(/\/$/, '') + '/' + index.nodes[child].name;
    index.paths.set(child, path);
  }
  return path;
}

export function branch(index, id) {
  const ids = [];
  for (let next = id; next != null; next = index.nodes[next].parent) ids.push(next);
  return ids.reverse();
}

export function ancestorsInclude(index, id, ancestor) {
  for (let next = id; next != null; next = index.nodes[next].parent) if (next === ancestor) return true;
  return false;
}

export function stageReview(index, staged, id) {
  if (index.nodes[id]?.kind === 'skipped' || id === 0) return staged;
  if (staged.some(existing => ancestorsInclude(index, id, existing))) return staged;
  return [...staged.filter(existing => !ancestorsInclude(index, existing, id)), id];
}

export function summaryOf(index, ids) {
  return ids.reduce((a, id) => ({
    logical: a.logical + index.nodes[id].logical,
    allocated: a.allocated + index.nodes[id].allocated,
  }), { logical: 0, allocated: 0 });
}

export function largest(index, metric) {
  if (!index.rankings.has(metric)) {
    index.rankings.set(metric, [...index.files].sort((a,b) =>
      index.nodes[b][metric] - index.nodes[a][metric] || a - b));
  }
  return index.rankings.get(metric);
}

export function searchFiles(index, query, metric, min = 0) {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return largest(index, metric).filter(id => {
    const n = index.nodes[id];
    if (n[metric] < min) return false;
    return !tokens.length || tokens.every(word => filePath(index, id).toLowerCase().includes(word));
  });
}

export function searchEntries(index, query, metric, min = 0) {
  const tokens=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if(!tokens.length)return searchFiles(index,'',metric,min);
  return index.nodes.map((_,id)=>id).filter(id=>{
    const node=index.nodes[id];
    if(id===0||node.kind==='skipped'||node[metric]<min)return false;
    return tokens.every(word=>filePath(index,id).toLowerCase().includes(word));
  }).sort((a,b)=>index.nodes[b][metric]-index.nodes[a][metric]||a-b);
}

export function possibleCopies(index) {
  const bySize = new Map();
  for (const id of index.files) {
    const n = index.nodes[id];
    if (n.logical <= 0 || n.hard_link_alias) continue;
    if (!bySize.has(n.logical)) bySize.set(n.logical, []);
    bySize.get(n.logical).push(id);
  }
  return [...bySize].filter(([, ids]) => ids.length > 1).map(([size, ids]) => ({ size, ids }))
    .sort((a,b) => (b.size * (b.ids.length - 1)) - (a.size * (a.ids.length - 1)));
}

export function ageGroups(index, metric) {
  const ordered = ageBands.map(([id, label]) => ({ id, label, count: 0, value: 0 }));
  const byBand = new Map(ordered.map(group => [group.id, group]));
  for (const id of index.files) {
    const n = index.nodes[id];
    const group = byBand.get(ageBand(n, index.snapshot.generated));
    group.count++;
    group.value += n[metric];
  }
  return ordered;
}

export function chartItems(index, parent, metric, cap = 28) {
  const result = index.children[parent].map(id => ({
    id, value: index.nodes[id][metric], name: index.nodes[id].name,
  })).filter(item => item.value > 0);
  const overflow = index.nodes[parent].rollup;
  const value = overflow?.[metric] ?? 0;
  if (value > 0) result.push({ id: null, value, name: 'Unindexed entries' });
  result.sort((a,b) => b.value - a.value || (a.id ?? -1) - (b.id ?? -1));
  if (result.length <= cap) return result;
  const remainder = result.slice(cap - 1);
  return [...result.slice(0, cap - 1), {
    id: null, value: remainder.reduce((sum, item) => sum + item.value, 0),
    name: '+' + remainder.length + ' smaller items',
  }];
}

/** Squarified treemap. Coordinates are in a fixed CSS-independent viewport. */
export function squarify(items, width = 1000, height = 515) {
  const total = items.reduce((sum, item) => sum + item.value, 0);
  if (!(total > 0 && width > 0 && height > 0)) return [];
  const scaled = items.filter(item => item.value > 0).map(item => ({
    ...item, area: (item.value / total) * width * height,
  })).sort((a,b) => b.area - a.area);
  const out = [];
  let x = 0, y = 0, w = width, h = height, row = [];
  const area = list => list.reduce((sum, item) => sum + item.area, 0);
  function worst(list, side) {
    if (!list.length || side <= 0) return Infinity;
    const sum = area(list);
    return Math.max(side ** 2 * list[0].area / sum ** 2, sum ** 2 / (side ** 2 * list.at(-1).area));
  }
  function putRow() {
    if (w <= 0 || h <= 0 || !row.length) return;
    const horizontal = w < h;
    const len = horizontal ? w : h;
    const step = Math.min(horizontal ? h : w, area(row) / len);
    let offset = 0;
    for (const item of row) {
      const cross = Math.min(len - offset, item.area / step);
      out.push(horizontal ? { ...item, x:x+offset,y,w:cross,h:step } : { ...item,x,y:y+offset,w:step,h:cross });
      offset += cross;
    }
    if (horizontal) { y += step; h -= step; } else { x += step; w -= step; }
    row = [];
  }
  for (const item of scaled) {
    const side = Math.min(w, h);
    if (row.length && worst([...row, item], side) > worst(row, side)) putRow();
    row.push(item);
  }
  putRow();
  return out;
}

export function sampleSnapshot(now = Math.floor(Date.now() / 1000)) {
  const nodes = [];
  const add = (parent, name, kind, size, age) => {
    const id = nodes.length;
    const logical = kind === 'file' ? Math.round(size) : 0;
    const allocated = kind === 'file' ? Math.ceil(size / 4096) * 4096 : 4096;
    nodes.push({parent,name,kind,logical,allocated,modified:now-day*age,hard_link_alias:false,incomplete:false});
    return id;
  };
  const folder = (parent,name) => add(parent,name,'folder',0,7);
  const file = (parent,name,size,age) => add(parent,name,'file',size,age);
  folder(null,'Demo disk');
  const projects = folder(0,'Projects'), media = folder(0,'Media'), archive = folder(0,'Archive');
  const downloads = folder(0,'Downloads'), packages = folder(0,'Packages'), documents = folder(0,'Documents');
  const renders = folder(projects,'Renders');
  file(renders,'studio-sequence.mov',15.7*GiB,13);
  file(renders,'preview-sequence.mov',2.6*GiB,13);
  file(projects,'fixture-library.bin',9.4*GiB,62);
  file(projects,'scenes.zip',2.9*GiB,33);
  file(projects,'notes.md',11*KiB,8);
  const raw = folder(media,'Raw footage');
  file(raw,'day-01-rushes.mov',12*GiB,33);
  file(raw,'day-02-rushes.mov',7.2*GiB,32);
  file(media,'music-library.flac',2.1*GiB,97);
  file(media,'track-demo.wav',407*MiB,15);
  file(archive,'client-backup.tar',8.5*GiB,443);
  file(archive,'site-backup.tar',5.2*GiB,490);
  file(archive,'raw-2024.zip',2.4*GiB,843);
  file(downloads,'linux-disk-image.iso',4.1*GiB,11);
  file(downloads,'linux-disk-image (copy).iso',4.1*GiB,3);
  file(downloads,'textures.zip',408*MiB,31);
  file(downloads,'empty.txt',0,3);
  file(packages,'dependency-cache.bin',4.5*GiB,92);
  file(packages,'old-runtime.tar',3.8*GiB,397);
  file(documents,'references.pdf',1.2*GiB,23);
  file(documents,'project-memo.pdf',6*MiB,22);
  for (let i=nodes.length-1;i>0;i--) {
    const node=nodes[i], parent=nodes[node.parent];
    parent.allocated += node.allocated;
    parent.logical += node.logical;
  }
  return { root:'/Demo disk', generated:now, nodes, completion:'complete',
    files:nodes.filter(n=>n.kind==='file').length, folders:nodes.filter(n=>n.kind==='folder').length, skipped:0, errors:0, warnings:[] };
}
