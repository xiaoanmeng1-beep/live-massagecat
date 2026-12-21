'use strict';
(function(root){
// All inputs use 万. The two-decimal display and the valuation itself never
// depend on how we phrase the approximate range for speech.
function parts(low,high){
  if(!Number.isFinite(low)||!Number.isFinite(high)||low<=0||high<low)return [];
  return (low===high?[low]:[low,high]).map(n=>n.toFixed(2));
}
const digits='零一二三四五六七八九';
function integer(n){
  if(n<10)return digits[n];
  for(const [scale,unit] of [[1e8,'亿'],[1e4,'万'],[1000,'千'],[100,'百'],[10,'十']]){
    if(n<scale)continue;
    const lead=Math.floor(n/scale),rest=n%scale;
    return (scale===10&&lead===1?'':integer(lead))+unit+
      (rest?(rest<scale/10?'零':'')+(rest>=10&&rest<20?'一':'')+integer(rest):'');
  }
}
function readFixed(s){
  const [whole,fraction]=s.split('.');
  if(!Number.isSafeInteger(Number(whole)))return s;
  if(!fraction)return integer(Number(whole));
  return integer(Number(whole))+'点'+Array.from(fraction,d=>digits[d]).join('');
}
function spoken(low,high){const p=parts(low,high);return p.length?p.map(readFixed).join('到')+'万':''}
// Round the normal range only, never a bill or a model's damage estimate.
// Work in hundreds of yuan so half steps tie outwards (8.55–9.48 → 8.5–9.5).
// Preserve small and narrow ranges rather than rounding a price to zero or
// turning distinct endpoints into a single amount.
function voiceRange(low,high){
  const exact=[...new Set(parts(low,high))].map(s=>Number(s.replace('.','')));
  if(!exact.length)return {text:'',hint:''};
  const [lo,hi]=exact;
  if(lo<100){
    const yuan=exact.map(n=>n*100);
    return {text:yuan.map(integer).join('到')+'块',hint:yuan.join('到')+'元'};
  }
  const rounded=hi-lo>=10?[Math.floor((lo+4)/10)*10,Math.floor((hi+5)/10)*10]:exact;
  const values=rounded.map(n=>String(n/100));
  const changed=rounded.some((n,i)=>n!==exact[i]);
  return {text:values.map(readFixed).join('到')+'万',hint:changed?values.join('到')+'万':''};
}
function conversational(low,high){return voiceRange(low,high).text}
// Use the already-rounded spoken amount, never round the valuation again.
// 4.3—5 万 → 四万三到五万. Keep narrow ranges and prices in yuan exact.
function chatPrice(spoken){
  if(spoken.endsWith('块'))return spoken.replace(/(^|到)二千/gu,'$1两千');
  if(!/^[零一二三四五六七八九十百千]+(?:点[一二三四五六七八九])?(?:到[零一二三四五六七八九十百千]+(?:点[一二三四五六七八九])?)?万$/u.test(spoken))return spoken;
  return spoken.slice(0,-1).split('到').map(v=>{
    const [whole,thousands='']=v.split('点');
    return (whole==='二'?'两':whole)+'万'+thousands;
  }).join('到');
}
function mileageText(value,approximate){
  if(!Number.isFinite(value)||value<=0||value>100)return '';
  const km=Math.round(value*10000);
  if(!km)return '';
  return integer(km).replace(/^二(?=[千百万元])/u,'两')+(approximate?'多':'')+'公里';
}
// Keep the complete sentence, not extracted numbers. Only a specific amount
// for the reduction counts; quoting the baseline or repair bill alone isn't one.
function hasDiscount(reply){
  const s=typeof reply==='string'?reply.normalize('NFKC'):'';
  if(s.includes('|'))return false;
  // Spoken ranges often omit the trailing 元: 少收3000到5000这样.
  const bareRange=/(?:少收|少卖|少给|少个|便宜|往下减|折价|扣掉|扣个|减掉|减个|少|扣|减)\s*(?:个|大约|大概|差不多)?\s*([1-9]\d{2,5})\s*(?:到|至|~|～|—|-)\s*([1-9]\d{2,5})(?=这样|左右|上下|[，。；,;！？!?\s]|$)/u.exec(s);
  if(bareRange&&Number(bareRange[1])<=Number(bareRange[2]))return true;
  const amount='[0-9零一二三四五六七八九十两][0-9零一二三四五六七八九十百千万两]*(?:[.点][0-9零一二三四五六七八九]+)?(?:十|百|千|万|块|元)';
  const change='(?:少(?!多)|减|扣|压价|折价|贬值|便宜|打折|低|降|掉价|差价)';
  return new RegExp(change+'[^，,。；;！？!?]{0,9}'+amount+'|'+amount+'(?:左右)?(?:的)?(?:折价|差价|损失|贬值)','u').test(s);
}
// Square brackets are catalogue search aliases, never a second spoken
// name. Keep official trim qualifiers like （进口） and the raw card intact.
function spokenSeries(name){
  const full=String(name||'').trim();
  return full.replace(/\[[^\]]*\]/gu,'').trim()||full;
}
const api={parts,spoken,conversational,chatPrice,mileageText,voiceRange,hasDiscount,spokenSeries};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.QuoteAmount=api;
})(globalThis);
