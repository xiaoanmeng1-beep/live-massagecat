'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {resolve}=require('node:path');
const {makeParser}=require('../live-parser');
const db=new DatabaseSync(resolve(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
const parse=makeParser(db,{today:()=>new Date(2026,10,29,12)});
after(()=>db.close());
const get=text=>parse({text});

test('纪念配置里的数字不是里程：缺当年配置保留五百万，真正的里程单独读取',()=>{
  for(const year of ['25年','25款']){
    const r=get(year+'朗逸五百万黑色 铁件原版原漆 更换大灯一个保险杠 7000公里');
    assert.equal(r.job?.input.modelId,'1869098');assert.equal(r.job.input.mileage,0.7);
    const alone=get(year+'朗逸五百万');
    assert.match(alone.job.reason,/未写里程/);assert.match(alone.job.car,/五百万版/);
  }
  const adjacent=get('23年朗逸星空五百万版 6万公里');
  assert.match(adjacent.job.car,/2023款.*星空五百万版/);assert.equal(adjacent.job.input.mileage,6);
  for(const text of ['25款朗逸新锐驾考版 7000公里','25款朗逸，预算五百万元','25款朗逸，跑了五百万公里'])
    assert.doesNotMatch(get(text).job.car,/五百万/);
});

test('车名和写出的配置都符合时优先年款；缺字段不捏造第二辆车',()=>{
  for(const year of ['21年','21款'])
    assert.equal(get(year+'东风风光S560 1.5T手动都市型 5万公里').job?.input.modelId,'1694101');
  for(const text of ['03款，奥迪A4，1.8T手动基本型，5万公里','03年奥迪A4 手动基本型 5万公里'])
    assert.equal(get(text).job?.input.modelId,'21009',text);
  assert.equal(get('14年朗逸手动风尚，14万公里').job.input.modelId,get('14款朗逸手动风尚，14万公里').job.input.modelId);
  assert.equal(get('03款奥迪A4 手动基本型，05年上牌，5万公里').job.input.registration,'2005-01');
});

test('真实失败样本：可确认的车系放行，共用短码、单写重名配置或两辆车不猜',()=>{
  assert.equal(get('25年ID3极智版，3.6万公里').job?.input.modelId,'1905414');
  for(const [year,text] of [[2021,'三缸奇骏21年'],[2017,'17年奇骏跑了8，原版没修']]){
    const r=get(text);assert.equal(r.job?.seriesName,'奇骏');assert.ok(r.job.car.startsWith(year+'款'));
  }
  for(const text of ['17年 C5 12万公里','25年极智版 3万公里','24年大通70多少钱','03款 奥迪A4和宝马3系 5万公里'])
    assert.equal(get(text).code,'AMBIGUOUS_SERIES',text);
});
