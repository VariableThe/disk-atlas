import {
  bytes, MiB, GiB, createIndex, ageGroups, ageBand, stageReview, summaryOf,
  searchFiles, searchEntries, possibleCopies, chartItems, squarify, filePath, branch,
} from './model.mjs';
import { atlasWave } from './wave.mjs';
import { measureQuietZones } from './wave-layout.mjs';
import { orbitLayout, orbitScene, orbitDemo } from './orbit.mjs';
import { startOrbitMorph } from './orbit-morph.mjs';
import { DEFAULT_PREFS, MAP_VIEWS, PALETTES, TEXTURES, paletteFor, readPreferences, savePreferences, validatePreferences } from './preferences.mjs';
import { contrastInk, hexToRgb } from './color.mjs';
import { bindAccentPicker } from './accent-picker.mjs';
import { connectAndroidBridge } from './android-bridge.mjs';
import { arrangeAndroidShell } from './android-shell.mjs';
import { attachAndroidOverview } from './android-overview.mjs';
import { androidRescanCommand, attachAndroidSharedAccess, createAndroidScanAttempts } from './android-shared-access.mjs';

const $ = id => document.getElementById(id);
const androidInvoke = connectAndroidBridge(window.diskAtlasAndroid);
const isAndroid = androidInvoke !== null;
const invoke = androidInvoke ?? window.__TAURI__?.core?.invoke;
const native = typeof invoke === 'function';
const isMac = !isAndroid && /Mac/.test(navigator.platform || navigator.userAgent);
arrangeAndroidShell(document, isAndroid, window.location);
if(native&&isMac){
  document.body.classList.add('mac-overlay');
  for(const id of ['titlebar-brand','titlebar-drag'])$(id).setAttribute('data-tauri-drag-region','');
}
$('device-label').textContent = isMac ? 'Scan this Mac' : 'Scan this device';
if(isAndroid){
  $('device').hidden=true;
  $('choose').classList.remove('quiet');
  $('choose').classList.add('primary');
  $('hero-copy').textContent='Choose an on-device folder to map its reported file sizes. Nothing is uploaded or deleted.';
  document.querySelector('#nav [data-view="mounts"]').hidden=true;
  $('setting-metric').closest('label').hidden=true;
}
const svgNS = 'http://www.w3.org/2000/svg';
const views = {
  atlas: ['Disk map', ''],
  largest: ['Largest files', 'See the biggest space users first.'],
  copies: ['Possible copies', 'Files with the same logical size, grouped for your review.'],
  age: ['File age', 'Group files by when they were last modified.'],
  search: ['Search', 'Find files and folders by path in the current scan.'],
  review: ['Review list', 'Keep track of files and folders to inspect. Nothing is deleted.'],
  mounts: ['Tailscale mounts', 'Scan a remote share that your computer has already mounted.'],
};
const paletteFill=['#45536D','#33415B','#53637A','#374357','#55637F','#2E3C55','#465878'];
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let defaults=readPreferences();
let currentPalette=paletteFor(defaults);
const palette=()=>currentPalette;
let pendingCustomHex=null,customTimer=0,accentPicker=null;
function chartColor(index){
  const slot=index%(paletteFill.length+1);
  return slot===0?palette().accent:paletteFill[slot-1];
}
let index = null, demo = false, busy = false, canRescan = false;
let previous = false, needsPicker = false, scanSaved = true, restoring = native&&!isAndroid, clearing = false, forgetting = false;
const scanBlocked=()=>busy||restoring||clearing||forgetting;
const logicalOnly=()=>isAndroid&&!demo;
const preferredMetric=()=>logicalOnly()?'logical':defaults.metric;
let view = 'atlas', chart = defaults.map, metric = preferredMetric(), folder = 0, selected = null;
let ringLevels=5, currentOrbit=null;
let staged = [], pageSize = 100, query = '', minSize = 0, age = 'all', savedMounts = [];
let notice = null;
const selectionPanel = $('selection');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function svg(tag, attrs = {}) {
  const node = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}
function btn(label, onClick, className = 'quiet') {
  const button = el('button', className, label);
  button.type = 'button';
  button.addEventListener('click',onClick);
  return button;
}
function empty(title, info) {
  const container=el('div','empty');
  container.append(el('b','',title),el('p','',info));
  return container;
}
function readableCount(n) { return Number(n).toLocaleString('en'); }
const ringsCanMove=()=>!reduced.matches&&defaults.motion!=='paused'&&!document.hidden;
function updateMotion() {
  const disabled = reduced.matches;
  const inactive=defaults.motion==='paused'||disabled;
  $('motion').textContent=inactive?'Motion off':'Motion on';
  $('motion').setAttribute('aria-pressed',String(!inactive));
  $('motion').disabled=disabled;
  $('motion').title=disabled?'Your operating system requests reduced motion':'Toggle decorative motion';
  document.body.toggleAttribute('data-still',inactive);
  if(inactive){
    currentOrbit?.settle();
    document.querySelector('.orbit-frame[data-depth-change]')?.removeAttribute('data-depth-change');
  }
  wave.setMotion(!inactive);
}
const wave=atlasWave($('wave'),measureQuietZones);
const androidScanAttempts=isAndroid?createAndroidScanAttempts():null;
const androidShared=isAndroid?attachAndroidSharedAccess($('overview-shared-access'),{
  blocked:()=>scanBlocked()||demo,
  openSettings:()=>{
    androidScanAttempts.retireShared();
    if(clearSharedMap())androidOverview.invalidateCoverage();
    return invoke('request_shared_storage_access');
  },
  scan:()=>start('scan_shared_storage'),
}):null;
const hasSharedMap=()=>index?.snapshot.scope==='shared_storage';
const androidOverview=isAndroid?attachAndroidOverview($('storage-overview'),invoke,()=>wave.layout(),(access,coverage)=>{
  androidShared?.setAccess(access);
  if(access?.state!=='ready' || (hasSharedMap() && coverage?.scope!=='shared_storage')){
    androidScanAttempts.retireShared();clearSharedMap();
  }
},hasSharedMap):null;
if(androidShared){
  const refreshAccess=()=>{
    androidInvoke.invalidateSharedAccess();
    androidShared.setAccess(null);
    androidOverview.invalidateCoverage();
    void androidOverview.refresh();
  };
  window.addEventListener('atlas-shared-access-updated',refreshAccess);
  window.addEventListener('atlas-shared-map-retired',()=>{
    androidScanAttempts.retireShared();clearSharedMap();
    refreshAccess();
  });
}
reduced.addEventListener?.('change',updateMotion);
window.addEventListener('resize',()=>currentOrbit?.settle());
document.addEventListener('visibilitychange',()=>{if(document.hidden)currentOrbit?.settle();});
$('motion').addEventListener('click',()=>changePreferences({motion:defaults.motion==='paused'?'system':'paused'}));

