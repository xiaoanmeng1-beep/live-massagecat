'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {makeParser,QuoteBoard,attemptLiveMatch}=require('../live-board');
const db=new DatabaseSync(resolve(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
const parse=makeParser(db,{today:()=>new Date(2026,10,29,12)});
after(()=>db.close());

for(const [text,modelId,registration,mileage] of [
  ['17年十月别克新君威1.5T9年6.5万公里','1133099','2017-10',6.5],
  ['9年 别克新君威1.5T 17年10月 6.5万公里','1133099','2017-10',6.5],
  ['17年十月别克新君威1.5T 车龄9年 6.5万公里','1133099','2017-10',6.5],
  ['11年3月 理想L9 Max 24年5月 6万公里','1825277','2024-05',6],
  ['05年12月 理想L9 Max 24年 6万公里','1825277','2024-01',6],
  ['13款领克03 25款 1.5T 冠军版 4万公里','1906311','2025-01',4],
]){
  test('冲突年份使用目录支持的年月和车型：'+text,async()=>{
    const calls=[];
    const board=new QuoteBoard({holdMs:0,quote:async input=>{
      calls.push(input);return {ok:true,prices:{good:{low:1,high:2}}};
    }});
    const r=attemptLiveMatch(parse,board,{id:1,text,name:'测试'});
    assert.equal(r.ok,true,r.reason);
    await new Promise(setImmediate);
    assert.deepEqual(calls,[{modelId,registration,mileage,provinceId:'20',cityId:'20'}]);
    assert.deepEqual(board.snapshot().history[0].input,calls[0]);
  });
}
for(const [text,code] of [
  ['18年上牌君威1.5T 17年上牌 6万公里','DATE'],
  ['车龄9年 君威1.5T 6.5万公里','DATE'],
  ['11年3月 理想L9 Max 10年5月 6万公里','DATE'],
  ['18年卡罗拉和17年君威8万公里','AMBIGUOUS_SERIES'],
])test('没有能确定的年份或并非同一辆车：'+text,()=>{
  assert.equal(parse({text}).code,code);
});
