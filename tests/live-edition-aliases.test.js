'use strict';
const {test,after}=require('node:test'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const {makeParser,attemptLiveMatch}=require('../live-board'),{extractMileage}=require('../live-parser');
const db=new DatabaseSync(require('node:path').join(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
const p=makeParser(db,{today:()=>new Date(2026,10,29,15)});p.warm();after(()=>db.close());
for(const [text,car,date,km,id] of [
  ['宏光S1、5，6速21年的4万公里能卖多少',/2021款 五菱宏光 .*1\.5L S/,'2021-01',4],
  ['五菱宏光S1、5，6速21年的4万公里能卖多少',/2021款 五菱宏光 .*1\.5L S/,'2021-01',4],
  ['宏光 S1.5，6速21年的4万公里能卖多少',/2021款 五菱宏光 .*1\.5L S/,'2021-01',4],
  ['理念S1 2012年 4万公里',/理念S1 /,'2012-01',4],
  ['五菱宏光S3，21年4万公里',/五菱宏光S3 /,'2021-01',4],
  ['25年6月份 毛豆y 跑了两万六 黑色 右后门钣金前叶子板钣金 现在大概值多少',/Model Y 后轮驱动版/,'2025-06',2.6,'1922060'],
  ['25年9月 毛豆 Y L 跑了两万六',/Model Y L /,'2025-09',2.6,'1945130'],
  ['19高尔夫7代半液晶屏rline白色12万公里一件喷漆',/2019款 高尔夫 .*R-Line/,'2019-01',12],
  ['19年高尔夫 DSG R‑Line 12万公里',/2019款 高尔夫 .*DSG R-Line/,'2019-01',12],
  ['19年高尔夫手动 R Line 12万公里',/2019款 高尔夫 .*手动.*R-Line/,'2019-01',12],
  ['主播。13年的速腾GLI.2.0T的咋样？',/速腾 2.0TSI GLI/,'2013-01',10,'24907'],
  ['18年起亚kx1自动事故修复十万公里多少钱',/奕跑 .*自动/,'2018-01',10,'1156846'],
  ['13年。10月份的起亚k21.4手动三星。150000km。皮毛还可以，现在能值多少？',/起亚K2三厢 1.4L 手动/,'2013-10',15,'13939'],
  ['13款10月份的。起亚K2手动。1.4排量。三箱。150000km的。现在值多少钱？谢谢',/起亚K2三厢 1.4L 手动/,'2012-10',15,'13939'],
  ['21年荣放2.0 四驱风尚版 7万公里',/RAV4荣放 2.0L CVT四驱风尚版/,'2021-01',7,'1765184'],
  ['21年荣放双擎E+ 2.5 7万公里',/RAV4荣放双擎E\+/,'2021-01',7,'1765674']
]){
  test('原话进入报价队列：'+text,()=>{
    let job;const result=attemptLiveMatch(p,{admit:j=>{job=j;return {ok:true}}},{id:19,text});
    assert.ok(result.ok,result.reason);assert.match(job.car,car);assert.equal(job.input.registration,date);assert.equal(job.input.mileage,km);
    if(id)assert.equal(job.input.modelId,id);
    assert.match(db.prepare('select name from models where id=?').get(job.input.modelId).name,car);
  });
}
test('不把改装件、无关英文或闲聊当成车款；保留原有双车规则',()=>{
  for(const text of ['19年高尔夫舒适版，后装R-Line包围，12万公里','19年高尔夫舒适版，加装 R-Line 方向盘','19年高尔夫舒适版，装了airline音响']){
    const r=p({text});assert.ok(r.ok,r.reason);assert.doesNotMatch(r.job.car,/R-Line/i);
  }
  for(const text of ['买两斤毛豆','18年一界豪锐版的。','2018年起亚KX10自动十万公里','19年荣放和速腾哪个便宜'])assert.equal(p({text}).ok,false,text);
  const sedan=p({text:'2013年起亚K2两厢 手动 三箱油 15万公里'});assert.match(sedan.job.car,/两厢/);
  assert.equal(extractMileage('行驶两万六公里').value,2.6);
  assert.equal(extractMileage('跑了十万六 右门喷漆').value,10.6);
  assert.equal(extractMileage('跑了两万六 11万公里',{fallbackOnInvalid:true}).unresolved,true);
});
test('中文车系优先于紧跟的外品牌裸代号，但不吞掉第二辆车',()=>{
  for(const text of ['宏光和理念S1，21年的4万公里','宏光 和 S1，21年4万公里','宏光，理念S1，21年4万公里','宏光S1 哪个贵 21年4万公里']){
    const r=p({text});assert.equal(r.ok,false,text);assert.ok(['AMBIGUOUS_SERIES','MULTIPLE_CARS'].includes(r.code),text);
  }
  assert.equal(p({text:'19年高尔夫S1 跑了4万公里'}).job.seriesName,'高尔夫');
});