function applyAppearance(){
  const accent=palette(),css=document.documentElement.style;
  css.setProperty('--blue',accent.accent);
  css.setProperty('--accent-hover',accent.hover);
  css.setProperty('--primary-ink',accent.ink??'#FFFFFF');
  css.setProperty('--cobalt-text',accent.focus);
  css.setProperty('--accent-value',accent.value);
  wave.setAppearance(accent.wave,TEXTURES[defaults.texture]);
  updateMotion();
}
function syncSettings(keepEditor=false){
  for(const input of $('settings-accents').querySelectorAll('input'))input.checked=input.value===defaults.accent;
  for(const key of ['texture','motion','map','metric'])$('setting-'+key).value=defaults[key];
  const custom=defaults.accent==='custom',remembered=defaults.customAccent??palette().accent;
  $('custom-accent-editor').hidden=!custom;
  $('settings-dialog').classList.toggle('with-accent-editor',custom);
  $('accent-custom-chip').style.backgroundColor=remembered;
  if(custom&&!keepEditor)accentPicker.load(remembered);
}
function changePreferences(patch,reset=false,keepEditor=false){
  const previous=defaults;
  defaults=validatePreferences(reset?DEFAULT_PREFS:{...previous,...patch});
  const toneChanged=defaults.accent!==previous.accent||(
    defaults.accent==='custom'&&defaults.customAccent!==previous.customAccent);
  if(toneChanged)currentPalette=paletteFor(defaults);
  const saved=savePreferences(defaults);
  $('settings-note').textContent=saved?'Saved on this device.':'Applied for this session. Storage is unavailable.';
  if(toneChanged||defaults.texture!==previous.texture)applyAppearance();
  else if(defaults.motion!==previous.motion)updateMotion();
  if(reset||defaults.map!==previous.map)chart=defaults.map;
  if(reset||defaults.metric!==previous.metric)metric=preferredMetric();
  syncSettings(keepEditor);
  if(index&&(reset||toneChanged||defaults.map!==previous.map||defaults.metric!==previous.metric))render();
}
function flushCustomColor(){
  if(customTimer)clearTimeout(customTimer);
  const color=pendingCustomHex;
  pendingCustomHex=null;customTimer=0;
  if(defaults.accent==='custom'&&color&&color!==defaults.customAccent){
    changePreferences({customAccent:color},false,true);
  }
}
function queueCustomColor(color){
  pendingCustomHex=color;
  $('accent-custom-chip').style.backgroundColor=color;
  // The editor paints each input immediately. Coalesce app rendering and
  // local storage writes during a pointer drag or fast text edits.
  if(!customTimer)customTimer=setTimeout(flushCustomColor,65);
}
function discardCustomColor(){
  if(customTimer)clearTimeout(customTimer);
  pendingCustomHex=null;customTimer=0;accentPicker.cancel();
}
function openSettings(){
  const dialog=$('settings-dialog');
  if(!dialog.open){syncSettings();dialog.showModal();}
}
function setUpSettings(){
  accentPicker=bindAccentPicker($('custom-accent-editor'),queueCustomColor);
  for(const [id,accent] of [...Object.entries(PALETTES),['custom',{name:'Custom',accent:PALETTES.cobalt.accent}]]){
    const option=el('label','accent-preset');
    const input=el('input');input.type='radio';input.name='accent';input.value=id;
    const chip=el('span','accent-card'),swatch=el('i');
    swatch.style.backgroundColor=accent.accent;swatch.setAttribute('aria-hidden','true');
    if(id==='custom')swatch.id='accent-custom-chip';
    chip.append(swatch,el('span','',accent.name));option.append(input,chip);
    $('settings-accents').append(option);
  }
  for(const map of MAP_VIEWS){
    const opt=el('option','',map);opt.value=map;$('setting-map').append(opt);
  }
  $('settings-open').addEventListener('click',openSettings);
  $('settings-form').addEventListener('change',({target})=>{
    if(!Object.hasOwn(DEFAULT_PREFS,target.name))return;
    flushCustomColor();
    if(target.name==='accent'){
      accentPicker.cancel();
      if(target.value==='custom'){
        changePreferences({accent:'custom',customAccent:defaults.customAccent??palette().accent});
        return;
      }
    }
    changePreferences({[target.name]:target.value});
  });
  $('settings-reset').addEventListener('click',()=>{discardCustomColor();changePreferences({},true);});
  $('settings-dialog').addEventListener('close',()=>{
    accentPicker.cancel();flushCustomColor();$('settings-open').focus();
  });
  $('history-settings').hidden=!native||isAndroid;
  $('history-clear').addEventListener('click',clearSavedScan);
  syncSettings();applyAppearance();
}
setUpSettings();

