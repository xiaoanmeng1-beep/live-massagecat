'use strict';
// Resolve pronunciation on whole phrases. Do not mutate the parser's shared
// pinyin-pro dictionary. Only literal Han is rewritten at the TTS boundary.
const {segment,polyphonic}=require('pinyin-pro');
const opts={toneType:'num',toneSandhi:false,type:'array'};
const cache=new Map();
function sounds(c){
  if(!cache.has(c))cache.set(c,polyphonic(c,opts)[0]);
  return cache.get(c);
}
// Use familiar single-reading syllables only; never feed Latin pinyin to TTS.
const phones=new Map();
// Prefer common syllable carriers, then use the GB2312 level-one repertoire.
function index(c){
 const a=sounds(c);if(a.length===1&&!phones.has(a[0]))phones.set(a[0],c);
}
for(const c of '常掌航形虫仲环月到掉条沙折华画平凭田片才财回同齐换根耕共灌近紧急招找赵照督度亮楚辽式')index(c);
let indexed=false;
function carrier(tone){
 if(!indexed&&!phones.has(tone)){
  indexed=true;
  const decoder=new TextDecoder('gbk');
  const bytes=[];
  for(let hi=0xb0;hi<=0xd7;hi++)for(let lo=0xa1;lo<=(hi===0xd7?0xf9:0xfe);lo++)bytes.push(hi,lo);
  for(const c of decoder.decode(Uint8Array.from(bytes)))index(c);
 }
 return phones.get(tone);
}
// Domain boundaries take precedence over accidental words such as 年长 in
// 一九年长安, 八行 in 一万八行不行, and 为主 in 为主播点赞.
const domain={
 '飞行家':'- xing2','旅行家':'- xing2','调没调表':'tiao2 - tiao2','长安':'chang2','长城':'chang2','长途':'chang2','长期':'chang2','长轴':'chang2','长续航':'chang2',
 '车长':'- chang2','多长':'- chang2','店长':'- zhang3','队长':'- zhang3','厂长':'- zhang3',
 '行驶':'xing2','行车':'xing2','行不行':'xing2 - xing2','还行':'- xing2','行吗':'xing2','不行':'- xing2',
 '二手车行':'- - - hang2','银行车贷':'- hang2','车行老板':'- hang2','做这行':'- - hang2','为主播':'-',
 '还清':'huan2','还款':'huan2','还贷':'huan2','还钱':'huan2','还完贷款':'huan2',
 '倒车':'dao4','排量':'-','调价':'tiao2','调表':'tiao2','调校':'tiao2 jiao4',
 '降价':'jiang4','划痕':'hua2','折价':'zhe2','折旧':'zhe2','出险':'-','车况':'-'
};
const split=new RegExp('('+Object.keys(domain).sort((a,b)=>b.length-a.length).join('|')+')','gu');
function emit(word,tones,force){
 return Array.from(word,(c,i)=>{
  const tone=tones[i];
  if(!tone||tone==='-'||tone.endsWith('0'))return c;
  const choices=sounds(c);
  if(choices.length<2||!choices.includes(tone)||(!force&&(choices[0].slice(0,-1)===tone.slice(0,-1)||/^[一不的了个地得为着过还只更有都分要给吗干量]$/u.test(c))))return c;
  return carrier(tone)||c;
 }).join('');
}
function resolve(text,protectedNames){
 return text.replace(/[\u4e00-\u9fff]+/gu,run=>run.split(split).map((word,i)=>{
  if(!word)return '';
  if(i%2)return emit(word,domain[word].split(' '),true);
  const changed=segment(word,opts).map(({origin,result})=>{
   if(origin.length<2||/^(为主|同行|年长|只有|只是|更好|这个|那个)$/u.test(origin))return origin;
   const tones=result.match(/[a-zü]+[0-5]/gu);
   return tones?.length===origin.length?emit(origin,tones,false):origin;
  }).join('');
  if(changed===word||!protectedNames?.size)return changed;
  const chars=[...changed];
  for(let i=0;i<word.length;i++){
   if(chars[i]===word[i])continue;
   for(let start=0;start<=i;start++){
    for(let end=Math.max(start+2,i+1);end<=word.length;end++){
     if(protectedNames.has(word.slice(start,end))){chars[i]=word[i];break}
    }
    if(chars[i]===word[i])break;
   }
  }
  return chars.join('');
 }).join(''));
}
module.exports={resolve};
