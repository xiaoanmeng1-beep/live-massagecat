'use strict';
const {test,after}=require('node:test'),a=require('node:assert/strict'),p=require('node:path');
const {DatabaseSync}=require('node:sqlite'),{makeParser,QuoteBoard,attemptLiveMatch}=require('../live-board');
const db=new DatabaseSync(p.resolve(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
after(()=>db.close());
const parse=makeParser(db,{today:()=>new Date(2026,10,29)});
const original='2013年首次新车上牌，GT，宝马5系，棕色，76000公里，大概多少钱可以入手？谢谢主播！';
const turn=()=>new Promise(r=>setImmediate(r));
for(const [expression,expected,year] of [
 ['GT，宝马5系','宝马5系GT(进口)',2013],['宝马5系，GT','宝马5系GT(进口)',2013],['宝马5系GT','宝马5系GT(进口)',2013],
 ['gt   宝马 5系','宝马5系GT(进口)',2013],['宝马5系 gt','宝马5系GT(进口)',2013],
 ['GT，宝马3系','宝马3系GT(进口)',2013],['宝马3系，GT','宝马3系GT(进口)',2013],
 ['GT，斯柯达柯迪亚克','柯迪亚克GT',2019],['斯柯达柯迪亚克，GT','柯迪亚克GT',2019],
 ['宝马5系','宝马5系',2013]
]){
 test('报价使用真实目录车型，不只断言解析成功：'+expression,async()=>{
  const text=original.replace('GT，宝马5系',expression).replace('2013',String(year));
  const calls=[],b=new QuoteBoard({holdMs:0,quote:async input=>{calls.push(input);return {ok:true,prices:{good:{low:1,high:2}}}}});
  const r=attemptLiveMatch(parse,b,{id:931,room:'r',text});a.equal(r.ok,true,JSON.stringify(r));await turn();a.equal(calls.length,1);
  const model=db.prepare('select s.name from models m join series s on s.category=m.category and s.brand_id=m.brand_id and s.id=m.series_id where m.id=?').all(calls[0].modelId);
  a.ok(model.some(v=>v.name===expected));a.equal(b.history[0].seriesName,expected);a.equal(calls[0].registration,year+'-01');a.equal(calls[0].mileage,7.6);
 });
}
for(const expression of ['昊铂GT和宝马5系','昊铂 GT，宝马5系','宝马5系，昊铂GT','GT，宝马5系和奥迪A6L','宝马5系或者宝马3系GT']){
 test('真正两辆车不入队：'+expression,()=>{const r=parse({text:original.replace('GT，宝马5系',expression)});a.equal(r.ok,false);a.ok(['AMBIGUOUS_SERIES','MULTIPLE_CARS'].includes(r.code),JSON.stringify(r))});
}
test('长词的一部分不得变成GT，缺失后缀不得凭空升级',()=>{
 for(const s of ['GTX，宝马5系','宝马5系，GTS','宝马5系','宝马5系，棕色']){
  const r=parse({text:original.replace('GT，宝马5系',s)});a.notEqual(r.job?.seriesName,'宝马5系GT(进口)',s);
 }
});
