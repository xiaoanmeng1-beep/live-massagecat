'use strict';

const normalize=value=>String(value??'').normalize('NFKC').toLowerCase();
// Bare 自动 is not a gearbox technology. Keep unknown distinct from a
// positive match and from an explicitly different transmission.
function gearboxType(value){
  const s=normalize(value);
  if(/(?<![a-z])e[- ]?cvt(?![a-z])|电子无级|电控无级/.test(s))return 'ecvt';
  if(/(?<![a-z])cvt(?![a-z])|无[级极]变速/.test(s))return 'cvt';
  if(/(?<![a-z])(?:dsg|dct)(?![a-z])|双离合/.test(s))return 'dct';
  if(/(?<![a-z])amt(?![a-z])|机械式自动/.test(s))return 'amt';
  if(/(?<![a-z])mt(?![a-z])|手动(?!座椅|空调|天窗)/.test(s))return 'mt';
  if(/(?<![a-z])at(?![a-z])|液力自动/.test(s))return 'at';
  return null;
}

// Directory titles often omit the transmission. Fill only from the same
// brand + complete year/trim, never from another member of the series.
const key=(brand,title)=>normalize(brand+'|'+title).replace(/\s/g,'');
const specs=new Map(require('./gearbox-specs.json').map(row=>[key(row.brand,row.name),row]));
const accessory=/(?:手动|自动)(?:座椅|空调|天窗|启停|大灯|头灯|泊车|开关|驾驶|雨[刷刮]|驻车|刹车|开门|车门|调节|调试|调光|折叠|升降|尾门|巡航|加热|倒车|停车|关窗|落锁|感应|辅助|防眩|变道|遮阳)/gu;
const labels={mt:'手动挡',auto:'自动挡',cvt:'CVT',ecvt:'E-CVT',amt:'AMT',at:'AT',dct:'双离合'};
function requestedGearbox(value){
  const s=normalize(value).replace(accessory,' ')
    .replace(/(?:不是|非|不要|不带|没有|不选)\s*(?:手动|自动|手自一体|双离合|(?:[4-9]|10)?(?:e-?cvt|at|mt|dct|dsg|amt))\s*[挡档]?/g,' ')
    .replace(/(\d(?:\.\d)?[tl])(?=(?:10|[4-9])?(?:dct|dsg|cvt|at|mt|amt)(?![a-z]))/g,'$1 ');
  const type=gearboxType(s)||(/手自一体|自动/.test(s)?'auto':null);
  if(!type)return null;
  // 1.5AT is displacement + AT, not the number of gears.
  const speed=s.match(/(?<![a-z\d.])(10|[4-9])\s*(?:[速挡档]\s*(?:手动|自动|手自一体|[干湿]式双离合|双离合)|(?:[速挡档]\s*)?(?:dsg|dct|amt|mt|at)(?![a-z]))/i)||
    s.match(/(?:手动|自动|手自一体|双离合|dct|dsg|amt|mt|at)\s*(10|[4-9])\s*[速挡档]/i);
  const gears=+(speed?.[1]||0);
  const clutch=type==='dct'&&s.match(/([湿干])式\s*(?:双离合|dct|dsg)/);
  const wet=clutch?clutch[1]==='湿':undefined;
  const name=(clutch?clutch[1]+'式':'')+labels[type];
  return {type,gears,wet,label:gears?gears+(['mt','auto','dct'].includes(type)?'挡':'')+name:name};
}
function catalogGearbox(model,brand){
  const title=model?.name||'';
  const spec=specs.get(key(brand,title));
  if(spec&&(!model.year||title.startsWith(model.year+'款')))return spec;
  return requestedGearbox(title);
}
function agrees(a,b){
  if(a.wet!=null&&b.wet!=null&&a.wet!==b.wet)return false;
  if(a.gears&&b.gears&&a.gears!==b.gears)return false;
  return a.type===b.type||(a.type==='auto'&&b.type!=='mt')||(b.type==='auto'&&a.type!=='mt');
}
function fitsGearbox(model,brand,wanted){
  const actual=catalogGearbox(model,brand);
  if(!actual||!agrees(actual,wanted))return false;
  if(wanted.gears&&actual.gears!==wanted.gears)return false;
  if(wanted.wet!=null&&actual.wet!==wanted.wet)return false;
  return wanted.type==='auto'||actual.type===wanted.type;
}
function compatibleGearbox(source,target){
  const a=catalogGearbox(source,source.brandName);
  const b=catalogGearbox(target,target.brandName||source.brandName);
  return !a||!b||agrees(a,b);
}
module.exports={gearboxType,requestedGearbox,fitsGearbox,compatibleGearbox};
