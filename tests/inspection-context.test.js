'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const {resolve}=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {makeParser,QuoteBoard,attemptLiveMatch}=require('../live-board');
const db=new DatabaseSync(resolve(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
const parse=makeParser(db,{today:()=>new Date(2026,10,29,12)});
after(()=>db.close());

for(const [text,id,registration,mileage] of [
  ['21年宝来1.5L最低配自动，23年上牌，7 万多公里。查博士S级','1678446','2023-01',7],
  ['21年宝来1.5L最低配，23年上牌，7 万多公里。查博士S级','1678447','2023-01',7],
  ['21年宝来1.5L最低配自动，23年上牌，7 万多公里。','1678446','2023-01',7],
  ['23年上牌 21年宝来1.5L最低配自动 7万公里','1678446','2023-01',7],
  ['21年宝来上牌23年1.5L最低配自动 7万公里','1678446','2023-01',7],
  ['21年大众宝来1.5L自动，23年8月上牌，7万公里。第三方检测报告：A级','1678446','2023-08',7],
  ['21年卡罗拉1.2T，23年五月上牌，8万公里。车况评级：B级','1525111','2023-05',8],
  ['23年上牌奔驰S级 7万公里 查博士A级','1838150','2023-01',7],
  ['检测奔驰S级，23年7万公里','1838150','2023-01',7],
]){
  test('检测评级与车型、上牌日期分别取值：'+text,async()=>{
    const calls=[],board=new QuoteBoard({holdMs:0,quote:async input=>{
      calls.push(input);return {ok:true,prices:{good:{low:1,high:2}}};
    }});
    const r=attemptLiveMatch(parse,board,{id:1,name:'测试观众',text});
    assert.equal(r.ok,true,r.reason);
    await new Promise(setImmediate);
    assert.deepEqual(calls.map(x=>[x.modelId,x.registration,x.mileage]),[[id,registration,mileage]]);
    assert.equal(board.snapshot().history[0].input.modelId,id);
  });
}

for(const [text,code] of [
  ['查博士S级','CHAT'],
  ['21年宝来和奔驰S级 7万公里','AMBIGUOUS_SERIES'],
  ['21年宝来1.5L最低配自动，23年上牌，7万公里。查博士S级。和奔驰S级比哪个好','AMBIGUOUS_SERIES'],
  ['21年上牌宝来1.5L，23年上牌7万公里','DATE'],
  ['上牌21年宝来1.5L，23年上牌7万公里','DATE'],
  ['21年9月宝来1.5L，23年上牌7万公里','DATE'],
  ['21年宝来1.5L，20年上牌7万公里','DATE'],
]){
  test('保留实际的多车和日期冲突，不为独立评级报价：'+text,()=>{
    const r=parse({text});
    assert.equal(r.ok,false);assert.equal(r.code,code);
  });
}
