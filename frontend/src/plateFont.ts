import {useEffect,useState} from 'react';

// Canvas text never waits for a web font: whatever is drawn before Arena Plate arrives keeps the fallback face for
// good. Marks painted into textures therefore draw once at mount and once more when the face is ready.
export const PLATE_FONT='"Arena Plate","SF Pro Display","PingFang SC","Microsoft YaHei",system-ui,sans-serif';
let ready=false,loading:Promise<void>|null=null;
export function loadPlateFont(){
  return loading??=(document.fonts?.load('700 40px "Arena Plate"','0123456789')??Promise.resolve([])).then(()=>{ready=true;},()=>{ready=true;});
}
export function usePlateFont(){
  const [value,setValue]=useState(ready);
  useEffect(()=>{if(value)return;let live=true;void loadPlateFont().then(()=>{if(live)setValue(true);});return()=>{live=false;};},[value]);
  return value;
}
