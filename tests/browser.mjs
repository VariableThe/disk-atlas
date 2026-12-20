import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { preview } from '../scripts/preview.mjs';
import { sampleSnapshot } from '../frontend/model.mjs';

const require=createRequire(import.meta.url);
const { chromium }=require(process.env.PLAYWRIGHT_CORE??'playwright-core');
const server=await preview(0);

async function clickPaintedShape(page, target, shapeSelector){
  // An annular slice is concave: the center of its bounding box can be in
  // the hole, over another slice or the hub. Choose a painted, unobscured
  // point and still use a real browser pointer click.
  await target.scrollIntoViewIfNeeded();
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

let browser;
try{
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM??undefined,
    args:['--disable-dev-shm-usage'],
  });
  const page=await browser.newPage({viewport:{width:1440,height:990},reducedMotion:'reduce'});
  const errors=[], external=[];
  const origin='http://127.0.0.1:'+server.address().port;
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(!req.url().startsWith(origin+'/'))external.push(req.url());});
  await page.goto(origin);
  await page.getByRole('heading',{name:'Scan your disk.'}).waitFor();
  await page.waitForFunction(()=>{
    const canvas=document.getElementById('wave');
    return canvas.width>10 && canvas.height>10 &&
      canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((value,i)=>i%4===3&&value>0);
  });
  const openingHeight=await page.locator('#hero').evaluate(el=>el.getBoundingClientRect().height);
  if(process.env.SCREENSHOT_DIR){
    await mkdir(process.env.SCREENSHOT_DIR,{recursive:true});
    await page.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-start.png',fullPage:true});
  }
  assert(await page.getByRole('button',{name:/Scan this (device|Mac)/}).isDisabled());
  await page.goto(origin+'/?demo=1');
  await page.getByRole('heading',{name:'Disk map',exact:true}).waitFor();
  await page.locator('.orbit-svg .orbit-sector').first().waitFor();
  await page.waitForFunction(()=>{
    const canvas=document.querySelector('.orbit-wave');
    if(!canvas||canvas.width<20)return false;
    const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    let occupied=0;
    for(let i=3;i<pixels.length;i+=4)if(pixels[i]>90)occupied++;
    return occupied>pixels.length/4*.06;
  });
  if(process.env.SCREENSHOT_DIR){
    await page.screenshot({path:process.env.SCREENSHOT_DIR+'/disk-atlas-demo.png',fullPage:true});
  }
  assert(await page.locator('.orbit-svg .orbit-arc-name').count()>7);
  assert(await page.locator('.orbit-svg .orbit-sector').count()>50);
  assert(await page.locator('.share-track').count()>4);
  const surfaces=await page.evaluate(()=>{
    const desktop=getComputedStyle(document.body);
    const areas=['.sidebar','.panel','.chart-frame','.orbit-frame','.atlas-side'].map(selector=>{
      const css=getComputedStyle(document.querySelector(selector));
      return css.backgroundColor==='rgba(0, 0, 0, 0)'&&
        [css.borderTopWidth,css.borderRightWidth,css.borderBottomWidth,css.borderLeftWidth].every(value=>value==='0px');
    });
    return {background:desktop.backgroundColor,font:desktop.fontFamily,areas};
  });
  assert.equal(surfaces.background,'rgb(9, 10, 13)');
  assert.equal(surfaces.font.split(',')[0].replace(/["']/g,''),'-apple-system');
  assert(surfaces.areas.every(Boolean),'the rail, plot and inspector must not have separate surfaces or framing');
  await page.getByText('Item details',{exact:true}).waitFor();
  assert(await page.locator('#hero').evaluate(el=>el.getBoundingClientRect().height) < openingHeight/2);
  const mapWidth=await page.locator('.chart-frame').evaluate(el=>el.getBoundingClientRect().width);
  const paneWidth=await page.locator('.atlas-region').evaluate(el=>el.getBoundingClientRect().width);
  assert(mapWidth/paneWidth > .63,'the map is the primary pane');
  assert.equal(await page.getByRole('button',{name:'Choose folder'}).isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'Motion off'}).isDisabled(),true);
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
  const nested=page.locator('.orbit-svg').getByRole('button',{name:/^Composites,/}).first();
  await clickPaintedShape(page,nested,'.orbit-shape');
  assert.equal(await crumbs.getByRole('button',{name:'Composites',exact:true}).getAttribute('aria-current'),'location');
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

  // Exercise the actual frontend launch/cancel/mount states with synthetic IPC.
  const native=await browser.newPage();
  await native.addInitScript(payload=>{
    let phase='idle', startup=false, cancelled=false;
    globalThis.calls=[];
    globalThis.__TAURI__={core:{invoke:async (command,args)=>{
      globalThis.calls.push({command,args});
      switch(command){
        case 'scan_this_device': startup=true;cancelled=false;phase='ready';return;
        case 'choose_scan_root': startup=false;cancelled=false;phase='running';return;
        case 'cancel_scan': cancelled=true;phase='ready';return;
        case 'scan_status':
          if(phase==='running')return {phase,visited:64,cancelling:false};
          if(phase==='ready'){
            phase='idle';
            if(startup){
              const rollup={entries:3400,allocated:9437184,logical:8980000};
              const nodes=payload.nodes.map((node,id)=>id===0?{...node,rollup,allocated:node.allocated+rollup.allocated,logical:node.logical+rollup.logical}:node);
              return {phase:'ready',snapshot:{...payload,root:'/',scope:'device',startup_data:true,examined:3430,unindexed:rollup.entries,nodes}};
            }
            return {phase:'ready',snapshot:{...payload,completion:cancelled?'cancelled':'complete'}};
          }
          return {phase};
        case 'list_mounts': return [{id:7,label:'Lab share'}];
        case 'scan_mount': startup=false;cancelled=false;phase='ready';return;
        case 'forget_mount': return;
        default: throw new Error('Unknown IPC: '+command);
      }
    }}};
  },sampleSnapshot());
  await native.goto(origin);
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
  await native.getByRole('navigation',{name:'Views'}).getByRole('button',{name:/Tailscale mounts/}).click();
  await native.getByRole('button',{name:'Scan Lab share'}).click();
  await native.getByRole('heading',{name:'Disk map',exact:true}).waitFor();
  assert(await native.evaluate(()=>calls.some(item=>item.command==='scan_mount'&&item.args.id===7)));
  assert(await native.evaluate(()=>calls.filter(item=>item.command==='choose_scan_root').every(item=>!Object.hasOwn(item.args,'path'))));
  assert((await native.getByText('Demo data',{exact:true}).count())===0);
  console.log('Chromium passed: mapped pixel wave, five-level labeled rings, depth and keyboard controls, all views, global folder/file search, inspector, small window, reduced motion, no external requests and mock native scan/cancel/mount.');
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}
