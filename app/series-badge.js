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
// The name *on* the car is not necessarily its parent make in the
// directory. Parse the literal family + badge, not just the final number:
// e.g. 迈巴赫S450 -> 迈巴赫S级 + S 450, not 奔驰S级 or 迈巴赫(进口).
// A row is only a candidate. The parser must still verify the badge on
// the actual selected trim, along with the other fields in this comment.
function familyBadge(text,rows){
  const found=[];
  for(const row of rows){
    const label=row.name.split('[')[0].normalize('NFKC').toLowerCase()
      .match(/^(\p{Script=Han}{2,12})\s*([a-z]{1,6})(级)?(?:\(进口\))?$/u);
    if(!label||!text.includes(label[1]))continue;
    const [,prefix,stem,level]=label;
    const pattern=prefix+'[ \\t·-]*'+stem+(level?'(?:级)?':'')+
      '(?:\\s*\\(进口\\))?(?:[ \\t]+'+stem+')?[ \\t-]*([1-9]\\d{1,2}(?:li|[ildeh])?)'+boundary;
    for(const match of text.matchAll(new RegExp(pattern,'giu'))){
      const end=match.index+match[0].length;
      if(quantityUnit.test(text.slice(end))||/^\s*(?:新能源|混动|插混|纯电|amg)/iu.test(text.slice(end)))continue;
      if(/进口/u.test(match[0])&&!/进口/u.test(row.name))continue;
      found.push({row,prefix,stem,grade:match[1].toLowerCase(),literal:match[0],index:match.index});
    }
  }
  if(found.length===1)return found[0];
  // A domestic and an imported catalogue entry can share a spelling.
  // Restore only the family: leave the import decision to the same
  // registration/trim checks as an ordinary series lookup.
  if(found.length>1){
    const first=found[0],base=name=>name.replace(/\(进口\)$/u,'');
    if(found.every(f=>f.row.brandName===first.row.brandName&&f.index===first.index&&
      base(f.row.name)===base(first.row.name)&&f.grade===first.grade))
      return {...first,row:{...first.row,name:base(first.row.name)}};
  }
  return null;
}
module.exports={numberedBadges,gradePattern,quantityUnit,familyBadge};
