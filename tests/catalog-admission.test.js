'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite'),{resolve}=require('node:path');
const {makeParser,QuoteBoard,attemptLiveMatch}=require('../live-board');
const {DataStore}=require('../data-store');
const db=new DatabaseSync(resolve(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
const today=()=>new Date(2026,10,29,12), parse=makeParser(db,{today});
after(()=>db.close());

// Verify the input passed to the quote function, not just a successful lookup.
for(const [text,car,registration,mileage] of [
  ['2025 款领克 03 1.5T DCT 冠军版 Pro 24 年 11月份上牌，39999公里',/2025款 领克03 1\.5TD DCT冠军版Pro/,'2024-11',3.9999],
  ['19年昂科威1.5T，8万公里',/2019款 昂科威 20T/,'2019-01',8],
  ['19年昂科威2.0T，8万公里',/2019款 昂科威 28T/,'2019-01',8],
  ['19年迈锐宝XL2.0t，4万公里',/2019款 迈锐宝XL .*550T/,'2019-01',4],
  ['suv吉利车18年8万公里1.8T自动挡能卖多少米',/2018款 博越 .*1\.8TD 自动/,'2018-01',8],
  ['18年吉利suv 1.8T自动挡 8万公里',/2018款 博越 .*1\.8TD 自动/,'2018-01',8],
  ['卡威SUV 2014年 8万公里',/卡威SUV/,'2014-01',8],
  ['逍客suv 11年10万公里',/2011款 逍客/,'2011-01',10],
  ['13年智跑17万公里',/2013款 智跑/,'2013-01',17],
  ['宝来19年新款10万公里3.8w能不能买',/2019款 宝来/,'2019-01',10],
  ['10年的奇骏5万公里',/2010款 奇骏/,'2010-01',5],
  ['2018款江西五十铃牧游侠柴油四驱越野车，八年六万公里。',/2018款 五十铃mu-X .*柴油.*四驱/,'2018-01',6],
  ['18年上塔纳8万公里',/2018款 桑塔纳/,'2018-01',8],
  ['18年哈佛m6自动白色能卖多少钱',/2018款 哈弗M6/,'2018-01',10],
]){
  test('报价队列收到正确车型和参数：'+text,async()=>{
    const calls=[],board=new QuoteBoard({holdMs:0,quote:async input=>{
      calls.push(input);return {ok:true,prices:{good:{low:1,high:2}}};
    }});
    const r=attemptLiveMatch(parse,board,{id:1,text,name:'样例'});assert.equal(r.ok,true,r.reason);
    await new Promise(setImmediate);assert.equal(calls.length,1);
    const input=calls[0];assert.equal(input.registration,registration);assert.equal(input.mileage,mileage);
    const row=db.prepare('select name from models where id=?').get(input.modelId);
    assert.match(row.name,car);assert.equal(board.snapshot().history[0].car,row.name);
  });
}
for(const text of ['领克 03万公里','领克 03年 8万公里','19年昂科威1.6T 8万公里',
  '吉利SUV 8万公里','SUV 18年8万公里1.8T 自动挡','18年哈佛m6和海马m6哪个好',
  '吉利独角兽SUV 18年8万公里1.8T自动挡','21年10月上牌捷途手动挡，37000公里现在多少钱',
  '12年赛欧手动挡','13年凯美瑞或天籁 16万公里']){
  test('不拿里程、车身类型或不明品牌线索错报：'+text,()=>assert.equal(parse({text}).ok,false));
}
test('陌生品牌：分开的数字按目录匹配；未知车身类型不当作已排除',()=>{
  const s=new DataStore(':memory:');
  try{
    s.replaceRegions([{id:'20',name:'广东',cities:[{id:'20',name:'广州'}]}]);
    s.replaceBrands('passenger',[{id:'b',name:'极川',initial:'J'}]);
    const families=[['a','极川07'],['b','云山SUV']];
    const load=f=>{s.replaceSeries('passenger','b',f.map(([id,name])=>({id,name})));
      f.forEach(([id,name],i)=>s.replaceModels('passenger','b',id,[{id:String(901+i),year:'2019',
        name:'2019款 '+name+(id==='a'?' 2.0L':' 1.5T')+' 自动 精英版',minRegistrationYear:'2018',maxRegistrationYear:'2021'}]));};
    load(families);
    const p=makeParser(s.db,{today});
    assert.equal(p({text:'19年极川 07 2.0L 5万公里'}).job?.input.modelId,'901');
    assert.equal(p({text:'极川SUV 19年1.5T自动 5万公里'}).job?.input.modelId,'902');
    load([...families,['c','北海']]);
    const ambiguous=makeParser(s.db,{today})({text:'极川SUV 19年1.5T自动 5万公里'});
    assert.equal(ambiguous.ok,false,JSON.stringify(ambiguous));
  }finally{s.db.close();}
});
