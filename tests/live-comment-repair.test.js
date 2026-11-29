'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const {resolve}=require('node:path'),{DatabaseSync}=require('node:sqlite'),{makeParser}=require('../live-parser');
const db=new DatabaseSync(resolve(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
const p=makeParser(db,{today:()=>new Date(2026,10,29,12)});
after(()=>db.close());
for(const [text,expected,km] of [
  ['13年改美瑞，跑了15万公里，还值几个主播',/2013款 凯美瑞/,15],
  ['13年销客 10w公里',/2013款 逍客/,10],
  ['10年大众菠萝自动二箱',/POLO.*自动/i,10],
  ['14年纳智捷U6，1.8T，12万三千公里',/优6.*1.8T/i,12.3],
  ['2024款 吉利耐力熊，36400公里，有快充，多少钱',/2024款 熊猫mini .*耐力熊/,3.64],
  ['哈佛H六 2.0 T 17年自动挡高配七万多公里多少钱？',/哈弗H6.*2.0.*自动/,7],
  ['12年奥迪a416万公里能卖多少钱',/奥迪A4 /,16],
  ['17年7月上牌2.0二驱马自达Cx一5，13万公里',/2017款 马自达CX-5 2.0L .*两驱/,13],
  ['2.0T 2017年金牛座 时尚版 10万公里能卖多钱',/2017款 金牛座 .*EcoBoost 245 时尚型/i,10],
])test('失败留言回归：'+text,()=>{
  const r=p({text});assert.match(r.job?.car||'',expected);assert.equal(r.job.input.mileage,km);
});
test('拆开里程不等于确定进口车；同时询问两辆车仍不直接报价',()=>{
  for(const text of ['14年奥迪A419万公里','18年的奥迪a610万公里多少钱'])
    assert.equal(p({text}).code,'AMBIGUOUS_SERIES',text);
  assert.equal(p({text:'13年改美瑞和日产蓝鸟哪个值钱 10万公里'}).ok,false);
});