function setStatus(title, description, kind = '', controls = {}) {
  $('status').hidden=!title;
  $('status').dataset.kind=kind;
  $('status-title').textContent=title;
  $('status-description').textContent=description;
  $('cancel').hidden=!controls.cancel;
  $('cancel').disabled=!!controls.cancelling;
  $('cancel').textContent=controls.cancelling?'Stopping…':'Cancel scan';
  $('errors-toggle').hidden=!controls.warnings;
  if(!controls.warnings)setScanNotes(false);
  wave.layout();
}
function setScanNotes(show,returnFocus=false){
  $('errors').hidden=!show;
  $('errors-toggle').setAttribute('aria-expanded',String(show));
  if(returnFocus&&!$('errors-toggle').hidden)$('errors-toggle').focus();
  wave.layout();
}
function scanTime(snapshot) {
  const stamp=new Date(snapshot.generated*1000);
  return Number.isFinite(stamp.getTime())&&snapshot.generated>0
    ? new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(stamp)
    : 'time unavailable';
}
function snapshotStatus() {
  $('scan-notes-list').replaceChildren();
  if (notice) {
    setStatus(notice.title, notice.description, 'warn');
    return;
  }
  if (!index) { setStatus('',''); return; }
  const s=index.snapshot;
  const notes=s.errors+s.skipped;
  if (demo) { setStatus('',''); return; }
  const mac=s.mac_privacy;
  const homeCoverage=!mac?'':mac.home_in_scope?' plus your Home':' (Home unavailable)';
  const scope = s.scope==='home'?'Your current macOS Home only':s.scope==='device'
    ? (s.startup_data?'Startup system and Mac Data volume':'Startup root filesystem')+homeCoverage
    : logicalOnly()?(s.scope==='shared_storage'?'Primary shared storage, not the whole device':'Selected Android folder'):'Selected folder and its filesystem';
  const coverage=scope+' · '+readableCount(s.examined ?? index.nodes.length)+' checked';
  const notesText=notes?' · '+readableCount(notes)+' skipped or unreadable':'';
  const privacy=mac?' · Protected folders left unopened':'';
  const rollupText = s.unindexed ? ' '+readableCount(s.unindexed)+' entries counted in totals but not listed individually.' : '';
  const labels={
    partial:mac?.excluded?'Limited scan':'Partial scan',cancelled:'Scan cancelled',safety_limit:'Scan reached a safety limit',
    complete:s.unindexed?'Scan complete · compact index':'Scan complete',
  };
  const heading=labels[s.completion]||'Scan notes';
  const detail=s.completion==='safety_limit'?' Choose a smaller starting folder for full coverage.':'';
  const lead=previous?'Collected '+scanTime(s)+'. Rescan to check what has changed. ':'';
  const notSaved=!previous&&!scanSaved?' This scan could not be saved for reopening.':'';
  const provider=logicalOnly()?' Logical sizes only; allocated disk space is unavailable.'+
    (s.unknown_size?' '+readableCount(s.unknown_size)+' file sizes were not reported.':'')+
    (s.limited?' The scan reached a preview display or traversal limit.':''):'';
  setStatus(previous?'Previous scan · '+heading:heading,lead+coverage+notesText+privacy+'.'+rollupText+detail+notSaved+provider,
    previous||s.completion!=='complete'||s.errors||!scanSaved?'warn':'',{warnings:s.warnings?.length>0});
  for(const item of s.warnings??[]){
    $('scan-notes-list').append(el('p','',item.reason+' · '+filePath(index,item.node)));
  }
  if(notes>(s.warnings?.length??0)) $('scan-notes-list').append(el('p','', 'Showing a sample of scan notes.'));
  if(mac)$('scan-notes-list').append(el('p','','Automatic scans leave Desktop, Documents, Downloads, user Library, Trash, iCloud data and protected photo libraries out. Other profiles and extra mounts are left out. Existing macOS permissions still apply to a chosen folder.'));
}
function setData(snapshot,{sample=false,restored=false,pickAgain=false,saved=true}={}) {
  index=createIndex(snapshot);
  demo=sample; previous=restored; needsPicker=pickAgain; scanSaved=saved;
  androidOverview?.show(!demo);
  canRescan=native&&!sample; folder=0; selected=null; staged=[]; pageSize=100; age='all';
  view='atlas'; chart=defaults.map; metric=preferredMetric(); notice=null;
  render(); snapshotStatus(); updateMotion();
}
function removePreviousMap() {
  if(!previous)return;
  index=null; selected=null; staged=[]; folder=0; previous=false; needsPicker=false; canRescan=false;
  render(); snapshotStatus(); updateMotion();
}
function clearSharedMap() {
  if(!hasSharedMap())return false;
  index=null; selected=null; staged=[]; folder=0; previous=false; needsPicker=false; canRescan=false; notice=null;
  query='';minSize=0;pageSize=100;age='all';
  render(); snapshotStatus(); updateMotion();
  return true;
}
function refreshTop() {
  androidShared?.sync();
  const hero=$('hero');
  hero.classList.toggle('has-map',!!index);
  const title=$('hero-title');
  const scanScope=index?.snapshot.scope;
  title.textContent=restoring?'Loading previous scan…':busy?'Scanning storage…':index?(demo?'Demo disk':scanScope==='device'?'Startup disk':scanScope==='home'?'Home':index.nodes[0].name):(isAndroid?'Scan a folder.':'Scan your disk.');
  title.title=index?.snapshot.root??'';
  $('global-find').disabled=!index;
  const mode=$('mode');
  mode.childNodes[1].textContent=demo?' Demo data':previous?' Previous scan':isAndroid?' Android preview':native?' Read-only':' Browser preview';
  $('device').disabled=isAndroid||scanBlocked()||!native;
  $('device').title=native?(isMac?'Scan the startup disk and eligible Home folders':'Scan the startup root without a folder picker'):'Install the desktop app to scan this device';
  $('home-scan').hidden=!(native&&isMac);
  $('home-scan').disabled=scanBlocked()||!native;
  $('home-scan').title='Scan only your own Home; protected locations are left out';
  $('choose').disabled=scanBlocked()||!native;
  $('choose').title=native?(isMac?'Select one specific folder to scan, including a folder skipped automatically':''):'Install the desktop app to scan a real folder';
  $('demo').disabled=scanBlocked();
  $('history-clear').disabled=scanBlocked();
  $('rescan').hidden=!canRescan;
  $('rescan').disabled=scanBlocked();
  $('rescan').textContent=scanScope==='home'?'Rescan Home':scanScope==='device'?'Rescan startup disk':
    scanScope==='shared_storage'?'Rescan shared storage':needsPicker?'Rescan folder…':'Rescan folder';
  $('review-count').textContent=staged.length;
  $('scan-source').replaceChildren();
  const source=el('div');
  const name=restoring?'Checking saved scan':busy?'Scan in progress':index?index.nodes[0].name:'No scan yet';
  source.append(el('strong','',name),el('span','',index?index.snapshot.root:native?'Pick a local folder':'Demo available'));
  if(index) source.title=index.snapshot.root;
  $('scan-source').append(source);
  $('file-foot').textContent=index?(demo?'Sample scan':previous?'Collected '+scanTime(index.snapshot):(readableCount(index.snapshot.examined ?? index.nodes.length)+' entries examined')):'No scan active';
  if(isAndroid&&!demo) $('scope-hint').textContent=busy?'Reading document metadata only.':
    scanScope==='shared_storage'?'Shared storage only. Private files and system paths are not included.':
    'Only the folder you select. No whole-device scan; choose again after reopening.';
  else if(busy) $('scope-hint').textContent='Reading filesystem metadata only.';
  else if(index) $('scope-hint').textContent=demo?'Sample data, not your files':scanScope==='device'
    ? index.snapshot.mac_privacy?.home_in_scope?'/ + eligible Home folders':index.snapshot.startup_data?'/ and Mac Data':'/ only'
    : scanScope==='home'?'Your Home only · protected locations excluded':index.snapshot.root;
  else if(native) $('scope-hint').textContent=isMac?'Startup disk + your Home. Protected folders and other users are skipped.':'Starts at / on the startup filesystem. Other mounted volumes are excluded.';
  else $('scope-hint').textContent='Use the desktop app to scan your own files.';
}
function renderSummary() {
  $('summary').hidden=!index;
  $('summary').replaceChildren();
  if(!index) return;
  const root=index.nodes[0],s=index.snapshot;
  for(const [label,value,foot] of [
    logicalOnly()?['On disk','Unavailable','Android document providers do not report allocated filesystem blocks']:
      ['On disk',bytes(root.allocated),'Allocated filesystem blocks'],
    ['File sizes',bytes(root.logical),logicalOnly()?'Known sizes reported by Android providers':'File sizes, without linked aliases'],
    ['Files',readableCount(s.files),'In the selected scope'],
    ['Folders',readableCount(s.folders),s.unindexed?readableCount(s.unindexed)+' details rolled up':'Including the scan root'],
  ]){
    const stat=el('div','stat');
    stat.title=foot;
    stat.append(el('strong','',value),el('small','',label));
    $('summary').append(stat);
  }
  const home=s.mac_privacy?.home_node;
  if(s.scope==='device'&&Number.isInteger(home)&&home>0&&index.nodes[home]?.kind==='folder'){
    const show=btn('Show Home in map',()=>{view='atlas';drill(home,true);});
    show.disabled=busy;
    $('summary').append(show);
  }
}
function selectView(next) {
  view=next; pageSize=100;
  if(next==='mounts') refreshMounts();
  render();
}
function segment(group, options, picked, onPick) {
  if(logicalOnly()&&group==='Size measurement')return el('span','', 'Logical sizes');
  const box=el('div','segment');
  box.setAttribute('role','group');
  box.setAttribute('aria-label',group);
  for(const [value,label] of options) {
    const button=btn(label,()=>onPick(value),'');
    button.setAttribute('aria-pressed',String(value===picked));
    box.append(button);
  }
  return box;
}
function render(depthChange=null,origin=null) {
  currentOrbit?.settle(true);
  currentOrbit=null;
  refreshTop(); renderSummary();
  $('content').hidden=!index && view==='atlas';
  document.querySelectorAll('#nav [data-view]').forEach(button=>{
    if(button.dataset.view===view) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  const [title,description]=views[view];
  $('content').classList.toggle('map-panel',view==='atlas');
  $('view-title').textContent=title;
  $('view-description').textContent=description;
  const body=$('view-body'), controls=$('view-controls');
  $('selection-fallback').append(selectionPanel);
  body.replaceChildren(); controls.replaceChildren();
  if(view==='mounts'){
    renderMounts(body);
  }else if(!index){
    body.append(empty('No disk loaded','Choose a local folder, or open the demo to try out the maps.'));
  }else{
    if(view==='atlas'){
      controls.append(segment('Visualization',MAP_VIEWS.map(mode=>[mode,mode]),chart,m=>{
        chart=m; render();
        controls.querySelector('[aria-label="Visualization"] [aria-pressed="true"]')?.focus();
      }));
      if(chart==='Rings'){
        const depth=el('div','depth-control');
        depth.setAttribute('role','group');
        depth.setAttribute('aria-label','Ring depth');
        function depthStep(next,focus){
          ringLevels=Math.max(1,Math.min(5,next));
          render();
          const btn=$('view-controls').querySelector('[aria-label="'+focus+'"]');
          if(btn?.disabled)$('view-controls').querySelector('.depth-control button:not([disabled])')?.focus();
          else btn?.focus();
        }
        const fewer=btn('−',()=>depthStep(ringLevels-1,'Fewer rings'),'');
        const more=btn('+',()=>depthStep(ringLevels+1,'More rings'),'');
        fewer.setAttribute('aria-label','Fewer rings');
        more.setAttribute('aria-label','More rings');
        fewer.disabled=ringLevels===1;more.disabled=ringLevels===5;
        depth.append(fewer,el('span','',ringLevels+(ringLevels===1?' ring':' rings')),more);
        controls.append(depth);
      }
    }
    if(view!=='copies'&&view!=='review'){
      controls.append(segment('Size measurement',[['allocated','On disk'],['logical','Logical']],metric,m=>{
        metric=m; render();
        controls.querySelector('[aria-label="Size measurement"] [aria-pressed="true"]')?.focus();
      }));
    }
    if(index.snapshot.unindexed && ['largest','search','copies','age'].includes(view)){
      body.append(el('p','notice',readableCount(index.snapshot.unindexed)+' entries were counted in disk totals but not indexed by name. This view shows indexed files only.'));
    }
    if(view==='atlas') renderAtlas(body,depthChange,origin);
    if(view==='largest'||view==='search') renderSearch(body);
    if(view==='copies') renderCopies(body);
    if(view==='age') renderAge(body);
    if(view==='review') renderReview(body);
  }
  renderSelection();wave.layout();
}
function focusCrumb(preventScroll=false){ document.querySelector('.crumbs [aria-current]')?.focus({preventScroll}); }
function drill(id, focus=false){
  const depthChange=id===folder?null:branch(index,folder).includes(id)?'up':'down';
  const origin=depthChange==='down'&&ringsCanMove()?currentOrbit?.origin(id):null;
  folder=id; selected=null; pageSize=100; render(depthChange,origin);
  if(focus) focusCrumb(!!origin);
}
function chooseNode(id, focus=false){
  const n=index.nodes[id];
  if(n.kind==='folder'&&view==='atlas') { drill(id,focus); return; }
  selected=id;
  $('view-body').querySelectorAll('.row[data-id]').forEach(button=>{
    button.setAttribute('aria-pressed',String(Number(button.dataset.id)===id));
  });
  renderSelection(focus);
}
function renderCrumbs(body) {
  const crumbs=el('div','crumbs');
  crumbs.setAttribute('role','navigation');
  crumbs.setAttribute('aria-label','Folder path');
  branch(index,folder).forEach((id,i)=>{
    if(i) crumbs.append(el('span','','›'));
    const b=btn(index.nodes[id].name,()=>drill(id,true),'');
    if(id===folder) b.setAttribute('aria-current','location');
    crumbs.append(b);
  });
  if(folder!==0){
    const inspect=btn('Review this folder',()=>{ selected=folder; renderSelection(true); });
    crumbs.append(inspect);
  }
  body.append(crumbs);
}
const shareLabel=pct=>pct>0&&pct<.1?'<0.1%':pct.toFixed(1)+'%';
function rows(ids, options={}) {
  const pane=el('div','atlas-list');
  const title=el('div','list-head'+(options.legend?' with-share':''));
  title.append(el('span','',options.title??'Name'),el('span','',options.forceLogical?'File size':metric==='logical'?'File size':'On disk'));
  if(options.legend)title.append(el('span','',logicalOnly()?'Known share':'Share'));
  pane.append(title);
  const scroller=el('div',options.compact?'list-body':'list-body long-list');
  for(const id of ids.slice(0,options.limit??pageSize)){
    const n=index.nodes[id], isFolder=n.kind==='folder', isSkipped=n.kind==='skipped';
    const select=btn('',()=>chooseNode(id,true),'row');
    select.dataset.id=id;
    if(options.legend)select.classList.add('with-share');
    select.setAttribute('aria-pressed',String(selected===id));
    const path=filePath(index,id);
    const filename=el('span','filename');
    const icon=svg('svg',{width:13,height:13,viewBox:'0 0 16 16',class:'row-kind','aria-hidden':'true'});
    const drawing=isFolder?'M2 4.2h4l1.4 1.5H14v6.1H2z':isSkipped?'M4 4l8 8m0-8-8 8':'M4 2.7h5.6L12 5v8.3H4zm5.6 0V5H12';
    icon.append(svg('path',{d:drawing,fill:'none',stroke:'currentColor','stroke-width':1.12,'stroke-linecap':'round','stroke-linejoin':'round'}));
    const labels=el('span');
    labels.append(el('strong','',n.name+(n.hard_link_alias?' · link':'')));
    if(options.paths||isSkipped) labels.append(el('small','',isSkipped?'Skipped during scan':path));
    if(options.legend){
      const color=options.colors?.get(id)??'#8c98af';
      const swatch=el('i','row-swatch');swatch.style.backgroundColor=color;swatch.setAttribute('aria-hidden','true');
      filename.append(swatch,labels);
      select.style.setProperty('--row-color',color);
    }else filename.append(icon,labels);
    const sizeUnknown=n.size_unknown===true;
    const amount=el('span','size',isSkipped?'—':sizeUnknown?'Unknown':bytes(n[options.forceLogical?'logical':metric]));
    select.title=sizeUnknown?path+' · size not reported':path;
    select.append(filename,amount);
    if(options.legend){
      const value=n[metric], pct=options.total?100*value/options.total:0;
      const detail=shareLabel(pct);
      const share=el('span','row-share',isSkipped||sizeUnknown?'—':detail);
      if(sizeUnknown)share.setAttribute('aria-label','Share unavailable');
      select.append(share);
      if(!sizeUnknown){
        const bar=el('span','share-track');bar.setAttribute('aria-hidden','true');
        bar.style.width=Math.min(100,pct)+'%';select.append(bar);
        select.title=path+' · '+bytes(value)+' · '+detail+(logicalOnly()?' of known sizes in this folder':' of this folder');
      }
      for(const [name,active] of [['pointerenter',true],['pointerleave',false],['focus',true],['blur',false]]){
        select.addEventListener(name,()=>options.preview?.(active?{branch:id,name:n.name,value,percentage:pct,sizeUnknown}:null));
      }
    }
    scroller.append(select);
  }
  pane.append(scroller);
  if(!ids.length) pane.append(empty('No matches','Try clearing a filter or choosing another folder.'));
  const shown=options.limit??pageSize;
  if(ids.length>shown){
    const more=el('div','more','Showing '+readableCount(shown)+' of '+readableCount(ids.length));
    if(!options.fixed) more.append(btn('Show 100 more',()=>{pageSize+=100;render();}));
    pane.append(more);
  }
  return pane;
}
function renderAtlas(body,depthChange,origin){
  renderCrumbs(body);
  const ids=[...index.children[folder]].sort((a,b)=>index.nodes[b][metric]-index.nodes[a][metric]||a-b);
  const rollup=index.nodes[folder].rollup;
  if(rollup?.entries){
    const note=el('div','rollup-note');
    note.append(el('strong','','Unindexed entries'),el('span','',readableCount(rollup.entries)+' entries · '+bytes(rollup.allocated)+' on disk · '+bytes(rollup.logical)+' logical'));
    body.append(note);
  }
  if(chart==='Table'){
    body.append(rows(ids,{paths:true})); return;
  }
  const region=el('div','atlas-region'), canvas=el('div','chart-frame');
  const items=chart==='Rings'?[]:chartItems(index,folder,metric);
  const hasRingValues=ids.some(id=>index.nodes[id][metric]>0)||(rollup?.[metric]??0)>0;
  const side=el('div','atlas-side');
  const focus=el('div','scope-focus');
  focus.append(el('h3','','Contents'),el('p','',readableCount(ids.length)+' indexed '+(ids.length===1?'item':'items')));
  side.append(focus);
  if(chart==='Rings'&&hasRingValues){
    const orbit=rings(depthChange,origin);
    currentOrbit=orbit;
    canvas.classList.add('chart-plate');
    canvas.append(orbit.node);
    side.append(rows(ids,{compact:true,title:'Name',legend:true,colors:orbit.colors,total:index.nodes[folder][metric],preview:orbit.preview}));
  }else{
    const renderChart={Treemap:treemap,Icicle:icicle,Bars:bars}[chart];
    canvas.append(items.length&&renderChart?renderChart(items):empty('No blocks to map','Use the table to see empty files and skipped entries.'));
    if(items.some(item=>item.id==null)) canvas.append(el('p','chart-note','Segments can combine smaller or unindexed items.'));
    side.append(rows(ids,{compact:true,title:'Folder contents'}));
  }
  side.append(selectionPanel);
  region.append(canvas,side);
  body.append(region);
}
function tile(item, i, color=chartColor(i)){
  const button=btn('',()=>{ if(item.id!=null) chooseNode(item.id,true); },'tile');
  button.disabled=item.id==null;
  if(item.id==null) button.classList.add('tile-summary');
  button.style.backgroundColor=color;
  if(defaults.accent==='custom')button.style.setProperty('--tile-ink',contrastInk(hexToRgb(color)));
  const label=item.name+', '+bytes(item.value);
  button.title=label;
  button.setAttribute('aria-label',label);
  button.append(el('strong','',item.name),el('small','',bytes(item.value)));
  return button;
}
function treemap(items){
  const frame=el('div','treemap');
  for(const [i,item] of squarify(items).entries()){
    const button=tile(item,i);
    const L=Math.min(100,item.x/10),T=Math.min(100,item.y/5.15),W=Math.max(0,item.w/10),H=Math.max(0,item.h/5.15);
    Object.assign(button.style,{left:L+'%',top:T+'%',width:'calc('+W+'% - 2px)',height:'calc('+H+'% - 2px)'});
    if(W<14||H<12) button.classList.add('micro');
    frame.append(button);
  }
  return frame;
}
function icicle(items){
  const frame=el('div','treemap');
  function draw(sub,left,width,depth,shade){
    const total=sub.reduce((s,entry)=>s+entry.value,0);
    let offset=0;
    for(const [i,item] of sub.entries()){
      const w=item.value/total*width, x=left+offset;
      const tone=shade??chartColor(i);
      const button=tile(item,i,tone);
      Object.assign(button.style,{left:x+'%',top:depth*33.333+'%',width:'calc('+w+'% - 2px)',height:'calc(33.333% - 2px)'});
      if(w<12) button.classList.add('micro');
      if(depth) button.style.filter='brightness('+(1-depth*.13)+')';
      frame.append(button);
      if(depth<2&&item.id!=null&&index.nodes[item.id].kind==='folder'&&w>=2){
        draw(chartItems(index,item.id,metric,14),x,w,depth+1,tone);
      }
      offset+=w;
    }
  }
  draw(items,0,100,0,null);
  return frame;
}
function bars(items){
  const frame=el('div','bars-chart');
  for(const [i,item] of items.entries()){
    const button=btn('',()=>{ if(item.id!=null) chooseNode(item.id,true); },'chartbar');
    button.disabled=item.id==null;
    button.title=item.name+', '+bytes(item.value);
    const progress=el('span','chartbar-track');
    const ink=el('i');
    ink.style.width=(100*item.value/items[0].value)+'%';
    ink.style.backgroundColor=chartColor(i);
    progress.append(ink);
    button.append(el('span','',item.name),progress,el('span','',bytes(item.value)));
    frame.append(button);
  }
  return frame;
}
function svgDesc(item){
  const part=svg(item.tag,item.attrs);
  if(item.tag==='textPath'&&item.attrs.href)part.setAttributeNS('http://www.w3.org/1999/xlink','xlink:href',item.attrs.href);
  if(item.text!==undefined)part.textContent=item.text;
  for(const child of item.children)part.append(svgDesc(child));
  return part;
}
function interactiveSVG(node, label, action){
  node.setAttribute('role','button');node.setAttribute('tabindex','0');node.setAttribute('aria-label',label);
  node.addEventListener('click',action);
  node.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();action();}});
}
function rings(depthChange,origin){
  const layout=orbitLayout(index,folder,metric,ringLevels,palette().accent);
  const frame=el('div','orbit-frame');
  if(depthChange&&ringsCanMove())frame.dataset.depthChange=depthChange;
  const graph=svgDesc(orbitScene(layout));
  graph.classList.add('orbit-svg');
  const caption=el('div','orbit-readout');
  const name=el('strong','','One ring per folder level');
  const size=el('span','',folder===0?'Select a segment to explore':'Select the center to go up');
  caption.append(name,size);
  const marks=new Map([...graph.querySelectorAll('.orbit-sector')].map(n=>[n.dataset.mark,n]));
  const branchRows=()=>frame.closest('.atlas-region')?.querySelectorAll('.with-share[data-id]')??[];
  const links=new Map(layout.sectors.map(s=>[s.key,s]));
  const sectorsById=new Map(layout.sectors.filter(s=>s.id!==null).map(s=>[s.id,s]));
  const siblings=new Map();
  let morph=null;
  function preview(active){
    if(morph)return;
    const numeric=!!active&&!active.sizeUnknown;
    graph.classList.toggle('has-preview',numeric);
    for(const group of marks.values())
      group.classList.toggle('lit',numeric&&Number(group.dataset.branch)===active.branch);
    for(const row of branchRows())row.classList.toggle('linked',!!active&&Number(row.dataset.id)===active.branch);
    name.textContent=active?.name??'One ring per folder level';
    size.textContent=active?(active.sizeUnknown?'Size not reported · share unavailable':bytes(active.value)+' / '+shareLabel(active.percentage)):
      folder===0?'Select a segment to explore':'Select the center to go up';
    wave.layout();
  }
  for(const sector of layout.sectors){
    if(sector.id===null)continue;
    const group=marks.get(sector.key);
    interactiveSVG(group,sector.name+', '+bytes(sector.value),()=>chooseNode(sector.id,true));
    if(sector.depth>0)group.setAttribute('tabindex','-1');
    if(!siblings.has(sector.parentKey))siblings.set(sector.parentKey,[]);
    siblings.get(sector.parentKey).push(sector);
    group.addEventListener('pointerenter',()=>preview(sector));
    group.addEventListener('pointerleave',()=>preview(null));
    group.addEventListener('focus',()=>preview(sector));
    group.addEventListener('blur',()=>preview(null));
    group.addEventListener('keydown',event=>{
      const peers=siblings.get(sector.parentKey);
      const position=peers.indexOf(sector);
      let target;
      if(event.key==='ArrowRight') target=peers[(position+1)%peers.length];
      if(event.key==='ArrowLeft') target=peers[(position+peers.length-1)%peers.length];
      if(event.key==='ArrowDown') target=siblings.get(sector.key)?.[0];
      if(event.key==='ArrowUp') target=links.get(sector.parentKey);
      if(!target)return;
      event.preventDefault();
      morph?.finish();
      marks.get(target.key)?.focus();
    });
  }
  const hub=graph.querySelector('[data-hub]');
  if(folder!==0)interactiveSVG(hub,'Go up one folder',()=>drill(index.nodes[folder].parent,true));
  frame.append(graph,caption);
  if(origin&&ringsCanMove()){
    morph=startOrbitMorph(frame,graph,origin,layout,()=>{
      morph=null;
      const active=graph.querySelector('.orbit-sector[role=button]:focus')??
        graph.querySelector('.orbit-sector[role=button]:hover');
      preview(links.get(active?.dataset.mark)??null);
    });
    if(morph){name.textContent=layout.label;size.textContent='Opening folder…';}
  }
  return {
    node:frame,colors:layout.branches,preview,
    settle:discard=>morph?.finish(discard),
    origin:id=>{
      const sector=sectorsById.get(id);
      if(!sector)return null;
      return morph?.capture(sector)??{
        anchor:sector,sectors:layout.sectors,
        highlighted:graph.querySelector('.orbit-sector.lit')?.dataset.branch,
      };
    },
  };
}
function renderSearch(body){
  const filters=el('div','filter-line');
  const label=el('label','',view==='search'?'Find an item':'Filter');
  const input=el('input'); input.type='search'; input.id='search-input'; input.placeholder='File name or folder'; input.value=query;
  label.append(input);
  const minLabel=el('label','','Minimum size');
  const select=el('select');
  for(const [size,text] of [[0,'Any size'],[MiB,'1 MiB'],[100*MiB,'100 MiB'],[GiB,'1 GiB']]){
    const option=el('option','',text); option.value=size; select.append(option);
  }
  select.value=minSize;
  minLabel.append(select);
  const count=el('output');count.setAttribute('aria-live','polite');
  filters.append(label,minLabel,count);
  const results=el('div');
  let pending;
  function show(){
    const matches=view==='search'?searchEntries(index,query,metric,minSize):searchFiles(index,query,metric,minSize);
    results.replaceChildren(rows(matches,{paths:true}));
    count.textContent=readableCount(matches.length)+(view==='search'?' items':' files');
    wave.layout();
  }
  input.addEventListener('input',()=>{
    query=input.value;pageSize=100;clearTimeout(pending);
    pending=setTimeout(()=>{if(results.isConnected)show();},110);
  });
  select.addEventListener('change',()=>{minSize=Number(select.value);pageSize=100;show();});
  body.append(filters,results); show();
}
function renderCopies(body){
  const groups=possibleCopies(index);
  body.append(el('p','notice','A matching size is only a lead, not proof of identical contents. Hard-link aliases and empty files are excluded.'));
  if(!groups.length){body.append(empty('No size matches','No regular files shared a nonzero logical size.'));return;}
  for(const [i,group] of groups.slice(0,pageSize).entries()){
    const detail=el('details','group');
    const summary=el('summary','',bytes(group.size)+' per file');
    summary.append(el('small','',readableCount(group.ids.length)+' candidates'));
    detail.append(summary);
    // Populate only the group being inspected, rather than every file at once.
    const load=()=>{if(!detail.querySelector('.atlas-list')) detail.append(rows(group.ids,{paths:true,forceLogical:true,limit:pageSize}));};
    detail.addEventListener('toggle',()=>{if(detail.open)load();wave.layout();});
    if(i===0){detail.open=true;load();}
    body.append(detail);
  }
  if(groups.length>pageSize) body.append(btn('Show more groups',()=>{pageSize+=100;render();}));
}
function renderAge(body){
  const distribution=el('div','age-band-list');
  for(const group of ageGroups(index,metric)){
    const toggle=btn('',()=>{age=age===group.id?'all':group.id;pageSize=100;render();},'age-band');
    if(age===group.id) toggle.setAttribute('aria-pressed','true');
    toggle.append(el('small','',group.label),el('strong','',bytes(group.value)),el('small','',group.count+' files'));
    distribution.append(toggle);
  }
  body.append(distribution);
  const ids=searchFiles(index,'',metric).filter(id=> age==='all'||ageBand(index.nodes[id],index.snapshot.generated)===age);
  body.append(rows(ids,{paths:true}));
}
function renderReview(body){
  if(previous){
    body.append(empty('Rescan to start a review','Saved sizes and paths may have changed. You can still inspect them in the map.'));
    return;
  }
  const total=summaryOf(index,staged);
  body.append(el('p','notice',staged.length+' staged · '+
    (logicalOnly()?'':bytes(total.allocated)+' reported on disk · ')+bytes(total.logical)+
    ' logical. Not a reclaimable-space estimate.'));
  if(!staged.length){body.append(empty('Nothing staged','Select an item in a map or list and choose Add to review.'));return;}
  const clear=btn('Clear review list',()=>{staged=[];render();});
  const filters=el('div','filter-line');filters.append(clear);
  body.append(filters,rows(staged,{paths:true}));
}
function renderSelection(focus=false){
  wave.layout();
  const panel=selectionPanel;
  const n=selected!=null&&index?.nodes[selected];
  panel.hidden=!n;
  panel.replaceChildren();
  if(!n){
    if(panel.parentElement?.classList.contains('atlas-side')){
      panel.hidden=false;
      const hint=el('div','selection-placeholder');
      hint.append(el('strong','','Item details'),el('p','','Select a file to inspect its size and path.'));
      panel.append(hint);
    }
    return;
  }
  const item=el('div');
  item.append(el('h3','',n.name),el('p','',filePath(index,selected)));
  const size=n.size_unknown?'Size not reported':
    (logicalOnly()?'':bytes(n.allocated)+' on disk · ')+bytes(n.logical)+' logical';
  item.append(el('p','',n.kind==='skipped'?'Not scanned':size+(n.incomplete?' · incomplete':'')));
  if(n.hard_link_alias)item.append(el('p','','This path refers to a file counted elsewhere in this scan.'));
  const actions=el('div','selection-actions');
  const current=selected;
  if(n.kind==='folder'&&view!=='atlas')actions.append(btn('Show in map',()=>{view='atlas';drill(current,true);}));
  if(staged.includes(current)){
    actions.append(btn('Remove from review',()=>{staged=staged.filter(id=>id!==current);render();renderSelection(true);}));
  }else if(n.kind!=='skipped'&&!previous){
    const add=btn('Add to review',()=>{
      const next=stageReview(index,staged,current);
      if(next===staged){
        setStatus('Already covered','A parent folder already in the review list includes this item.');
        return;
      }
      staged=next;render();renderSelection(true);
    },'primary');
    add.disabled=current===0;
    actions.append(add);
  }
  actions.append(btn('Close',()=>{selected=null;renderSelection();}));
  panel.append(item,actions);
  if(focus){panel.scrollIntoView({block:'nearest'});panel.querySelector('button:not([disabled])')?.focus({preventScroll:true});}
}

