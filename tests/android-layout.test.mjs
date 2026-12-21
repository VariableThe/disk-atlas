import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { arrangeAndroidShell } from '../frontend/android-shell.mjs';
import { preview as startPreview } from '../scripts/preview.mjs';

function syntheticPage() {
  const classes=new Set();
  const ids=new Map();
  function node(id,children=[]) {
    const obj={id,parent:null,children:[],classList:{add(name){classes.add(name);}},
      append(c){
        c.detach(); this.children.push(c); c.parent=this;
      },
      after(c){
        const parent=this.parent;
        assert(parent,id+' must already be mounted');
        c.detach(); parent.children.splice(parent.children.indexOf(this)+1,0,c);
        c.parent=parent;
      },
      detach() {
        if(!this.parent)return;
        this.parent.children.splice(this.parent.children.indexOf(this),1);
        this.parent=null;
      },
    };
    ids.set(id,obj); children.forEach(c=>obj.append(c)); return obj;
  }
  const mode=node('mode'), controls=node('titlebar-controls',[mode,node('motion'),node('settings-open')]);
  const brand=node('titlebar-brand',[node('brand-img'),node('brand-text')]);
  const header=node('header',[brand,node('global-find'),node('titlebar-drag'),controls]);
  const sidebar=node('sidebar',[node('nav'),node('rescan')]);
  const actions=node('actions',[node('choose'),node('demo')]);
  const body=node('body',[header,sidebar,actions]);
  return {document:{body,getElementById:id=>ids.get(id)},classes,ids};
}
const names=node=>node.children.map(child=>child.id);
const preview={origin:'http://127.0.0.1:5010',pathname:'/index.html'};
const packaged={origin:'https://appassets.androidplatform.net',pathname:'/assets/index.html'};

test('desktop chrome keeps its original structure, even for a synthetic small window',()=>{
  const {document,classes,ids}=syntheticPage();
  assert.equal(arrangeAndroidShell(document,false,preview),false);
  assert(!classes.has('android-layout'));
  assert.deepEqual(names(ids.get('header')),['titlebar-brand','global-find','titlebar-drag','titlebar-controls']);
  assert.deepEqual(names(ids.get('sidebar')),['nav','rescan']);
});

for(const [label,bridge,location] of [['bridge',true,preview],['packaged demo fallback',false,packaged]]) {
  test('Android '+label+' relocates original controls with no additions or duplicate IDs',()=>{
    const {document,classes,ids}=syntheticPage();
    const find=ids.get('global-find'), rescan=ids.get('rescan');
    assert.equal(arrangeAndroidShell(document,bridge,location),true);
    assert(classes.has('android-layout'));
    assert.deepEqual(names(ids.get('header')),['titlebar-brand','titlebar-drag','titlebar-controls','global-find']);
    assert.deepEqual(names(ids.get('titlebar-brand')),['brand-img','brand-text','mode']);
    assert.deepEqual(names(ids.get('titlebar-controls')),['motion','settings-open']);
    assert.deepEqual(names(ids.get('sidebar')),['nav']);
    assert.deepEqual(names(ids.get('actions')),['choose','rescan','demo']);
    assert.equal(ids.get('header').children.at(-1),find);
    assert.equal(ids.get('actions').children[1],rescan);
  });
}

test('Android layout opts in to wrapping views and retains the native-owned safe rectangle',()=>{
  const styles=readFileSync(new URL('../frontend/styles.css',import.meta.url),'utf8');
  const native=readFileSync(new URL('../android/app/src/main/java/com/variablethe/diskatlas/MainActivity.java',import.meta.url),'utf8');
  assert.match(styles,/body\.android-layout\{[^}]*--touch-size:48px/);
  assert.match(styles,/\.android-layout #nav\{[^}]*display:grid[^}]*repeat\(auto-fit[^}]*overflow:visible/);
  assert.match(styles,/\.android-layout \.nav-item\{[^}]*min-block-size:var\(--touch-size\)[^}]*white-space:normal/);
  assert.doesNotMatch(styles,/env\(safe-area-inset/,'there is no duplicate CSS system-bar padding');
  assert.match(native,/setContentView\(web\);[\s\S]*?View content = findViewById\(android\.R\.id\.content\)/);
  assert.ok(/content\.setOnApplyWindowInsetsListener[\s\S]*?insets\.getInsets\(WindowInsets\.Type\.mandatorySystemGestures\(\)\)\.bottom[\s\S]*?setInsets\(consumed, Insets\.NONE\)/.test(native),
    'the content owner applies the Home gesture floor and zeroes only its controlled types');
  assert.doesNotMatch(native,/web\.setOnApplyWindowInsetsListener/);
});

test('the local preview serves the Android presentation module to the shared entry point',async()=>{
  const server=await startPreview(0);
  try {
    const origin='http://127.0.0.1:'+server.address().port;
    const response=await fetch(origin+'/android-shell.mjs');
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/javascript/);
    assert.match(await response.text(),/export function arrangeAndroidShell/);
    const overview=await fetch(origin+'/android-overview.mjs');
    assert.equal(overview.status,200);
    assert.match(overview.headers.get('content-type'),/javascript/);
    assert.match(await overview.text(),/export function attachAndroidOverview/);
    const app=await fetch(origin+'/app.mjs');
    assert.equal(app.status,200);
    const source=await app.text();
    assert.match(source,/from '\.\/android-shell\.mjs'/);
    assert.match(source,/from '\.\/android-overview\.mjs'/);
    const html=await (await fetch(origin+'/index.html')).text();
    assert.match(html,/<section id="storage-overview"[^>]+ hidden>/);

  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});
