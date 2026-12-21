import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { preview } from '../scripts/preview.mjs';
import { sampleSnapshot } from '../frontend/model.mjs';
import { PREF_KEY } from '../frontend/preferences.mjs';

const require=createRequire(import.meta.url);
const { chromium }=require(process.env.PLAYWRIGHT_CORE??'playwright-core');
const server=await preview(0);

async function clickPaintedShape(page, target, shapeSelector, { instant=false }={}){
  // An annular slice is concave: the center of its bounding box can be in
  // the hole, over another slice or the hub. Choose a painted, unobscured
  // point and still use a real browser pointer click.
  if(instant)await target.evaluate(group=>group.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'}));
  else await target.scrollIntoViewIfNeeded();
  const point=await target.evaluate((group,selector)=>{
    const shape=group.querySelector(selector);
    if(!(shape instanceof SVGGeometryElement))return null;
    const ctm=shape.getScreenCTM();
    if(!ctm)return null;
    const inverse=ctm.inverse(),bbox=shape.getBBox();
    // Favor the middle where possible, then sample the actual fill.
    const fractions=[.5,.37,.63,.25,.75,.14,.86,.07,.93];
    for(const u of fractions)for(const v of fractions){
      const local=new DOMPoint(bbox.x+u*bbox.width,bbox.y+v*bbox.height);
      if(!shape.isPointInFill(local))continue;
      const screen=local.matrixTransform(ctm);
      const offsets=[[0,0],[-1.5,0],[1.5,0],[0,-1.5],[0,1.5]];
      if(offsets.every(([dx,dy])=>{
        const x=screen.x+dx,y=screen.y+dy;
        const sample=new DOMPoint(x,y).matrixTransform(inverse);
        return shape.isPointInFill(sample)&&document.elementFromPoint(x,y)===shape;
      }))return {x:screen.x,y:screen.y};
    }
    return null;
  },shapeSelector);
  assert(point,'expected a visible interior point on '+await target.getAttribute('aria-label'));
  await page.mouse.click(point.x,point.y);
}

// Hash only synthetic pixels, to check the wave does not advance under either
// OS reduced motion or the in-session motion toggle.
function waveFrame(before){
  const canvas=document.getElementById('wave');
  if(!canvas||canvas.width<20)return 0;
  const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
  let hash=0;
  for(let i=3;i<pixels.length;i+=4)hash=(Math.imul(hash,16777619)^pixels[i])|0;
  return before===undefined?hash:hash!==before;
}

let browser;
try{
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM??undefined,
    args:['--disable-dev-shm-usage'],
  });
  const page=await browser.newPage({viewport:{width:1440,height:990},reducedMotion:'reduce'});
  const errors=[], external=[], fontResponses=[];
  const origin='http://127.0.0.1:'+server.address().port;
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(!req.url().startsWith(origin+'/'))external.push(req.url());});
  page.on('response',response=>{
    if(response.url()===origin+'/fonts/space-grotesk-variable.woff2'){
      fontResponses.push({status:response.status(),mime:response.headers()['content-type']});
    }
  });
  await page.goto(origin);
  await page.getByRole('heading',{name:'Scan your disk.'}).waitFor();
  await page.waitForFunction(()=>{
    const canvas=document.getElementById('wave');
    return canvas.width>10 && canvas.height>10 &&
      canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((value,i)=>i%4===3&&value>0);
  });
  await page.evaluate(()=>document.fonts.ready.then(()=>null));
  const openingHeight=await page.locator('#hero').evaluate(el=>el.getBoundingClientRect().height);
  if(process.env.SCREENSHOT_DIR){
    await mkdir(process.env.SCREENSHOT_DIR,{recursive:true});
    await page.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-start.png',fullPage:true});
  }
  assert(await page.getByRole('button',{name:/Scan this (device|Mac)/}).isDisabled());
  const openingWave=await page.locator('#wave').elementHandle();
  await page.getByRole('button',{name:'Explore demo'}).click();
  await page.getByRole('heading',{name:'Disk map',exact:true}).waitFor();
  await page.locator('.orbit-svg .orbit-sector').first().waitFor();
  await page.waitForFunction(waveFrame);
  assert(await page.evaluate(canvas=>document.getElementById('wave')===canvas,openingWave),'a view transition reuses the same canvas');
  await openingWave.dispose();
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  if(process.env.SCREENSHOT_DIR){
    await page.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-demo.png',fullPage:true});
  }
  const field=await page.locator('#wave').evaluate(canvas=>{
    const {left,top,width,height}=canvas.getBoundingClientRect();
    const css=getComputedStyle(canvas);
    const w=canvas.width,h=canvas.height;
    const rgba=canvas.getContext('2d').getImageData(0,0,w,h).data;
    const portions=[0,0,0,0];
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      if(rgba[(y*w+x)*4+3]<28)continue;
      portions[0]+=Number(x<w*.17);
      portions[1]+=Number(x>=w*.83);
      portions[2]+=Number(y<h*.20);
      portions[3]+=Number(y>=h*.80);
    }
    return {fillsViewport:left===0&&top===0&&width===innerWidth&&height===innerHeight,
      position:css.position,events:css.pointerEvents,total:document.querySelectorAll('canvas').length,
      portions:portions.map(n=>n/(w*h))};
  });
  assert(field.fillsViewport&&field.position==='fixed'&&field.events==='none'&&field.total===1);
  assert(field.portions.every(p=>p>.004),'one visible cobalt field reaches left, right, top and bottom: '+field.portions);
  assert(await page.locator('.orbit-svg .orbit-arc-name').count()>7);
  assert(await page.locator('.orbit-svg .orbit-sector').count()>50);
  assert(await page.locator('.share-track').count()>4);
  const surfaces=await page.evaluate(async()=>{
    await document.fonts.ready;
    const desktop=getComputedStyle(document.body);
    const areas=['.sidebar','.panel','.chart-frame','.orbit-frame','.atlas-side'].map(selector=>{
      const css=getComputedStyle(document.querySelector(selector));
      return css.backgroundColor==='rgba(0, 0, 0, 0)'&&
        [css.borderTopWidth,css.borderRightWidth,css.borderBottomWidth,css.borderLeftWidth].every(value=>value==='0px');
    });
    const loadedFont=[...document.fonts].some(face=>face.family.replace(/["']/g,'')==='Space Grotesk'&&face.status==='loaded'&&face.weight==='300 700');
    return {background:desktop.backgroundColor,font:desktop.fontFamily,areas,loadedFont};
  });
  assert.equal(surfaces.background,'rgb(9, 10, 13)');
  assert.equal(surfaces.font.split(',')[0].replace(/["']/g,''),'Space Grotesk');
  assert(surfaces.loadedFont,'the bundled variable face must really load, not just be named in CSS');
  assert(fontResponses.some(r=>r.status===200&&r.mime==='font/woff2'));
  assert(surfaces.areas.every(Boolean),'the rail, plot and inspector must not have separate surfaces or framing');
  await page.getByText('Item details',{exact:true}).waitFor();
  assert(await page.locator('#hero').evaluate(el=>el.getBoundingClientRect().height) < openingHeight/2);
  const mapWidth=await page.locator('.chart-frame').evaluate(el=>el.getBoundingClientRect().width);
  const paneWidth=await page.locator('.atlas-region').evaluate(el=>el.getBoundingClientRect().width);
  assert(mapWidth/paneWidth > .63,'the map is the primary pane');
  assert.equal(await page.getByRole('button',{name:'Choose folder'}).isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'Motion off'}).isDisabled(),true);
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const reducedStill=await page.evaluate(waveFrame);
  await page.waitForTimeout(160);
  assert.equal(await page.evaluate(waveFrame),reducedStill,'OS reduced motion keeps the dither static');
  const arc=page.locator('.orbit-svg').getByRole('button',{name:/^Projects,/}).first();
  await arc.focus();
  await page.keyboard.press('ArrowDown');
  assert(await page.evaluate(()=>document.activeElement.classList.contains('orbit-sector')&&document.activeElement.getAttribute('tabindex')==='-1'));
  await page.keyboard.press('ArrowUp');
  assert(await page.evaluate(()=>document.activeElement.getAttribute('aria-label').startsWith('Projects,')));
  await clickPaintedShape(page,arc,'.orbit-shape');
  const crumbs=page.getByRole('navigation',{name:'Folder path'});
  const projects=crumbs.getByRole('button',{name:'Projects',exact:true});
  assert.equal(await projects.getAttribute('aria-current'),'location');
  assert.equal(await page.locator('.orbit-svg').evaluate(svg=>getComputedStyle(svg).animationName),'none');
  const nested=page.locator('.orbit-svg').getByRole('button',{name:/^Composites,/}).first();
  await clickPaintedShape(page,nested,'.orbit-shape');
  assert.equal(await crumbs.getByRole('button',{name:'Composites',exact:true}).getAttribute('aria-current'),'location');
  assert.equal(await page.locator('.orbit-morph-ghost').count(),0,'repeated clicks with reduced motion are immediate');
  await clickPaintedShape(page,page.getByRole('button',{name:'Go up one folder'}),'.orbit-disc');
  assert.equal(await projects.getAttribute('aria-current'),'location');
  const before=await page.locator('.orbit-sector').count();
  await page.getByRole('button',{name:'Fewer rings',exact:true}).click();
  await page.getByText('4 rings',{exact:true}).waitFor();
  assert(await page.locator('.orbit-sector').count()<=before);
  await page.getByRole('button',{name:'More rings',exact:true}).click();
  await page.getByText('5 rings',{exact:true}).waitFor();
  await clickPaintedShape(page,page.getByRole('button',{name:'Go up one folder'}),'.orbit-disc');
  assert.equal(await crumbs.getByRole('button',{name:'Demo disk',exact:true}).getAttribute('aria-current'),'location');
  for(const [mode,selector] of [['Treemap','.treemap .tile'],['Icicle','.treemap .tile'],['Bars','.bars-chart .chartbar'],['Table','.long-list .row']]){
    await page.getByRole('button',{name:mode,exact:true}).click();
    await page.locator(selector).first().waitFor();
  }
  await page.getByRole('button',{name:/Find a file or folder/}).click();
  await page.locator('.row .filename strong').first().waitFor();
  const legibility=await page.evaluate(async()=>{
    const [{measureQuietZones},{waveGrid,quietWaveMask}]=await Promise.all([
      import(new URL('/wave-layout.mjs',location.href).href),import(new URL('/wave.mjs',location.href).href),
    ]);
    const grid=waveGrid(innerWidth,innerHeight),mask=quietWaveMask(grid,measureQuietZones());
    const row=document.querySelector('.row'),bounds=row.getBoundingClientRect();
    const name=row.querySelector('.filename strong'),range=document.createRange();
    range.selectNodeContents(name);
    const ink=range.getBoundingClientRect(),y=(ink.top+ink.bottom)/2;
    const at=x=>mask[Math.floor(y/grid.height*grid.h)*grid.w+Math.floor(x/grid.width*grid.w)];
    return {label:at((ink.left+ink.right)/2),blank:at((bounds.left+bounds.right)/2)};
  });
  assert(legibility.label<.52&&legibility.blank>.90,'text is legible but its entire row must not be shaded: '+JSON.stringify(legibility));
  if(process.env.SCREENSHOT_DIR){
    await page.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-search.png',fullPage:true});
  }
  await page.getByRole('searchbox').fill('composites');
  await page.getByRole('button',{name:/^Composites/}).waitFor();
  await page.getByRole('searchbox').fill('studio-sequence');
  await page.getByRole('button',{name:/studio-sequence\.mov/}).click();
  await page.getByRole('button',{name:'Add to review'}).click();
  await page.getByRole('navigation',{name:'Views'}).getByRole('button',{name:/Review list/}).click();
  assert((await page.locator('#view-body').innerText()).includes('1 staged'));
  await page.getByRole('navigation',{name:'Views'}).getByRole('button',{name:/Possible copies/}).click();
  assert((await page.locator('#view-body').innerText()).includes('2 candidates'));
  await page.getByRole('navigation',{name:'Views'}).getByRole('button',{name:/File age/}).click();
  assert.equal(await page.locator('.age-band').count(),4);
  await page.getByRole('navigation',{name:'Views'}).getByRole('button',{name:/Tailscale mounts/}).click();
  assert.equal(await page.getByRole('button',{name:'Add mounted folder'}).isDisabled(),true);
  await page.setViewportSize({width:780,height:760});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  assert.deepEqual(external,[]);

  const animated=await browser.newPage({viewport:{width:1440,height:990},reducedMotion:'no-preference'});
  const animationErrors=[];
  animated.on('pageerror',error=>animationErrors.push(error.message));
  // A paused browser clock lets us inspect actual painted paths before the
  // tween, during it, and after it, without depending on runner speed.
  await animated.clock.install({time:new Date('2026-12-01T10:00:00Z')});
  await animated.clock.pauseAt(new Date('2026-12-01T10:05:00Z'));
  await animated.goto(origin+'/?demo=1');
  await animated.evaluate(()=>document.fonts.ready.then(()=>null));
  const scope=animated.getByRole('navigation',{name:'Folder path'});
  const graph=animated.locator('.orbit-svg');
  const anchor=graph.locator('[data-morph-anchor]');
  const ghost=graph.locator('.orbit-morph-ghost');
  const entered=graph.getByRole('button',{name:/^Projects,/}).first();
  const enteredShape=entered.locator('.orbit-shape');
  const originalPath=await enteredShape.getAttribute('d'), originalFill=await enteredShape.getAttribute('fill');
  await clickPaintedShape(animated,entered,'.orbit-shape',{instant:true});
  assert.equal(await scope.getByRole('button',{name:'Projects',exact:true}).getAttribute('aria-current'),'location');
  assert.equal(await graph.locator('.orbit-primary').evaluate(g=>Number(getComputedStyle(g).opacity)),0);
  assert.equal(await anchor.getAttribute('d'),originalPath,'the first frame is still the clicked wedge');
  assert.equal(await anchor.getAttribute('fill'),originalFill);
  assert.equal(await ghost.getAttribute('aria-hidden'),'true');
  assert.equal(await animated.locator('.orbit-dashed').evaluate(guide=>getComputedStyle(guide).animationName),'orbit-guide-in');
  assert(await animated.evaluate(()=>document.activeElement.getAttribute('aria-current')==='location'));
  const plot=await graph.elementHandle();
  await animated.clock.runFor(240);
  assert.notEqual(await anchor.getAttribute('d'),originalPath,'the wedge must expand, not just fade the plot');
  const midChildOpacity=await graph.locator('.orbit-primary').evaluate(g=>Number(getComputedStyle(g).opacity));
  assert(midChildOpacity>0&&midChildOpacity<1,'children are visible during the actual morph');
  const child=graph.getByRole('button',{name:/^Composites,/}).first();
  const midChildPath=await child.locator('.orbit-shape').getAttribute('d');
  if(process.env.SCREENSHOT_DIR){
    await animated.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-orbit-midpoint.png'});
  }
  await animated.clock.runFor(550);
  assert.equal(await ghost.count(),0);
  assert.notEqual(await child.locator('.orbit-shape').getAttribute('d'),midChildPath,'child geometry settles at its true layout');
  assert.equal(await graph.locator('.orbit-primary').evaluate(g=>Number(getComputedStyle(g).opacity)),1);
  assert(await animated.evaluate(node=>document.querySelector('.orbit-svg')===node,plot),'the animation must not remount the plot per frame');
  await plot.dispose();
  const settledHover=await graph.evaluate(svg=>svg.querySelector('.orbit-sector[role=button]:hover title')?.textContent.split(' · ')[0]??null);
  if(settledHover)assert.equal(await animated.locator('.orbit-readout strong').textContent(),settledHover);
  await animated.mouse.move(380,120);
  if(process.env.SCREENSHOT_DIR){
    await animated.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-orbit-open.png'});
  }

  await clickPaintedShape(animated,animated.getByRole('button',{name:'Go up one folder'}),'.orbit-disc',{instant:true});
  assert.equal(await animated.locator('.orbit-dashed').evaluate(guide=>getComputedStyle(guide).animationName),'orbit-guide-out');
  await entered.focus();
  await animated.keyboard.press('Enter');
  assert.equal(await ghost.count(),1,'keyboard opening also morphs');
  await animated.clock.runFor(256);
  const movingChildPath=await child.locator('.orbit-shape').getAttribute('d');
  await clickPaintedShape(animated,child,'.orbit-shape',{instant:true});
  assert.equal(await scope.getByRole('button',{name:'Composites',exact:true}).getAttribute('aria-current'),'location');
  assert.equal(await ghost.count(),1,'a second visible wedge replaces the in-flight morph');
  assert.equal(await anchor.getAttribute('d'),movingChildPath,'the second opening starts from the actual moving wedge');
  await scope.getByRole('button',{name:'Projects',exact:true}).focus();
  await animated.keyboard.press('Enter');
  assert.equal(await ghost.count(),0,'going back cancels the old animation');
  await animated.clock.runFor(550);
  assert.equal(await scope.getByRole('button',{name:'Projects',exact:true}).getAttribute('aria-current'),'location');

  await child.focus();
  await animated.keyboard.press('Enter');
  assert.equal(await ghost.count(),1);
  await animated.setViewportSize({width:900,height:830});
  await animated.clock.runFor(70);
  assert.equal(await ghost.count(),0,'resize settles the plot without replay');
  assert.equal(await scope.getByRole('button',{name:'Composites',exact:true}).getAttribute('aria-current'),'location');
  assert(await animated.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await scope.getByRole('button',{name:'Projects',exact:true}).focus();
  await animated.keyboard.press('Enter');
  await child.focus();
  await animated.keyboard.press('Enter');
  assert.equal(await ghost.count(),1);
  await animated.getByRole('button',{name:'Motion on'}).focus();
  await animated.keyboard.press('Enter');
  assert.equal(await ghost.count(),0,'opting out mid-transition settles immediately');
  await scope.getByRole('button',{name:'Projects',exact:true}).focus();
  await animated.keyboard.press('Enter');
  await child.focus();
  await animated.keyboard.press('Enter');
  assert.equal(await ghost.count(),0);
  assert.equal(await graph.evaluate(svg=>getComputedStyle(svg).animationName),'none');
  await animated.getByRole('button',{name:'Motion off'}).focus();
  await animated.keyboard.press('Enter');
  await animated.clock.runFor(550);
  assert.equal(await ghost.count(),0,'turning motion back on must not replay a past opening');
  assert.deepEqual(animationErrors,[]);
  await animated.close();

  const customize=await browser.newPage({viewport:{width:780,height:760},reducedMotion:'reduce'});
  await customize.goto(origin+'/?demo=1');
  const settings=customize.getByRole('button',{name:'Settings',exact:true});
  await settings.focus();
  await customize.keyboard.press('Enter');
  const dialog=customize.getByRole('dialog',{name:'Settings',exact:true});
  await dialog.waitFor();
  await customize.keyboard.press('Tab');
  assert(await customize.evaluate(()=>document.querySelector('#settings-dialog').contains(document.activeElement)));
  if(process.env.SCREENSHOT_DIR)await customize.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-settings.png'});
  await dialog.getByText('Violet',{exact:true}).click();
  assert(await dialog.getByRole('radio',{name:'Violet',exact:true}).isChecked());
  assert.equal(await customize.locator('.orbit-svg .orbit-shape').first().getAttribute('fill'),'#7045c4');
  await dialog.getByLabel(/Background texture/).selectOption('soft');
  assert.equal(await customize.locator('#wave').evaluate(node=>getComputedStyle(node).opacity),'0.54');
  await dialog.getByLabel(/Background texture/).selectOption('flat');
  assert.equal(await customize.locator('#wave').isVisible(),false);
  await dialog.getByLabel(/Motion/).selectOption('paused');
  await dialog.getByLabel(/Visualization/).selectOption('Bars');
  await dialog.getByLabel(/Size display/).selectOption('logical');
  await customize.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert(await customize.evaluate(()=>document.activeElement.id==='settings-open'));
  await customize.reload();
  await customize.locator('.bars-chart').waitFor();
  assert.equal(await customize.getByRole('button',{name:'Logical',exact:true}).getAttribute('aria-pressed'),'true');
  assert.equal(await customize.locator('#wave').isVisible(),false);
  assert.equal(await customize.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--blue').trim().toLowerCase()),'#7045c4');
  assert(await customize.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await settings.click();
  assert.equal(await dialog.getByLabel(/Motion/).inputValue(),'paused');
  const saved=await customize.evaluate(key=>JSON.parse(localStorage.getItem(key)),PREF_KEY);
  assert.deepEqual(saved,{accent:'violet',texture:'flat',motion:'paused',map:'Bars',metric:'logical',customAccent:null});
  await dialog.getByRole('button',{name:'Reset to defaults',exact:true}).click();
  assert(await dialog.getByRole('radio',{name:'Cobalt',exact:true}).isChecked());
  await dialog.getByRole('button',{name:'Done',exact:true}).click();
  await customize.locator('.orbit-svg').waitFor();
  assert(await customize.locator('#wave').isVisible());
  assert(await customize.getByRole('button',{name:'Motion off'}).isDisabled(),'system reduced motion still wins after reset');
  await customize.close();

  const picker=await browser.newPage({viewport:{width:420,height:760},reducedMotion:'reduce'});
  await picker.addInitScript(()=>Object.defineProperty(window,'EyeDropper',{value:undefined,configurable:true}));
  await picker.goto(origin+'/?demo=1');
  await picker.getByRole('button',{name:'Settings',exact:true}).click();
  const pickerDialog=picker.getByRole('dialog',{name:'Settings',exact:true});
  await pickerDialog.getByText('Custom',{exact:true}).click();
  const hex=pickerDialog.getByRole('textbox',{name:'Hex',exact:true});
  const hue=pickerDialog.getByRole('spinbutton',{name:'HSV hue'});
  const value=pickerDialog.getByRole('spinbutton',{name:'HSV value'});
  const nativeColor=pickerDialog.getByLabel('System color picker');
  const red=pickerDialog.getByRole('spinbutton',{name:'RGB red'});
  const wheel=pickerDialog.getByRole('slider',{name:'Hue wheel',exact:true});
  assert(await pickerDialog.getByRole('button',{name:'Eyedropper',exact:true}).isDisabled());
  assert(await pickerDialog.getByText(/Screen eyedropper unavailable here/).isVisible());
  assert(await nativeColor.isVisible());
  assert.equal(await hex.inputValue(),'#2561FB');
  await hex.fill('#FFFF');
  assert.equal(await hex.getAttribute('aria-invalid'),'true');
  assert(await pickerDialog.getByText(/Enter six hex digits/).isVisible());
  await hex.fill('#000000');
  await hex.press('Enter');
  assert(await pickerDialog.isVisible(),'editing hex must not submit the Settings dialog');
  assert.equal(await value.inputValue(),'0');
  await red.fill('256');
  assert.equal(await red.getAttribute('aria-invalid'),'true');
  assert.equal(await hex.inputValue(),'#000000');
  await red.fill('255');
  assert.equal(await hex.inputValue(),'#FF0000');
  await wheel.press('ArrowRight');
  assert.equal(await hue.inputValue(),'1');
  assert.equal(await hex.inputValue(),'#FF0400');
  const box=await wheel.boundingBox();
  await wheel.click({position:{x:box.width/2,y:box.height-7}});
  assert.equal(await hex.inputValue(),'#00FFFF');
  assert.equal(await hue.inputValue(),'180');
  await value.fill('50');
  assert.equal(await hex.inputValue(),'#008080');
  await nativeColor.fill('#ffffff');
  assert.equal(await hex.inputValue(),'#FFFFFF');
  await picker.waitForFunction(()=>getComputedStyle(document.documentElement).getPropertyValue('--primary-ink').trim()==='#000000');
  assert(await picker.evaluate(()=>document.querySelector('#settings-dialog').scrollWidth<=document.querySelector('#settings-dialog').clientWidth));
  if(process.env.SCREENSHOT_DIR)await picker.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-custom-accent.png'});
  await hex.fill('#FAKE');
  await pickerDialog.getByRole('button',{name:'Done',exact:true}).click();
  await pickerDialog.waitFor({state:'hidden'});
  await picker.reload();
  await picker.getByRole('button',{name:'Settings',exact:true}).click();
  assert(await pickerDialog.getByRole('radio',{name:'Custom',exact:true}).isChecked());
  assert.equal(await hex.inputValue(),'#FFFFFF');
  await pickerDialog.getByText('Teal',{exact:true}).click();
  await pickerDialog.getByText('Custom',{exact:true}).click();
  assert.equal(await hex.inputValue(),'#FFFFFF');
  await pickerDialog.getByRole('button',{name:'Reset to defaults',exact:true}).click();
  assert(await pickerDialog.getByRole('radio',{name:'Cobalt',exact:true}).isChecked());
  assert.equal(await hex.isVisible(),false);
  assert.equal(await picker.evaluate(key=>JSON.parse(localStorage.getItem(key)).customAccent,PREF_KEY),null);
  await picker.close();

  const sampled=await browser.newPage({reducedMotion:'reduce'});
  await sampled.addInitScript(()=>{
    globalThis.sampleMode='ok';
    globalThis.sampleCalls=0;
    globalThis.EyeDropper=class {
      async open({signal}){
        if(!signal)throw new Error('expected an abort signal');
        globalThis.sampleCalls++;
        if(globalThis.sampleMode==='cancel')throw new DOMException('Cancelled','AbortError');
        if(globalThis.sampleMode==='error')throw new DOMException('Unavailable','NotAllowedError');
        return {sRGBHex:'#416a7b'};
      }
    };
  });
  await sampled.goto(origin+'/?demo=1');
  await sampled.getByRole('button',{name:'Settings',exact:true}).click();
  const sampleDialog=sampled.getByRole('dialog',{name:'Settings',exact:true});
  await sampleDialog.getByText('Custom',{exact:true}).click();
  const drop=sampleDialog.getByRole('button',{name:'Eyedropper',exact:true});
  assert(await drop.isEnabled());
  assert.equal(await sampled.evaluate(()=>sampleCalls),0);
  await drop.click();
  const sampleHex=sampleDialog.getByRole('textbox',{name:'Hex',exact:true});
  assert.equal(await sampleHex.inputValue(),'#416A7B');
  await sampled.evaluate(()=>{sampleMode='cancel';});
  await drop.click();
  assert.equal(await sampleHex.inputValue(),'#416A7B');
  await sampled.evaluate(()=>{sampleMode='error';});
  await drop.click();
  await sampleDialog.getByText(/could not open the eyedropper/).waitFor();
  assert.equal(await sampleHex.inputValue(),'#416A7B');
  assert.equal(await sampled.evaluate(()=>sampleCalls),3);
  await sampled.close();

  // Exercise the actual frontend launch/cancel/mount states with synthetic IPC.
  const native=await browser.newPage();
  await native.addInitScript(payload=>{
    let phase='idle', startup=false;
    globalThis.calls=[];
    globalThis.__TAURI__={core:{invoke:async (command,args)=>{
      globalThis.calls.push({command,args});
      switch(command){
        case 'scan_this_device': startup=true;phase='ready';return;
        case 'choose_scan_root': startup=false;phase='running';return;
        case 'restore_last_scan': return null;
        case 'cancel_scan': phase='stopped';return;
        case 'scan_status':
          if(phase==='stopped'){phase='idle';return {phase:'stopped',completion:'cancelled'};}
          if(phase==='running')return {phase,visited:64,cancelling:false};
          if(phase==='ready'){
            phase='idle';
            if(startup){
              const rollup={entries:3400,allocated:9437184,logical:8980000};
              const nodes=payload.nodes.map((node,id)=>id===0?{...node,rollup,allocated:node.allocated+rollup.allocated,logical:node.logical+rollup.logical}:node);
              return {phase:'ready',snapshot:{...payload,root:'/',scope:'device',startup_data:true,examined:3430,unindexed:rollup.entries,nodes}};
            }
            return {phase:'ready',snapshot:payload};
          }
          return {phase};
        case 'list_mounts': return [{id:7,label:'Lab share'}];
        case 'scan_mount': startup=false;phase='ready';return;
        case 'forget_mount': return;
        default: throw new Error('Unknown IPC: '+command);
      }
    }}};
  },sampleSnapshot());
  await native.goto(origin);
  await native.waitForFunction(waveFrame);
  await native.getByRole('button',{name:'Motion on'}).click();
  await native.getByRole('button',{name:'Motion off'}).waitFor();
  // Wait through the toggle repaint before comparing the settled image.
  await native.waitForTimeout(120);
  const motionStill=await native.evaluate(waveFrame);
  await native.waitForTimeout(160);
  assert.equal(await native.evaluate(waveFrame),motionStill,'the toggle also pauses decorative motion');
  await native.getByRole('button',{name:'Motion off'}).click();
  // Test a change in the painted pixels, not just the button label.
  await native.waitForFunction(waveFrame,motionStill);
  await native.getByRole('button',{name:/Scan this (device|Mac)/}).click();
  await native.getByRole('heading',{name:'Startup disk'}).waitFor();
  await native.getByText(/Startup system and Mac Data volume/).waitFor();
  await native.getByText('Unindexed entries',{exact:true}).first().waitFor();
  assert(await native.evaluate(()=>calls.filter(item=>item.command==='scan_this_device').every(item=>!Object.hasOwn(item.args,'path'))));
  assert(await native.evaluate(()=>!calls.some(item=>item.command==='choose_scan_root')));
  await native.getByRole('navigation',{name:'Views'}).getByRole('button',{name:/Largest files/}).click();
  await native.getByText(/not indexed by name/).waitFor();
  await native.getByRole('button',{name:'Choose folder'}).click();
  await native.getByText('64 entries examined').waitFor();
  await native.getByRole('button',{name:'Cancel scan'}).click();
  await native.getByText('Scan cancelled',{exact:true}).waitFor();
  assert(await native.getByRole('heading',{name:'Startup disk'}).isVisible(), 'a cancelled picker scan leaves the earlier map in view');
  await native.getByRole('navigation',{name:'Views'}).getByRole('button',{name:/Tailscale mounts/}).click();
  await native.getByRole('button',{name:'Scan Lab share'}).click();
  await native.getByRole('heading',{name:'Disk map',exact:true}).waitFor();
  assert(await native.evaluate(()=>calls.some(item=>item.command==='scan_mount'&&item.args.id===7)));
  assert(await native.evaluate(()=>calls.filter(item=>item.command==='choose_scan_root').every(item=>!Object.hasOwn(item.args,'path'))));
  assert((await native.getByText('Demo data',{exact:true}).count())===0);
  if(await native.evaluate(()=>!/Mac/.test(navigator.platform||navigator.userAgent))){
    assert.equal(await native.getByRole('button',{name:'Scan Home'}).count(),0);
  }
  // Native storage is simulated outside the page. Reload must not initiate a
  // scan or persist paths or mount labels in the webview's own storage.
  const mounts=await browser.newPage({viewport:{width:780,height:760},reducedMotion:'reduce'});
  const requests=[];
  const savedFolders=[];
  let broken=false,denied=false,failedHistory=false,phase='idle';
  await mounts.exposeFunction('invokeFixture',async(command,args)=>{
    requests.push({command,args});
    switch(command){
      case 'restore_last_scan': return null;
      case 'list_mounts':
        if(broken)throw new Error('Invalid local mount list');
        return savedFolders;
      case 'choose_scan_root':
        assert.deepEqual(args,{asMount:true});
        savedFolders.splice(0,savedFolders.length,{id:42,label:'Lab <share>'});
        phase='ready';return;
      case 'scan_mount':
        assert.deepEqual(args,{id:42});
        phase='error';return;
      case 'scan_status':
        if(phase==='error')return {phase,message:'Share changed. Use Add mounted folder to reselect it.'};
        return {phase,snapshot:sampleSnapshot()};
      case 'forget_mount':
        assert.deepEqual(args,{id:42});
        if(denied)throw new Error('Could not update saved mounts');
        savedFolders.splice(0);
        return {rescan_cleared:true,history_clear_failed:failedHistory};
      default:throw new Error('Unexpected bookmark IPC: '+command);
    }
  });
  await mounts.addInitScript(()=>{
    globalThis.__TAURI__={core:{invoke:(name,args)=>globalThis.invokeFixture(name,args)}};
  });
  const showMounts=()=>mounts.getByRole('button',{name:'Tailscale mounts'}).click();
  const pick=mounts.getByRole('button',{name:'Add mounted folder'});
  const scanShare=mounts.getByRole('button',{name:'Scan Lab <share>'});
  const forget=mounts.getByRole('button',{name:'Forget Lab <share>'});
  await mounts.goto(origin);
  await showMounts();await pick.click();
  await mounts.getByRole('heading',{name:'Disk map',exact:true}).waitFor();
  requests.length=0;
  await mounts.reload();
  await showMounts();await scanShare.waitFor();
  assert.deepEqual(requests.map(r=>r.command),['restore_last_scan','list_mounts']);
  assert.equal(await mounts.evaluate(()=>JSON.stringify(localStorage).includes('Lab <share>')),false);
  assert.equal(await mounts.locator('#view-body share').count(),0);
  await scanShare.click();
  await mounts.getByText(/Share changed/).waitFor();
  assert.equal(savedFolders.length,1);
  await pick.click();
  await mounts.getByRole('heading',{name:'Disk map',exact:true}).waitFor();
  await showMounts();await forget.waitFor();
  assert.equal(await scanShare.count(),1);
  denied=true;await forget.click();
  await mounts.getByText('Could not forget mount',{exact:true}).waitFor();
  assert.equal(await scanShare.count(),1);
  denied=false;failedHistory=true;await forget.click();
  await mounts.getByText('No mounts added',{exact:true}).waitFor();
  await mounts.getByText('Bookmark removed',{exact:true}).waitFor();
  await mounts.getByText(/could not confirm removal of the saved scan/).waitFor();
  assert.equal(await mounts.locator('#rescan').isVisible(),false);
  await mounts.reload();await showMounts();
  await mounts.getByText('No mounts added',{exact:true}).waitFor();
  assert.equal(savedFolders.length,0);
  broken=true;await mounts.reload();await showMounts();
  await mounts.getByRole('alert').filter({hasText:'Invalid local mount list'}).waitFor();
  assert.equal(await pick.count(),0);
  assert(await mounts.getByRole('button',{name:'Choose folder'}).isEnabled());
  await mounts.close();

  // Relaunch through the real UI. The external fixture stands in for the
  // native cache; it survives page reloads without using webview storage.
  const history=await browser.newPage({reducedMotion:'reduce'});
  const historyCalls=[];
  const savedSnapshot=(file)=> {
    const fixture=sampleSnapshot(1760000000);
    fixture.nodes[fixture.nodes.findIndex(node=>node.kind==='file')].name=file;
    return {...fixture,root:'/',scope:'device'};
  };
  let stored=null,pending=null,rescanOutcome='error';
  await history.exposeFunction('invokeHistoryFixture',async(command,args)=>{
    historyCalls.push(command);
    switch(command){
      case 'restore_last_scan': return stored;
      case 'clear_saved_scan': stored=null;return;
      case 'list_mounts': return [];
      case 'scan_this_device': pending={phase:'ready',snapshot:savedSnapshot('original-cache-fixture.mov')};return;
      case 'rescan_root':
        assert.equal(Object.keys(args??{}).length,0,'a cached rescan never sends a path over IPC');
        if(rescanOutcome==='error')pending={phase:'error',message:'The source is unavailable'};
        else if(rescanOutcome==='cancel')pending={phase:'running',visited:17,cancelling:false};
        else pending={phase:'ready',snapshot:savedSnapshot('fresh-cache-fixture.mov')};
        return;
      case 'choose_scan_root':
        assert.deepEqual(args,{asMount:false});
        pending={phase:'picker_closed'};return;
      case 'cancel_scan': pending={phase:'stopped',completion:'cancelled'};return;
      case 'scan_status':
        if(!pending)return {phase:'idle'};
        if(pending.phase==='running')return pending;
        {
          const result=pending;pending=null;
          if(result.phase==='ready')stored={snapshot:result.snapshot,requires_picker:false};
          return result;
        }
      default:throw new Error('Unexpected history IPC: '+command);
    }
  });
  await history.addInitScript(()=>{
    globalThis.__TAURI__={core:{invoke:(name,args)=>globalThis.invokeHistoryFixture(name,args)}};
  });
  await history.goto(origin);
  await history.getByRole('button',{name:/Scan this (device|Mac)/}).click();
  await history.getByRole('heading',{name:'Startup disk'}).waitFor();
  await history.waitForFunction(()=>document.getElementById('status-title').textContent==='Scan complete');
  historyCalls.length=0;
  await history.reload();
  await history.getByText('Previous scan',{exact:true}).waitFor();
  assert.deepEqual(historyCalls,['restore_last_scan'],'opening the cached map does not rescan or list mounts');
  await history.getByRole('navigation',{name:'Views'}).getByRole('button',{name:/Largest files/}).click();
  await history.getByRole('button',{name:/original-cache-fixture/}).click();
  assert.equal(await history.getByRole('button',{name:'Add to review',exact:true}).count(),0);
  assert.equal(await history.evaluate(()=>JSON.stringify(localStorage).includes('original-cache-fixture')),false);
  const rescanCached=history.getByRole('button',{name:'Rescan startup disk',exact:true});
  await rescanCached.click();
  await history.getByText('The source is unavailable',{exact:true}).waitFor();
  assert(await history.getByText('Previous scan',{exact:true}).isVisible());
  assert(stored.snapshot.nodes.some(node=>node.name==='original-cache-fixture.mov'));
  rescanOutcome='cancel';
  await rescanCached.click();
  await history.getByText('17 entries examined',{exact:true}).waitFor();
  await history.getByRole('button',{name:'Cancel scan',exact:true}).click();
  await history.getByText('Scan cancelled',{exact:true}).waitFor();
  assert(await history.getByText('Previous scan',{exact:true}).isVisible());

  rescanOutcome='ok';
  await rescanCached.click();
  await history.waitForFunction(()=>document.getElementById('status-title').textContent==='Scan complete');
  assert(stored.snapshot.nodes.some(node=>node.name==='fresh-cache-fixture.mov'));
  await history.reload();
  await history.getByText('Previous scan',{exact:true}).waitFor();
  await history.getByRole('navigation',{name:'Views'}).getByRole('button',{name:/Largest files/}).click();
  await history.getByRole('button',{name:/fresh-cache-fixture/}).waitFor();

  stored={snapshot:{...stored.snapshot,scope:'folder',root:'/Disposable fixture'},requires_picker:true};
  await history.reload();
  await history.getByRole('button',{name:'Rescan folder…',exact:true}).click();
  await history.getByText('Previous scan · Scan complete',{exact:true}).waitFor();
  assert(historyCalls.includes('choose_scan_root'),'a one-time folder always goes through the picker again');
  await history.getByRole('button',{name:'Settings',exact:true}).click();
  await history.getByRole('button',{name:'Clear saved scan',exact:true}).click();
  await history.getByText('Saved scan cleared. Your files were not changed.',{exact:true}).waitFor();
  assert.equal(stored,null);
  historyCalls.length=0;
  await history.reload();
  await history.getByRole('heading',{name:'Scan your disk.'}).waitFor();
  assert.deepEqual(historyCalls,['restore_last_scan']);
  await history.close();

  const mac=await browser.newPage({reducedMotion:'reduce'});
  await mac.addInitScript(payload=>{
    Object.defineProperty(navigator,'platform',{get:()=> 'MacIntel'});
    let scope='device',ready=false;
    globalThis.calls=[];
    globalThis.__TAURI__={core:{invoke:async (command,args)=>{
      globalThis.calls.push({command,args});
      switch(command){
        case 'scan_this_device': scope='device';ready=true;return;
        case 'scan_home': scope='home';ready=true;return;
        case 'restore_last_scan': return null;
        case 'rescan_root': ready=true;return;
        case 'list_mounts': return [];
        case 'scan_status': {
          if(!ready)return {phase:'idle'};
          ready=false;
          const sample=payload.nodes[0];
          const homeRoot='/Users/atlas-fixture';
          const entry=(name,parent,kind,bytes,anchor)=>({...sample,name,parent,kind,logical:bytes,allocated:bytes,anchor});
          const nodes=scope==='home'
            ? [entry('Home',null,'folder',17),entry('project',0,'file',17)]
            : [entry('/',null,'folder',21),entry('Mac Data',0,'folder',4),entry('Home',0,'folder',17,homeRoot),entry('project',2,'file',17)];
          const snapshot={...payload,root:scope==='home'?homeRoot:'/',scope,startup_data:scope==='device',nodes,files:1,folders:nodes.length-1,
            completion:'partial',examined:5,skipped:2,errors:0,
            mac_privacy:{home_in_scope:true,home_node:scope==='home'?0:2,excluded:2},
            warnings:[{node:scope==='home'?0:2,reason:'Protected location left unopened by the automatic scan'}]};
          return {phase:'ready',snapshot};
        }
        default: throw new Error('Unexpected macOS fixture IPC: '+command);
      }
    }}};
  },sampleSnapshot());
  await mac.goto(origin);
  await mac.getByText(/Protected folders and other users are skipped/).waitFor();
  const inset=await mac.locator('#titlebar-brand').evaluate(brand=>brand.getBoundingClientRect().left);
  assert(inset>=90,'leave space for macOS native chrome');
  assert.deepEqual(await mac.evaluate(()=>[...document.querySelectorAll('[data-tauri-drag-region]')].map(n=>n.id)),['titlebar-brand','titlebar-drag']);
  await mac.getByRole('button',{name:'Scan this Mac',exact:true}).click();
  await mac.getByRole('heading',{name:'Startup disk',exact:true}).waitFor();
  await mac.getByText(/Mac Data volume plus your Home/).waitFor();
  await mac.getByText('Limited scan',{exact:true}).waitFor();
  const details=mac.getByRole('button',{name:'Details',exact:true});
  await details.click();
  await mac.getByText(/Protected location left unopened/).waitFor();
  await mac.getByRole('button',{name:'Dismiss details',exact:true}).click();
  assert.equal(await mac.locator('#errors').isVisible(),false);
  assert.equal(await details.getAttribute('aria-expanded'),'false');
  assert(await mac.evaluate(()=>document.activeElement.id==='errors-toggle'));
  assert(await mac.getByText('Limited scan',{exact:true}).isVisible());
  await details.click();
  assert.equal(await details.getAttribute('aria-expanded'),'true');
  await mac.getByText(/Protected location left unopened/).waitFor();
  await mac.getByRole('button',{name:'Show Home in map',exact:true}).click();
  const macCrumbs=mac.getByRole('navigation',{name:'Folder path'});
  assert.equal(await macCrumbs.getByRole('button',{name:'Home',exact:true}).getAttribute('aria-current'),'location');
  assert.equal(await mac.evaluate(()=>calls.filter(item=>item.command.startsWith('scan_')&&item.command!=='scan_status').length),1,'Home jump uses the indexed node, not a second scan');
  await mac.getByRole('button',{name:'Scan Home',exact:true}).click();
  await mac.getByRole('heading',{name:'Home',exact:true}).waitFor();
  await mac.getByText(/Your current macOS Home only/).waitFor();
  assert.equal(await mac.getByRole('button',{name:'Show Home in map',exact:true}).count(),0);
  await mac.getByRole('button',{name:'Rescan Home',exact:true}).click();
  await mac.getByRole('heading',{name:'Home',exact:true}).waitFor();
  const macCalls=await mac.evaluate(()=>calls.filter(item=>['scan_this_device','scan_home','rescan_root','choose_scan_root'].includes(item.command)));
  assert.deepEqual(macCalls.map(call=>call.command),['scan_this_device','scan_home','rescan_root']);
  assert(macCalls.every(call=>!Object.hasOwn(call.args,'path')),'no quick-scan path comes from the frontend');
  await mac.setViewportSize({width:780,height:760});
  assert(await mac.getByRole('button',{name:'Settings',exact:true}).isVisible());
  assert(await mac.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await native.locator('[data-tauri-drag-region]').count(),await native.evaluate(()=>/Mac/.test(navigator.platform||navigator.userAgent)?2:0));
  assert.equal(await mac.locator('body.android-layout').count(),0,'native desktop does not get Android chrome');
  assert.equal(await mac.locator('#storage-overview').isVisible(),false,'Android readout is hidden on native desktop');
  assert.equal(await page.locator('#storage-overview').isVisible(),false,'Android readout is hidden in the browser demo');
  const android=await browser.newPage({viewport:{width:860,height:810},reducedMotion:'reduce'});
  await android.addInitScript(()=>{
    const entry=(name,parent,kind,logical,size_unknown=false)=>({
      name,parent,kind,logical,allocated:null,modified:null,hard_link_alias:false,incomplete:size_unknown,size_unknown,
    });
    const nodes=[
      {...entry('Android fixture',null,'folder',16),incomplete:true},
      entry('known.bin',0,'file',16),
      entry('empty.bin',0,'file',0),
      entry('unreported.bin',0,'file',0,true),
    ];
    const snapshot={root:'Android fixture',scope:'folder',completion:'partial',generated:1,examined:4,
      errors:0,skipped:0,files:3,folders:1,unindexed:0,unknown_size:1,logical_only:true,warnings:[]};
    let chosen=false;
    window.androidFixtureCalls=[];
    window.diskAtlasAndroid={
      postMessage(raw){
        const {id,method}=JSON.parse(raw);
        window.androidFixtureCalls.push(method);
        let result=null;
        if(method==='choose_folder')chosen=true;
        if(method==='scan_status')result=chosen?{phase:'ready',snapshot,count:nodes.length,revision:1}:{phase:'idle'};
        if(method==='scan_page')result={nodes};
        if(method==='storage_overview')result={scope:'primary_internal',availability:'available',
          total_bytes:'137438953472',used_bytes:'68719476736',free_bytes:'68719476736',
          free_includes_reclaimable_cache:true,whole_device_mapped:false,unscanned_bytes:null,shared_access:'unavailable',
          coverage:chosen
            ? {scope:'selected_folder',logical_bytes:'16',files:3,folders:1,completion:'partial',limited:false}
            : {scope:'none',logical_bytes:null,files:0,folders:0,completion:'not_mapped',limited:false},
        };
        queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
      },
    };
  });
  await android.goto(origin);
  await android.getByRole('region',{name:'Internal storage'}).waitFor();
  await android.getByText('No folder mapped. Choose a folder to map it.',{exact:true}).waitFor();
  assert.equal(await android.locator('#overview-total').textContent(),'128 GiB');
  assert.equal(await android.locator('#overview-free').textContent(),'64 GiB');
  assert.equal(await android.locator('#overview-usage').evaluate(bar=>bar.style.inlineSize),'50%');
  assert.deepEqual(await android.evaluate(()=>window.androidFixtureCalls),['storage_overview'],
    'opening the overview never scans or asks for access');
  await android.getByRole('button',{name:'Choose folder',exact:true}).click();
  await android.getByRole('heading',{name:'Android fixture',exact:true}).waitFor();
  await android.getByText('Partial scan',{exact:true}).waitFor();
  await android.getByText('Partial folder map · 16 B in reported file sizes · 3 files · 1 folder.',{exact:true}).waitFor();
  assert.equal(await android.locator('#overview-used').textContent(),'64 GiB','folder sizes cannot become device used space');
  assert.equal(await android.locator('#overview-usage').evaluate(bar=>bar.style.inlineSize),'50%',
    'folder coverage does not affect the device bar');
  assert.equal(await android.evaluate(()=>window.androidFixtureCalls.filter(method=>method==='storage_overview').length),2,
    'showing the selected map refreshes the overview exactly once');
  assert.match(await android.locator('#summary').innerText(),/16 B/);
  assert.match(await android.locator('#status-description').innerText(),/file sizes were not reported/);
  await android.getByText('Known share',{exact:true}).waitFor();
  const unknown=android.locator('.row.with-share').filter({hasText:'unreported.bin'});
  assert.equal(await unknown.locator('.size').innerText(),'Unknown');
  assert.equal(await unknown.locator('.row-share').innerText(),'—');
  assert.equal(await unknown.locator('.share-track').count(),0);
  await unknown.hover();
  assert.equal(await android.locator('.orbit-readout span').innerText(),'Size not reported · share unavailable');
  assert.equal(await android.locator('.orbit-svg.has-preview').count(),0);
  await unknown.focus();
  assert.equal(await android.locator('.orbit-readout span').innerText(),'Size not reported · share unavailable');
  const zero=android.locator('.row.with-share').filter({hasText:'empty.bin'});
  assert.equal(await zero.locator('.size').innerText(),'0 B');
  assert.equal(await zero.locator('.row-share').innerText(),'0.0%');
  await zero.focus();
  assert.equal(await android.locator('.orbit-readout span').innerText(),'0 B / 0.0%');
  const beforeNavigation=await android.evaluate(()=>window.androidFixtureCalls.length);
  const tabs=[
    ['atlas','Disk map'],['largest','Largest files'],['copies','Possible copies'],
    ['age','File age'],['search','Search'],['review','Review list'],
  ];
  async function checkAndroidChrome(width,height,textPercent){
    await android.setViewportSize({width,height});
    await android.evaluate(percent=>{
      document.documentElement.style.fontSize=percent+'%';
      window.scrollTo(0,0);
    },textPercent);
    await android.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const bounds=await android.evaluate(()=>{
      const box=q=>document.querySelector(q).getBoundingClientRect().toJSON();
      const nav=document.getElementById('nav');
      const items=Array.from(nav.querySelectorAll('button:not([hidden])')).map(button=>({
        name:button.dataset.view,
        horizontalClipping:button.scrollWidth>button.clientWidth+1,
        ...button.getBoundingClientRect().toJSON(),
      }));
      return {
        android:document.body.classList.contains('android-layout'),
        header:box('.topbar'),brand:box('#titlebar-brand'),find:box('#global-find'),
        settings:box('#settings-open'),rescan:box('#rescan'),nav:box('#nav'),
        overview:box('#storage-overview'),overviewFields:[...document.querySelectorAll('.overview-totals>div')].map(el=>({
          overflow:el.scrollWidth>el.clientWidth+1,...el.getBoundingClientRect().toJSON(),
        })),wave:box('#wave'),waveEvents:getComputedStyle(document.getElementById('wave')).pointerEvents,
        actualWidth:document.documentElement.clientWidth,
        pageOverflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1,
        navOverflow:nav.scrollWidth>nav.clientWidth+1,items,
      };
    });
    const viewport=width+'×'+height+' at '+textPercent+'% text';
    assert(bounds.android,viewport+' must use Android-only layout');
    assert.equal(Math.round(bounds.header.top),0,viewport+' does not double-pad the already inset WebView');
    assert(!bounds.pageOverflow&&!bounds.navOverflow,viewport+' page/navigation cannot require horizontal scrolling');
    assert(bounds.wave.left===0&&bounds.wave.top===0&&bounds.wave.width>=bounds.actualWidth&&
      bounds.wave.height===height&&bounds.waveEvents==='none',viewport+' keeps the single dither field behind the safe viewport');
    assert(bounds.brand.right<=bounds.settings.left+1,viewport+' brand/settings must not overlap');
    assert(bounds.find.top>=Math.max(bounds.brand.bottom,bounds.settings.bottom)-1,viewport+' search has its own row');
    assert(bounds.nav.top>=bounds.header.bottom-1,viewport+' views are below the header');
    assert(bounds.overview.width>0&&bounds.overview.left>=-1&&bounds.overview.right<=bounds.actualWidth+1,
      viewport+' overview stays inside the safe view width');
    assert(bounds.overviewFields.length===3&&bounds.overviewFields.every(field=>!field.overflow&&
      field.left>=bounds.overview.left-1&&field.right<=bounds.overview.right+1),viewport+' renders all three totals without clipping');
    assert.deepEqual(bounds.items.map(tab=>tab.name),tabs.map(([id])=>id));
    for(const target of [...bounds.items,bounds.find,bounds.settings,bounds.rescan]){
      assert(target.width>=48&&target.height>=48,viewport+' must keep touch targets at least 48 CSS px');
      assert(target.left>=-1&&target.right<=bounds.actualWidth+1,viewport+' must keep controls within both edges');
      assert(!target.horizontalClipping,viewport+' must wrap tab labels instead of clipping them');
    }
  }
  async function clickAllAndroidTabs(){
    for(const [id,title] of tabs){
      const tab=android.locator('#nav [data-view="'+id+'"]');
      await tab.click();
      await android.getByRole('heading',{name:title,exact:true}).waitFor();
      assert.equal(await tab.getAttribute('aria-current'),'page');
      assert.equal(await android.locator('#nav [aria-current="page"]').count(),1);
    }
  }
  await checkAndroidChrome(320,720,100);
  await android.waitForFunction(waveFrame);
  await clickAllAndroidTabs();
  await android.locator('#global-find').click();
  const androidSearch=android.getByRole('searchbox',{name:'Find an item'});
  await androidSearch.waitFor();
  assert(await androidSearch.evaluate(input=>document.activeElement===input),'header search focuses the actual search field');
  await androidSearch.fill('known.bin');
  await android.locator('.row').filter({hasText:'known.bin'}).first().waitFor();
  await android.getByRole('button',{name:'Settings',exact:true}).click();
  const phoneDialog=android.getByRole('dialog',{name:'Settings'});
  await phoneDialog.waitFor();
  const dialogBounds=await phoneDialog.boundingBox();
  assert(dialogBounds&&dialogBounds.x>=0&&dialogBounds.y>=0&&
    dialogBounds.x+dialogBounds.width<=320&&dialogBounds.y+dialogBounds.height<=720,
    'Settings stays in the portrait safe viewport');
  assert(await phoneDialog.locator('#setting-motion').isVisible(),'phone settings preserve the existing motion preference');
  await phoneDialog.getByRole('button',{name:'Done',exact:true}).click();
  await checkAndroidChrome(390,844,175);
  await checkAndroidChrome(740,360,175);
  await clickAllAndroidTabs();
  assert.equal(await android.evaluate(()=>window.androidFixtureCalls.length),beforeNavigation,
    'all navigation, search and settings actions are frontend-only, with no new bridge requests');
  if(process.env.SCREENSHOT_DIR){
    await checkAndroidChrome(390,844,100);
    await android.locator('#nav [data-view="atlas"]').click();
    await android.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-android-synthetic-portrait.png',fullPage:true});
  }
  await android.close();
  console.log('Chromium passed Android metadata and permission-free overview and mobile chrome fixtures: all six tabs, search, settings, portrait, landscape and enlarged text.');
  console.log('Chromium passed: shared viewport dither, loaded local variable font, motion toggles, local settings and custom color, five-level labeled rings, depth, keyboard and directional transitions, all views, global folder/file search, inspector, small window, reduced motion, no external requests and mock native scan/cancel/mount, saved scan relaunch, and Mac Home drill, separate scan and rescan.');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}
