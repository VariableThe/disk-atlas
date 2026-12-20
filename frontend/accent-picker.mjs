import { contrastInk, hexToRgb, hsvToRgb, hueAt, inputNumber, normalizeHex, rgbToHex, rgbToHsv, wrapHue } from './color.mjs';

const CHANNELS=['r','g','b'];
const precision=n=>String(Number(n.toFixed(1)));

export function bindAccentPicker(root,onColor){
  const find=selector=>root.querySelector(selector);
  const fields=Object.fromEntries([...root.querySelectorAll('[data-accent-field]')].map(field=>[field.dataset.accentField,field]));
  const ranges=Object.fromEntries([...root.querySelectorAll('[data-accent-range]')].map(field=>[field.dataset.accentRange,field]));
  const wheel=find('#accent-wheel'),native=find('#accent-native-color'),sample=find('#accent-eyedropper');
  const feedback=find('#accent-feedback'),note=find('#accent-picker-note'),swatch=find('#custom-swatch-value');
  const canSample=globalThis.isSecureContext&&typeof globalThis.EyeDropper==='function';
  const nativeColor=native.type==='color';
  const baseNote=canSample?'The eyedropper samples only the pixel you choose.'
    :nativeColor?'Screen eyedropper unavailable here. The system picker and fields still work.'
    :'The wheel and fields work without a system picker.';
  native.disabled=!nativeColor;
  native.closest('label').hidden=!nativeColor;
  sample.disabled=!canSample;
  note.textContent=baseNote;
  let hex='#2561FB',hsv=rgbToHsv(hexToRgb(hex)),pointer=null,endpoint=null;

  function message(text=''){
    if(feedback.textContent!==text)feedback.textContent=text;
  }
  function paint(keep=null){
    const rgb=hexToRgb(hex);
    if(keep!==fields.hex)fields.hex.value=hex;
    CHANNELS.forEach((key,i)=>{if(fields[key]!==keep)fields[key].value=String(rgb[i]);});
    for(const key of ['h','s','v'])if(fields[key]!==keep){
      fields[key].value=precision(hsv[key]);
    }
    for(const field of Object.values(fields))if(field!==keep)field.removeAttribute('aria-invalid');
    ranges.s.value=precision(hsv.s);ranges.v.value=precision(hsv.v);
    ranges.s.style.setProperty('--range-start',rgbToHex(hsvToRgb({...hsv,s:0})));
    ranges.s.style.setProperty('--range-end',rgbToHex(hsvToRgb({...hsv,s:100})));
    ranges.v.style.setProperty('--range-start','#000000');
    ranges.v.style.setProperty('--range-end',rgbToHex(hsvToRgb({...hsv,v:100})));
    wheel.style.setProperty('--hue',String(hsv.h));
    wheel.setAttribute('aria-valuenow',String(Math.min(359,Math.round(hsv.h))));
    wheel.setAttribute('aria-valuetext',precision(hsv.h)+' degrees');
    root.style.setProperty('--picked-color',hex);
    swatch.style.color=contrastInk(rgb);
    swatch.textContent=hex;
    if(nativeColor)native.value=hex.toLowerCase();
  }
  function setHex(chosen,keep=null,notify=true){
    const next=normalizeHex(chosen);
    if(!next)return false;
    const changed=next!==hex;
    if(changed)hsv=rgbToHsv(hexToRgb(next),hsv.h);
    hex=next;
    message();
    paint(keep);
    if(changed&&notify)onColor(hex);
    return true;
  }
  function changeHsv(patch,keep=null){
    hsv={...hsv,...patch};hsv.h=wrapHue(hsv.h);
    const next=rgbToHex(hsvToRgb(hsv)),changed=next!==hex;
    hex=next;message();paint(keep);
    if(changed)onColor(hex);
  }
  function bad(field,text){
    field.setAttribute('aria-invalid','true');message(text);
  }
  function edit(field,tidy=false){
    const key=field.dataset.accentField,keep=tidy?null:field;
    if(key==='hex'){
      if(!normalizeHex(field.value)){bad(field,'Enter six hex digits, for example #2561FB.');return;}
      field.removeAttribute('aria-invalid');
      setHex(field.value,keep);
      return;
    }
    const id=CHANNELS.indexOf(key),rgb=id!==-1;
    const max=rgb?255:key==='h'?360:100;
    const value=inputNumber(field.value,0,max,rgb);
    if(value===null){
      bad(field,rgb?'RGB values must be whole numbers from 0 to 255.':key==='h'?'Hue must be between 0 and 360.':'Saturation and value must be between 0 and 100.');
      return;
    }
    field.removeAttribute('aria-invalid');
    if(rgb){
      const exact=hexToRgb(hex);
      exact[id]=value;
      setHex(rgbToHex(exact),keep);
    }else changeHsv({[key]:value},keep);
  }
  for(const field of Object.values(fields)){
    field.addEventListener('input',()=>edit(field));
    field.addEventListener('change',()=>edit(field,true));
    field.addEventListener('keydown',event=>{
      if(event.key==='Enter'){event.preventDefault();edit(field,true);}
    });
  }
  for(const [key,control] of Object.entries(ranges)){
    control.addEventListener('input',()=>changeHsv({[key]:control.valueAsNumber}));
  }
  function chooseAt(event){
    const rect=wheel.getBoundingClientRect();
    const dx=event.clientX-rect.left-rect.width/2,dy=event.clientY-rect.top-rect.height/2;
    if(Math.hypot(dx,dy)<8)return;
    changeHsv({h:Math.round(hueAt(dx,dy))});
  }
  wheel.addEventListener('pointerdown',event=>{
    if(event.button!==0||!event.isPrimary)return;
    pointer=event.pointerId;wheel.focus();wheel.setPointerCapture(pointer);chooseAt(event);
  });
  wheel.addEventListener('pointermove',event=>{if(event.pointerId===pointer)chooseAt(event);});
  for(const type of ['pointerup','pointercancel','lostpointercapture']){
    wheel.addEventListener(type,event=>{if(event.pointerId===pointer)pointer=null;});
  }
  wheel.addEventListener('keydown',event=>{
    const step={ArrowUp:1,ArrowRight:1,ArrowDown:-1,ArrowLeft:-1,PageUp:15,PageDown:-15};
    let next;
    if(event.key==='Home')next=0;
    else if(event.key==='End')next=359;
    else if(Object.hasOwn(step,event.key))next=Math.min(359,Math.max(0,Math.round(hsv.h)+step[event.key]));
    else return;
    event.preventDefault();changeHsv({h:next});
  });
  for(const event of ['input','change'])native.addEventListener(event,()=>setHex(native.value));
  sample.addEventListener('click',async()=>{
    if(!canSample||endpoint)return;
    const job=new AbortController();
    endpoint=job;sample.disabled=true;message();
    try{
      const result=await new globalThis.EyeDropper().open({signal:job.signal});
      if(!job.signal.aborted&&!setHex(result?.sRGBHex)){
        message('That screen sample was unavailable. Use the picker or enter a color.');
      }
    }catch(error){
      if(error?.name!=='AbortError'&&!job.signal.aborted)message('This webview could not open the eyedropper. Use the picker or enter a color.');
    }finally{
      if(endpoint===job){endpoint=null;sample.disabled=!canSample;}
    }
  });
  return {
    load(value){setHex(value,null,false);},
    cancel(){
      endpoint?.abort();endpoint=null;
      sample.disabled=!canSample;
      message();
    },
  };
}

