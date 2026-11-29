'use strict';
(function(root){
// All amounts already use 万. Keep the exact same rounding and range choice for display and speech.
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
  if(!fraction||!Number.isSafeInteger(Number(whole)))return s;
  return integer(Number(whole))+'点'+Array.from(fraction,d=>digits[d]).join('');
}
function spoken(low,high){const p=parts(low,high);return p.length?p.map(readFixed).join('到')+'万':''}
const api={parts,spoken};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.QuoteAmount=api;
})(globalThis);
