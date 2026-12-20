import { customPalette, normalizeHex } from "./color.mjs";

// Only explicit display choices are persisted in this window's local storage.
export const PREF_KEY='disk-atlas.preferences.v1';
export const MAP_VIEWS=['Rings','Treemap','Icicle','Bars','Table'];
export const TEXTURES=Object.freeze({dither:1,soft:.54,flat:0});
export const PALETTES=Object.freeze({
  cobalt: {name:'Cobalt',accent:'#2561FB',hover:'#3B71FF',focus:'#8BABFF',value:'#9DB7FF',wave:null},
  teal: {name:'Teal',accent:'#117D87',hover:'#168E98',focus:'#7FD7D0',value:'#98DDD8',
    wave:{square:[[15,39,55],[16,68,85],[21,100,118],[27,154,170]],echo:[[22,44,61],[36,74,91],[46,109,128],[83,156,168]]}},
  violet: {name:'Violet',accent:'#7045C4',hover:'#8055DA',focus:'#BEA4FD',value:'#C7B0FF',
    wave:{square:[[29,26,61],[52,37,95],[80,52,141],[125,81,217]],echo:[[34,29,68],[58,42,110],[88,59,151],[139,106,210]]}},
  copper: {name:'Copper',accent:'#995720',hover:'#AA6429',focus:'#E8AD82',value:'#F3C19D',
    wave:{square:[[53,30,29],[86,47,33],[130,71,39],[198,113,66]],echo:[[52,33,34],[87,52,44],[135,80,56],[192,125,78]]}},
});
export const DEFAULT_PREFS=Object.freeze({accent:'cobalt',texture:'dither',motion:'system',map:'Rings',metric:'allocated',customAccent:null});
export function paletteFor(preferences){
  if(preferences.accent==='custom'&&preferences.customAccent)return customPalette(preferences.customAccent);
  return Object.hasOwn(PALETTES,preferences.accent)?PALETTES[preferences.accent]:PALETTES.cobalt;
}
export function validatePreferences(value){
  const v=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  function get(key,allowed){
    return Object.hasOwn(v,key)&&allowed.includes(v[key])?v[key]:DEFAULT_PREFS[key];
  }
  const customAccent=Object.hasOwn(v,'customAccent')?normalizeHex(v.customAccent):null;
  return {
    accent:get('accent',customAccent?[...Object.keys(PALETTES),'custom']:Object.keys(PALETTES)),
    texture:get('texture',Object.keys(TEXTURES)),
    motion:get('motion',['system','paused']),
    map:get('map',MAP_VIEWS),
    metric:get('metric',['allocated','logical']),
    customAccent,
  };
}
export function readPreferences(storage){
  try{
    const value=(storage??globalThis.localStorage).getItem(PREF_KEY);
    if(typeof value==='string'&&value.length<=1024)return validatePreferences(JSON.parse(value));
  }catch{
    // A disabled or corrupt store must not prevent read-only scanning.
  }
  return {...DEFAULT_PREFS};
}
export function savePreferences(value,storage){
  try{
    (storage??globalThis.localStorage).setItem(PREF_KEY,JSON.stringify(validatePreferences(value)));
    return true;
  }catch{
    return false;
  }
}

