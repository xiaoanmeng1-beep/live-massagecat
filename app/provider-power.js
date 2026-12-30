'use strict';
const {compatibleGearbox}=require('./vehicle-gearbox');
// Compare catalogue titles, not free-form viewer messages. Year, mileage,
// price, seats and equipment numbers are not engine badges.
const MODEL_RULE_VERSION=6;
const engines=require('./engine-badges.json');
const clean=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/\b(?:19|20)\d{2}\s*年?款/g,' ');
// A family/year may have several independently sourced badges. Resolve the
// actual badge, not the first rule for the year. Live and cached quotes must
// agree, including when one directory omits a bracketed alternate name.
const key=(brand,series)=>brand+'|'+String(series||'').split('[')[0];
const byFamily=new Map();
for(const rule of engines){
  const id=key(rule.brand,rule.series);
  if(!byFamily.has(id))byFamily.set(id,[]);
  byFamily.get(id).push(rule);
}
function engineForBadge(row,family=row){
  const rules=byFamily.get(key(family?.brandName,family?.seriesName));
  if(!rules)return;
  const title=clean(row.name).replace(/[\s·・-]/g,'');
  let engine;
  for(const rule of rules){
    if(rule.years&&!rule.years.includes(+row.year))continue;
    for(const [value,labels] of Object.entries(rule.engines)){
      if(!labels.some(label=>title.includes(label)))continue;
      if(engine&&engine!==value)return;
      engine=value;
    }
  }
  return engine;
}

// A full edition in the message must exist on the same car as the
// displacement. Owners often write "40i" rather than "xDrive40i".
function writtenPowerTrims(text,rows){
  const written=clean(text);
  if(!/版|型|\d\d(?:li|i|d|le)\b/u.test(written))return [];
  const names=new Set();
  for(const row of rows){
    const title=clean(row.name);
    for(const match of title.matchAll(/(?:^|\s)([\p{Script=Han}]{2,6}(?:版|型))(?=$|[\s()])/gu)){
      const label=match[1];
      if(written.includes(label)&&!written.includes('不是'+label))names.add(label);
    }
    const tag=title.match(/\b[xs]drive\s*(\d\d(?:li|i|d|le))\b/u)?.[1];
    if(tag&&new RegExp('(?<![0-9.])'+tag+'(?![a-z0-9])','u').test(written))names.add(tag);
  }
  return [...names];
}

// “精英版” and “精英型” are interchangeable in comments. Keep the
// actual edition stem and drivetrain, rather than ignoring the whole trim.
function matchesPowerTrims(name,trims){
  const title=clean(name).replace(/\s+/gu,'');
  return trims.every(t=>title.includes(t)||
    (/[版型]$/u.test(t)&&title.includes(t.slice(0,-1)+(t.endsWith('型')?'版':'型'))));
}

function powerOf(row,family=row){
  const text=clean(row?.name);
  const size=text.match(/(?<![\d.])([0-8]\.\d)(?![\d.]|\s*(?:万|kwh|度|米|吨|寸|英寸))\s*(tfsi|tsi|tdi|turbo|t|l|升|自吸)?/);
  let litres=size?.[1],boost=/^t/.test(size?.[2])?'t':/^(?:l|自吸)$/.test(size?.[2])?'l':'';
  // In "1.5L GTDi180" L is a volume unit, not an assertion of natural
  // aspiration. Keep both the displacement and the exact GTDi variant.
  if(size?.[2]==='l'&&/gtdi\s*\d{3}(?!\d)/.test(text))boost='t';
  // e.g. 330TSI, 35 TFSI, 220TURBO, xDrive28i and C 200 L. Match
  // the trim before considering a plain number (NX 260, RX 450h).
  const badge=text.match(/(?<![\d.])(\d{2,3})\s*(?:tfsi|tsi|thp|turbo|tgdi|tdi|t)(?![a-z\d])/i)?.[1]
    ||text.match(/(?:[xs]drive|ecoboost|gtdi)\s*(\d{2,3})(?!\d)/)?.[1]
    ||text.match(/(?<![a-z\d])([tb]\d)(?![a-z\d])/i)?.[1]
    ||Array.from(text.matchAll(/(?<![\d.])(\d{3})(?:\s*(?:li|il|hi|ie|[ldieh]))?(?![a-z\d.]|\s*(?:座|万|公里|马力|周年|牛米|伏))/g)).at(-1)?.[1];
  if(!litres&&family?.brandName){
    const value=engineForBadge(row,family);
    if(value){litres=value.slice(0,3);boost=value.slice(3)}
  }
  const drive=/四驱|全驱|xdrive|quattro|4matic|4motion|\bawd\b/.test(text)?4:
    /前驱|后驱|两驱|sdrive|\b[fr]wd\b/.test(text)?2:0;
  return {litres,boost,badge,drive};
}
function compatiblePower(a,b){
  return !['litres','boost','badge','drive'].some(k=>a[k]&&b[k]&&a[k]!==b[k]);
}
function samePower(a,b){
  return !!(a.badge&&a.badge===b.badge||a.litres&&a.litres===b.litres);
}
function compatibleModel(source,target,a=powerOf(source),b=powerOf(target,source)){
  if(!source?.name||!target?.name)return false;
  if(!compatiblePower(a,b)||!compatibleGearbox(source,target))return false;
  // A badge-only directory entry must not turn into a different, older
  // (or newer) car just because no comparable engine is shown there.
  return !source.year||!target.year||+source.year===+target.year||!(a.litres||a.badge)||samePower(a,b);
}
module.exports={MODEL_RULE_VERSION,powerOf,compatiblePower,samePower,compatibleModel,engineForBadge,writtenPowerTrims,matchesPowerTrims};
