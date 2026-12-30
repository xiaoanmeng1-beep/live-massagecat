'use strict';
const {powerOf,writtenPowerTrims,matchesPowerTrims}=require('./provider-power');
const {requestedGearbox}=require('./vehicle-gearbox');
const {rangeEditionPattern,maskIncidentDates}=require('./valuation-facts');

function oneYear(text,pattern){
  const years=[...new Set([...text.matchAll(pattern)].map(m=>m[1]))];
  if(years.length!==1)return null;
  const raw=years[0];
  return +raw+(raw.length===2?(+raw>=70?1900:2000):0);
}

// Operator-only detail. Use the same model/registration distinction as
// the parser. No reply body or unverified provider error goes on screen.
function catalogIssue(db,text,lookup,code,state){
  const prefix=state?.timedOut?'复查超时 · ':state?.error?'复查未完成 · ':'';
  if(!lookup?.names.length){
    const message=code==='SOURCE_MISMATCH'?'识别的车名与留言不符':
      code==='BADGE_MISMATCH'?'识别的车系与原文尾标不符':
      lookup?'平台目录未核实该品牌和车系':'';
    return prefix+message;
  }
  const query=db.prepare('SELECT DISTINCT s.name family,m.name,m.year,m.min_registration_year lo,m.max_registration_year hi FROM models m JOIN series s ON s.category=m.category AND s.brand_id=m.brand_id AND s.id=m.series_id JOIN brands b ON b.category=s.category AND b.id=s.brand_id WHERE b.name=? AND s.name=?');
  const rows=lookup.names.flatMap(name=>query.all(lookup.brand,name));
  const families=[...new Set(lookup.names.map(n=>n.split('[')[0]))];
  const title=families.slice(0,2).join(' / ').slice(0,36);
  const start=prefix+title+' · ';
  if(!rows.length)return start+'已识别车系，尚无可核实的车款';
  const model=oneYear(text,/(?<![\d.])((?:19|20)?\d{2})\s*年?款/gu);
  const plate=oneYear(maskIncidentDates(text),/(?<![\d.])((?:19|20)?\d{2})\s*年(?!款)/gu);
  const supports=(r,y)=>+r.lo<=y&&y<=+r.hi;
  const dated=model?rows.filter(r=>+r.year===model):rows;
  if(model&&!dated.length){
    const prev=rows.filter(r=>supports(r,model)&&+r.year<model).map(r=>+r.year);
    return start+'未找到'+model+'款'+(prev.length?'；'+Math.max(...prev)+'款可在'+model+'年上牌，未替换':'');
  }
  const relevant=plate?dated.filter(r=>supports(r,plate)):dated;
  if(plate&&!relevant.length)return start+(model?model+'款':'')+'没有符合'+plate+'年上牌的车款';
  const range=text.match(rangeEditionPattern);
  if(range&&relevant.some(m=>m.name.includes(range[2]))&&
      !relevant.some(m=>m.name.includes(range[2])&&new RegExp('(?<!\\d)'+range[1]+'\\s*(?:公里|km)','i').test(m.name)))
    return start+range[2]+'和'+range[1]+'公里续航未匹配到同一车款';
  if(code==='NO_TRIM'||code==='NO_YEAR_MATCH'){
    const engine=text.replace(/(?:公里数|里程)\s*[:：]?\s*\d+\.\d+/gu,'')
      .match(/(?<![\d.])([1-6]\.\d)\s*([tl丅升]|自吸|排量|(?=[，,。；;！!？?\s]|$|四驱|两驱|手动|自动|[\p{Script=Han}]{2,6}(?:版|型)))/iu);
    const size=engine?.[1],year=model?model+'款':plate?plate+'年':'';
    const drive=text.match(/四驱|两驱/u)?.[0];
    const powers=relevant.map(r=>powerOf(r,{brandName:lookup.brand,seriesName:r.family}));
    const sizes=[...new Set(powers.map(p=>p.litres).filter(Boolean))].sort();
    const unknown=powers.some(p=>!p.litres);
    if(size&&!sizes.includes(size)){
      if(unknown)return start+year+'未能核实排量'+size+'对应的车款'+
        (sizes.length?'，已核实'+sizes.slice(0,5).join('、'):'');
      return start+year+'未匹配排量'+size+'，目录有'+sizes.slice(0,5).join('、');
    }
    const boost=engine?.[2].toLowerCase().replace('丅','t').replace('自吸','l');
    const sameSize=powers.filter(p=>p.litres===size);
    if(size&&/^[tl]$/.test(boost)&&sameSize.length&&!unknown&&sameSize.every(p=>p.boost&&p.boost!==boost))
      return start+year+'未匹配'+size+boost.toUpperCase()+'，同排量只核实到'+size+sameSize[0].boost.toUpperCase();
    const trims=size&&writtenPowerTrims(text,relevant);
    if(trims?.length&&!relevant.some((r,i)=>powers[i].litres===size&&
        matchesPowerTrims(r.name,trims)))
      return start+year+'排量'+size+'和'+trims.join('、')+'未匹配到同一车款';
    const box=requestedGearbox(text);
    if(box)return start+year+'未找到同时符合'+box.label+'和所述配置的车款';
    if(drive&&!powers.some(p=>(!size||p.litres===size)&&p.drive===(drive==='四驱'?4:2)))
      return start+year+(size?'排量'+size+'的车款':'')+'未核实到'+drive+'配置';
  }
  return start+(code==='NO_YEAR_MATCH'?'年款与上牌时间或配置不符':
    code==='AMBIGUOUS_SERIES'?'存在多个可能车系，未确定对应车款':
    code==='BADGE_MISMATCH'?'车款尾标与原留言不符':'未找到同时符合年份和配置的车款');
}

module.exports={catalogIssue};