let mountListError = null;
async function refreshMounts(){
  if(!native||isAndroid)return;
  try{
    savedMounts=await invoke('list_mounts');
    mountListError=null;
  }catch(error){
    savedMounts=[];
    mountListError=String(error);
  }
  if(view==='mounts')render();
}
function renderMounts(body){
  body.append(el('p','notice','Mount the share in Finder or your Linux file manager first. Select its folder, not its parent. Disk Atlas never connects or scans automatically.'));
  if(mountListError){
    const alert=empty('Mount list unavailable',mountListError);
    alert.setAttribute('role','alert');body.append(alert);
    return;
  }
  const actions=el('div','filter-line');
  const add=btn('Add mounted folder',()=>start('choose_scan_root',{asMount:true}),'primary');
  add.disabled=!native||scanBlocked();
  actions.append(add,el('span','',native?'Folder paths stay on this device until you choose Forget.':'Available in the desktop app.'));
  body.append(actions);
  if(!savedMounts.length){
    body.append(empty('No mounts added','Save a mounted folder here to scan it again after reopening Disk Atlas.'));
    return;
  }
  for(const mount of savedMounts){
    const row=el('div','filter-line');
    const scan=btn('Scan '+mount.label,()=>start('scan_mount',{id:mount.id}));
    scan.style.maxWidth='100%';scan.style.overflow='hidden';scan.style.textOverflow='ellipsis';
    scan.title=mount.label;
    const remove=btn('Forget',async()=>{
      if(scanBlocked())return;
      forgetting=true;remove.disabled=true;refreshTop();
      try{
        const outcome=await invoke('forget_mount',{id:mount.id});
        notice=null;
        if(outcome.rescan_cleared){canRescan=false;removePreviousMap();}
        if(outcome.history_clear_failed){
          notice={title:'Bookmark removed',description:'Disk Atlas could not confirm removal of the saved scan. Try Settings → Clear saved scan.'};
        }
        snapshotStatus();await refreshMounts();
      }catch(error){
        notice={title:'Could not forget mount',description:String(error)};snapshotStatus();
      }finally{
        forgetting=false;refreshTop();if(view==='mounts')render();
      }
    });
    remove.setAttribute('aria-label','Forget '+mount.label);
    scan.disabled=scanBlocked();remove.disabled=scanBlocked();
    row.append(scan,remove);body.append(row);
  }
  body.append(el('p','notice','Remounted a share? Use Add mounted folder to confirm the same folder again. Forget removes the bookmark and tries to clear its saved scan.'));
}

