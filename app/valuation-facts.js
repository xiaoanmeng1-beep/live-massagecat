'use strict';

// Inspection grades can look like an entire model name (S级, A级).
// Use exactly the same exclusion in the parser and the conversation index.
function maskInspectionGrades(text){
  return text.replace(/(?:查博士(?:检测报告)?|平台(?:检测报告)?|(?:第?三方)?检测(?:报告|结果)|车况(?:评定|评级|等级|评分)|检测(?:评级|等级)|评级)\s*(?:[,，、]?\s*(?:显示|评定|评级|等级|过了|通过了?))?\s*[:：为是]?\s*[sabcd](?:[+-])?\s*级(?=$|[\s，,。;；:：!！?？、]|车况|精品|原版|无事故)/giu,
    m=>' '.repeat(m.length));
}

// Work on the uncut sentence: removing the car name first can put its
// registration year next to an unrelated repair. Leave the event itself
// in the viewer's question, and preserve offsets for catalogue matching.
function maskIncidentDates(text){
  const incident=/^\s*(?:曾经?|曾于|有过|发生过?|做过?|出现过?|出了?|被)?\s*(?:发动机|变速箱|车厢|车内|整车|底盘|前后|[左右]?[前后]?(?:车门|大灯|门|杠|翼子板|叶子板)|气囊)?\s*(?:进(?:过|了)?水|水淹|泡(?:过|了)?水|被淹|涉水|事故|出(?:过|了)?险|追尾|碰撞|撞了|撞过|理赔|大修|维修|换过|更换|换了|喷(?:了|过)?漆|补(?:了|过)?漆|钣金|爆过|弹出)/u;
  const masked=text.replace(/(?<![\d.])(?:19|20)?\d{2}\s*年(?!\s*款)(?:\s*\d{1,2}\s*月份?)?/gu,(date,i)=>{
    if(/(?:上牌|注册|登记|落户|出厂|生产|提车)(?:时间|日期)?\s*[:：是为]?\s*$/u.test(text.slice(0,i)))return date;
    return incident.test(text.slice(i+date.length))?' '.repeat(date.length):date;
  });
  return masked;
}

// The service may recognise a family the catalogue missed. All other
// facts must have evidence in THIS viewer's text (including linked turns).
// Never copy a second model's finished request, price, ID or free-form text.
function readFields(data){
  const fields={};
  for(const key of ['年款','上牌年月','里程','省份','城市','配置']){
    const items=key==='配置'&&Array.isArray(data[key])?data[key].slice(0,6):[data[key]];
    const values=items.filter(s=>typeof s==='string'&&s.trim()&&s.length<=40);
    if(values.length)fields[key]=values.map(s=>s.normalize('NFKC').trim());
  }
  return Object.keys(fields).length?{fields}:{};
}

// Request-local, verified fragments only. Never persist the hint or let
// the viewer/JSON provide extra parser options through event properties.
const verifiedFields=Symbol('verified valuation fields');
const rangeEditionPattern=/(?:混动|纯电|续航|插混|增程|dm[- ]?[ip])\s*(\d{2,4})\s*(?:公里|km)?\s*([\u3400-\u9fff]{2,6}版)/iu;

const dateLabel=/(?:上牌|登记|落户|注册)/u;
// Doubao may normalise the unit or a date. Reconstruct it from the
// *labelled original* instead of accepting a number from its answer.
function labelledFacts(value){
  return value
    .replace(/(?<![\d.])((?:19|20)?\d\d)[./-](0?[1-9]|1[0-2])(?=\s*(?:上牌|落户|登记|注册))/gu,'$1年$2月')
    .replace(/((?:上牌|落户|登记|注册)(?:时间|日期)?\s*[:：]?\s*)((?:19|20)?\d\d)[./-](0?[1-9]|1[0-2])(?![\d.万千元块月])/gu,'$1$2年$3月')
    .replace(/(\d{2}年\s*(?:\d{1,2}月)?\s*)(?:登记|注册)/gu,'$1上牌')
    .replace(/(?:登记|注册)(?=(?:时间|日期)?\s*[:：]?\s*(?:19|20)?\d\d年)/gu,'上牌')
    .replace(/((?:表显|公里数|里程|行驶了?|跑了?)\s*[:：]?\s*)(\d{1,3}[,，]\d{3}|\d{4,6})(?![\d.]|[,，]\d{3}|\s*(?:[a-z万千元块年月款折座%]|公里|千米|出险|理赔|续航))/giu,
      (_,label,n)=>label+n.replace(/[,，]/u,'')+'公里');
}
function fieldValue(key,raw,before,after){
  const value=raw.replace(/\s+/gu,'');
  // Do not cut out part of a quantity (e.g. 3月 from 13月, 8万 from 5.8万).
  if((/^\d/u.test(value)&&/[\d.]$/u.test(before))||(/\d$/u.test(value)&&/^[\d.]/u.test(after)))return;
  if(key==='年款'){
    if(/^(?:19|20)?\d{2}年?款$/u.test(value))return value;
    if(/^款(?:19|20)?\d{2}$/u.test(value))return value.slice(1)+'款';
  }
  if(key==='上牌年月'){
    const m=value.match(/^(?:上牌|登记|落户|注册)?((?:19|20)?\d\d)(?:年|[./-])(\d{1,2})月?份?(?:上牌|登记|落户|注册)?$/u);
    if(!m||+m[2]<1||+m[2]>12)return;
    // Only an actual registration label licenses turning decimals into
    // dates. Don't make a date out of a price, manufacture or repair month.
    if(!dateLabel.test(value)&&!/(?:上牌|登记|落户|注册)[:：\s]*$/u.test(before)&&
        !/^\s*(?:上牌|登记|落户|注册)/u.test(after))return;
    return value.replace(/(\d{2,4})[.\/年-](\d{1,2})月?/u,'$1年$2月');
  }
  if(key==='里程'){
    if(/(?:续航|cltc|wltp|理赔|出险|花了|报价|要价|买价|价格|预算|维修费)\s*[:：]?\s*$/iu.test(before))return;
    // Bare numbers only acquire a distance unit behind an odometer label.
    const labelled=value.match(/^(表显|公里数|里程|行驶了?|跑了?)?[:：]?(\d{4,6})$/u);
    if(labelled&&(labelled[1]||/(?:表显|公里数|里程|行驶了?|跑了?)\s*[:：]?\s*$/u.test(before))&&
        !/^\s*(?:[a-z\d万千元块]|公里|千米|年|款)/iu.test(after))return labelled[2]+'公里';
    if(/^(?:表显|公里数|里程|行驶了?|跑了?)?[:：]?[零一二两三四五六七八九十百千万\d.]+(?:万|w)?(?:整|多|左右)?(?:公里|千米|km)$/iu.test(value))return value;
  }
  if(key==='省份'||key==='城市'){
    // Geographical names still go through the parser's province/city join.
    if(/^\p{Script=Han}{2,12}$/u.test(value))return value;
  }
  if(key==='配置'&&/^[\p{Script=Han}a-z0-9. -]{2,24}$/iu.test(raw)&&
      !/[年月万款元]|公里|里程|上牌|出险|当年|价格|续航\d/u.test(value))return raw;
}

