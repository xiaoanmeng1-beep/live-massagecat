'use strict';

// Lexical spans only. Consumers must verify the division, make, series
// and trim together in the local catalogue before using a span.
const grade='(?:[1-9]\\d{2}|[一二三四五六七八九][零〇一二三四五六七八九]{2})(?:li|[ildeh])?';
const divider='[ \\t,，-]*';
const marker='([a-z]{2,12})(?:\\s*\\(进口\\))?';
const boundary='(?:(?![a-z0-9]|\\.\\d)|(?=(?:19|20)?\\d{2}[年款]|\\d{1,2}(?:\\.\\d+)?万公里))';
const pair=new RegExp('(?<![a-z0-9.])(?:([1-9])\\s*(?:系\\s*)?)?(?:'+marker+divider+'('+grade+')|('+grade+')'+divider+marker+')'+boundary,'giu');
const quantityUnit=/^\s*(?:(?:多|来)?[万千百元块月岁折匹座档挡%]|年(?!份|限|检)|款(?!式)|公里(?!数)|千米|马力|个油|w\b|km\b)/iu;
function* numberedBadges(text){
  for(const m of text.matchAll(pair)){
    const i=m.index,end=i+m[0].length;
    if(m[3]&&quantityUnit.test(text.slice(end)))continue;
    const raw=m[3]||m[4];
    yield {i,end,division:(m[2]||m[5]).toLowerCase(),family:m[1]&&m[1]+'系',
      grade:raw.toLowerCase().replace(/[零〇一二三四五六七八九]/g,d=>d==='〇'?'0':String('零一二三四五六七八九'.indexOf(d)))};
  }
}
// The number alone may match a real manufacturer suffix. An explicit
// suffix must match exactly. Never count the digits inside a year.
function gradePattern(value){
  if(!/^\d+(?:li|[ildeh])?$/u.test(value))return null;
  const suffix=/^\d+$/.test(value)?'(?:li|[ildeh])?':'';
  return new RegExp('(?<![a-z0-9.])'+value+suffix+'(?![a-z0-9.])','i');
}
module.exports={numberedBadges,gradePattern,quantityUnit};