async function start(command, args={}){
  if(!native||scanBlocked())return;
  busy=true;notice=null;androidOverview?.invalidateCoverage();
  const attempt=androidScanAttempts?.begin(command,clearSharedMap);
  refreshTop();if(view==='mounts')render();
  const isPicker=command==='choose_scan_root';
  const sharedAttempt=attempt?.shared;
  const detail=sharedAttempt?'Confirm to read shared-file metadata. Private app and system files are excluded.':isPicker?'Select the exact folder you want to scan.':command==='scan_this_device'?'Reading the startup disk. No administrator access is requested.':command==='scan_home'?'Reading your Home only, without opening protected locations.':'Reading the previously selected location.';
  setStatus(isPicker?'Opening folder picker':'Starting scan',detail,'busy');
  try{
    await invoke(command,args);
    await poll(attempt);
  }catch(error){
    finish();notice={title:'Could not scan',description:String(error)};snapshotStatus();
    refreshAfterSharedAttempt(attempt);
  }
}
function finish(){busy=false;refreshTop();if(view==='mounts')render();}
function refreshAfterSharedAttempt(attempt){
  if(attempt?.shared||attempt?.retiredShared)void androidOverview.refresh();
}
async function poll(attempt){
  const message=await invoke('scan_status');
  switch(attempt?attempt.read(message):message.phase){
    case 'shared_confirmation':
      if(!attempt)throw new Error('The scanner returned an unexpected status.');
      setStatus('Confirm shared storage','No scan starts until you confirm in Android.','busy');
      break;
    case 'choosing':
      setStatus('Choose a folder','The selected folder is the only place this scan will look.','busy');
      break;
    case 'running':
      setStatus(message.cancelling?'Stopping scan…':'Scanning…',readableCount(message.visited)+' entries examined','busy',{cancel:true,cancelling:message.cancelling});
      break;
    case 'saving':
      setStatus('Saving the scan','Keeping these results on this device for next time.','busy');
      break;
    case 'ready':
      setStatus('Building disk map','Preparing the retained folder and file details.','busy');
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      finish();
      if(attempt && !attempt.current()){
        snapshotStatus();refreshAfterSharedAttempt(attempt);return;
      }
      setData(message.snapshot,{saved:message.saved!==false});
      if(androidOverview)void androidOverview.refresh();
      await refreshMounts();return;
    case 'stopped': {
      finish();
      const cancelled=message.completion==='cancelled';
      notice={title:cancelled?'Scan cancelled':'Scan reached a safety limit',
        description:(cancelled?'No new results were saved.':'Choose a smaller starting folder for full coverage.')+
          (index&&!demo?' Your previous results are still displayed.':'')};
      snapshotStatus();
      refreshAfterSharedAttempt(attempt);
      return;
    }
    case 'error':
      finish();notice={title:'Scan could not finish',description:message.message};snapshotStatus();
      refreshAfterSharedAttempt(attempt);return;
    case 'shared_closed':
      if(!attempt)throw new Error('The scanner returned an unexpected status.');
      // The confirmation was declined. Do not re-open it or restore retired metadata.
      finish();snapshotStatus();refreshAfterSharedAttempt(attempt);return;
    case 'idle':
    case 'picker_closed':
      finish();snapshotStatus();
      refreshAfterSharedAttempt(attempt);return;
    default:
      throw new Error('The scanner returned an unexpected status.');
  }
  setTimeout(()=>poll(attempt).catch(error=>{
    finish();notice={title:'Scanner stopped responding',description:String(error)};snapshotStatus();
    refreshAfterSharedAttempt(attempt);
  }),240);
}
$('device').addEventListener('click',()=>start('scan_this_device'));
$('home-scan').addEventListener('click',()=>start('scan_home'));
$('choose').addEventListener('click',()=>start('choose_scan_root',{asMount:false}));
$('rescan').addEventListener('click',()=>{
  if(!index)return;
  const command=isAndroid?androidRescanCommand(index.snapshot.scope,needsPicker):needsPicker?'choose_scan_root':'rescan_root';
  void start(command,command==='choose_scan_root'?{asMount:false}:{});
});
$('demo').addEventListener('click',()=>setData(orbitDemo(),{sample:true}));
$('global-find').addEventListener('click',()=>{selectView('search');$('search-input')?.focus();});
$('cancel').addEventListener('click',async()=>{
  if(!native||!busy)return;
  try{$('cancel').disabled=true;await invoke('cancel_scan');}
  catch(error){$('cancel').disabled=false;setStatus('Could not stop scan',String(error),'warn',{cancel:true});}
});
$('errors-toggle').addEventListener('click',()=>setScanNotes($('errors').hidden));
$('errors-dismiss').addEventListener('click',()=>setScanNotes(false,true));
$('nav').addEventListener('click',event=>{
  const b=event.target.closest('[data-view]');
  if(b)selectView(b.dataset.view);
});
document.addEventListener('keydown',event=>{
  if($('settings-dialog').open)return;
  if(event.key==='Tab')currentOrbit?.settle();
  if((event.metaKey||event.ctrlKey)&&event.key===','){
    event.preventDefault();openSettings();return;
  }
  if(event.key==='Escape'&&!$('errors').hidden&&$('errors').contains(document.activeElement)){
    event.preventDefault();setScanNotes(false,true);return;
  }
  if(event.key==='/'&&index&&!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)){
    event.preventDefault();selectView('search');$('search-input')?.focus();
  }
  if(event.key==='Escape'&&selected!=null){selected=null;renderSelection();}
});
async function clearSavedScan() {
  if(!native||scanBlocked())return;
  clearing=true;refreshTop();
  try{
    await invoke('clear_saved_scan');
    removePreviousMap();
    $('history-note').textContent='Saved scan cleared. Your files were not changed.';
  }catch{
    $('history-note').textContent='Could not clear the saved scan. No files were changed.';
  }finally{
    clearing=false;refreshTop();
  }
}
async function restorePrevious() {
  try{
    const saved=await invoke('restore_last_scan');
    restoring=false;
    if(saved){setData(saved.snapshot,{restored:true,pickAgain:saved.requires_picker});return;}
  }catch{
    restoring=false;
    notice={title:'Previous scan unavailable',description:'You can still scan a folder or device.'};
  }
  render();snapshotStatus();
}
if(!native){
  $('hero-copy').textContent='Explore the maps with a sample disk. Scanning your own files needs the desktop app.';
  if(new URLSearchParams(location.search).get('demo')==='1')setData(orbitDemo(),{sample:true});
  else render();
}else{
  render();
  if(androidOverview){androidOverview.show(true);void androidOverview.refresh();}
  else void restorePrevious();
}