// Apply only non-overlapping, literal fragments outside the name span.
// Unreturned details stay in the original sentence, so the standard local
// defaults and conflict checks apply to exactly the same fields as before.
function vehicleParts(text,at,length,fields){
  const end=at+length,edits=[],verified={};
  for(const [key,items] of Object.entries(fields||{})){
    for(const raw of items){
      // The model inserts spaces in e.g. “11 万公里”. Verify the actual
      // fragment and its original offsets instead of trusting reformatted
      // numbers. Never combine adjacent, independently written numbers.
      if(/\d\s+\d/u.test(raw))continue;
      const literal=raw.replace(/[ \t]/gu,'');
      if(!literal || /\s/u.test(literal))continue;
      const pattern=Array.from(literal,(c,k)=>
        (k && !(/\d/.test(c)&&/\d/.test(literal[k-1]))?'[ \\t]*':'')+
        c.replace(/[.*+?^\x24{}()|[\]\\]/g,'\\$&')).join('');
      const hits=[...text.matchAll(new RegExp(pattern,'giu'))];
      if(hits.length!==1)continue;
      const i=hits[0].index,j=i+hits[0][0].length;
      if(i<end&&j>at||edits.some(e=>e.i<j&&i<e.j))continue;
      const value=fieldValue(key,hits[0][0],text.slice(0,i),text.slice(j));
      if(!value)continue;
      edits.push({i,j,value});
      if(key==='城市')verified.city=value.replace(/市$/u,'');
      if(key==='配置')(verified.trims??=[]).push(value);
    }
  }
  const part=(start,stop)=>{
    let result='',cursor=start;
    for(const {i,j,value} of edits){
      if(i<start||j>stop)continue;
      result+=text.slice(cursor,i)+' '+value+' ';cursor=j;
    }
    return result+text.slice(cursor,stop);
  };
  edits.sort((a,b)=>a.i-b.i);
  return {before:part(0,at),after:part(end,text.length),verified};
}

// Only vehicle attributes may separate a make from a one-character family.
// Don't search an unrelated word (or digits inside a year) for a badge.
function modelGap(value){
  return value.length<=42&&!value.replace(/[\s,，、:：-]|(?:19|20)?\d\d(?:年款|年|款)(?:\d{1,2}月)?|[1-6]\.\d(?:[tl升]|自吸|涡轮增压)?|手自一体|(?:手动|自动)[挡档]?|\d{1,2}at|cvt|dct|dsg|的|上牌|焕新|改款|进口|国产|纯电|混动|标准续航|标续|长续航?|后轮驱动|全轮驱动|[前后四两24]驱|高性能|版/giu,'');
}
function shortFamilySpan(text,series,brand){
  if(!brand)return null;
  const name=series.replace(brand,'').replace(/[（(]进口[）)]$/u,'').trim();
  const letter=name.match(/^[a-z]{2,12}\s+([a-z0-9])$/iu)?.[1].toLowerCase();
  if(!letter)return null;
  const start=text.toLowerCase().indexOf(brand.toLowerCase());
  if(start<0)return null;
  const at=start+brand.length;
  for(let i=at;i<Math.min(text.length,at+43);i++){
    if(text[i].toLowerCase()!==letter||!modelGap(text.slice(at,i)))continue;
    const after=text.slice(i+1);
    if(/^[a-z]|^\s+[a-z](?![a-z])/iu.test(after))continue;
    if(/^\d/u.test(after)&&!/^(?:(?:19|20)?\d\d\s*(?:年|款)|\d+(?:\.\d+)?万?公里)/u.test(after))continue;
    if(/\d/u.test(letter)&&/^\s*(?:[.万千元块年月款座折%]|公里|千米|公里数)/u.test(after))continue;
    return {index:i,0:text[i]};
  }
  return null;
}

module.exports={maskInspectionGrades,maskIncidentDates,readFields,vehicleParts,verifiedFields,shortFamilySpan,modelGap,labelledFacts,rangeEditionPattern};
