'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {DataStore}=require('../data-store');const {QuoteLearning,features}=require('../quote-learning');
const vehicle={name:'2019款 思域 1.5T 自动豪华',brandName:'本田',seriesName:'思域',catalogPrice:'13.99万',cityName:'广州'};
const input={mileage:6,registration:'2019-01'};
test('两平台训练一套通用规则，不按ID或来源分模型；先预测再纠错；重开保持',()=>{
  const store=new DataStore(':memory:');try{
    const model=new QuoteLearning(store),at=Date.UTC(2026,10,26);
    for(let i=0;i<100;i++) {
      const r={ok:true,cached:false,fetchedAt:at,provider:i%2?'guazi':'che300',prices:{good:{low:7,high:9}}};
      assert.equal(model.observe(vehicle,input,r,'sample-'+i),true);
    }
    const r=model.predict(vehicle,input,at);assert.ok(r.shadow);assert.ok(Math.abs(r.mid-8)<0.1,JSON.stringify(r));
    const v={...vehicle,id:'NEVER_SEEN',provider:'any'};
    assert.deepEqual(features(v,input,at),features(vehicle,input,at));
    const reopened=new QuoteLearning(store);assert.deepEqual(reopened.predict(vehicle,input,at),r);
    assert.ok(store.db.prepare('SELECT count(*) n FROM shadow_samples WHERE predicted_mid IS NOT NULL').get().n>=70);
    const n=model.state.count;
    for(const change of [{cached:true},{ok:false},{historicalFallback:true}])assert.equal(model.observe(vehicle,input,{ok:true,prices:{good:{low:7,high:9}},...change},'skip'),false);
    assert.equal(model.state.count,n);
    assert.equal(model.observe(vehicle,input,{ok:true,prices:{good:{low:7,high:9}}},'sample-1'),false);
  }finally{store.db.close();}
});
test('无指导价或未见过车可用共享特征学习，坏输入不污染模型',()=>{
  const store=new DataStore(':memory:');try{
    const model=new QuoteLearning(store);
    assert.equal(model.observe({},input,{ok:true,prices:{good:{low:7,high:9}}},'first'),true);
    assert.equal(model.observe(vehicle,{...input,mileage:NaN},{ok:true,prices:{good:{low:7,high:9}}},'bad'),false);
    assert.equal(model.observe(vehicle,input,{ok:true,prices:{good:{low:9,high:7}}},'reverse'),false);
    assert.equal(model.predict(vehicle,input),null);
  }finally{store.db.close();}
});

test('错误车型样本可撤销，按保留样本重建，不让错配继续污染共享模型',()=>{
  const store=new DataStore(':memory:');try{
    const model=new QuoteLearning(store),at=Date.UTC(2026,10,26);
    for(let i=0;i<35;i++)model.observe(vehicle,input,{ok:true,fetchedAt:at,prices:{good:{low:7,high:9}}},'good-'+i);
    model.observe(vehicle,input,{ok:true,fetchedAt:at,prices:{good:{low:50,high:60}}},'wrong');
    model.invalidate(['wrong']);assert.equal(model.state.count,35);
    assert.equal(store.db.prepare("SELECT count(*) n FROM shadow_samples WHERE sample_key='wrong'").get().n,0);
    assert.ok(Math.abs(model.predict(vehicle,input,at).mid-8)<0.1);
  }finally{store.db.close();}
});

test('V2 前瞻对照：先记录两套预测再学习；回填旧报价不冒充预测，撤销后重建且可重启',()=>{
  const store=new DataStore(':memory:');try{
    let learner=new QuoteLearning(store);const at=Date.UTC(2026,10,26);
    const add=(id,mid,backfill=false)=>learner.observe(vehicle,input,{ok:true,learningBackfill:backfill,fetchedAt:at,prices:{good:{low:mid*.9,high:mid*1.1}}},id);
    for(let i=0;i<32;i++)add('history-'+i,8,true);
    const prev=learner.predictCandidate(vehicle,input,at);assert.ok(Math.abs(prev-8)<.02);
    const v1=learner.predictLegacy(vehicle,input,at).mid;
    add('new',40);
    const pair=store.db.prepare('select v.predicted_mid v2,s.predicted_mid v1 from shadow_samples s join shadow_retention_v2 v using(sample_key) where sample_key=?').get('new');
    assert.equal(pair.v2,prev);assert.equal(pair.v1,v1);
    assert.equal(store.db.prepare('select count(predicted_mid) n from shadow_retention_v2').get().n,1);
    assert.equal(add('new',80),false);const after=learner.predictCandidate(vehicle,input,at);assert.ok(after>prev);
    learner=new QuoteLearning(store);assert.ok(Math.abs(learner.predictCandidate(vehicle,input,at)-after)<1e-8);
    learner.invalidate(['new']);assert.equal(learner.candidate.count,32);
    assert.ok(Math.abs(learner.predictCandidate(vehicle,input,at)-prev)<1e-8);
    assert.equal(store.db.prepare('select count(*) n from shadow_retention_v2 where sample_key=?').get('new').n,0);
  }finally{store.db.close()}
});

test('旧库首启：只从能唯一对应的本地车型恢复品牌车系，旧行不伪造预测',()=>{
  const store=new DataStore(':memory:');try{
    let learner=new QuoteLearning(store);
    store.replaceBrands('passenger',[{id:'a',name:'本田',initial:'H'}]);store.replaceSeries('passenger','a',[{id:'s',name:'思域'}]);
    store.replaceModels('passenger','a','s',[{id:'101',year:'2019',name:vehicle.name,minRegistrationYear:'2019',maxRegistrationYear:'2026'}]);
    for(let i=0;i<35;i++)learner.observe(vehicle,input,{ok:true,prices:{good:{low:7,high:9}}},'guazi:dealer:20:20:101:2019-01:6:'+i);
    store.db.exec('drop table shadow_retention_v2');learner=new QuoteLearning(store);
    assert.equal(learner.candidate.count,35);
    const row=store.db.prepare('select count(*) n,count(predicted_mid) forecasts,min(make) make,min(series) series from shadow_retention_v2').get();
    assert.deepEqual({...row},{n:35,forecasts:0,make:'本田',series:'思域'});
  }finally{store.db.close()}
});

test('品牌与车系各自学习、少样本收缩；减掉一个样本等价于从未训练过它',()=>{
  const {RetentionShadow}=require('../quote-retention'),m=new RetentionShadow(),at=Date.UTC(2026,10,26),x=features(vehicle,input,at);
  for(let i=0;i<70;i++){m.add(x,'A','常见高价',12);m.add(x,'A','常见低价',3)}
  const shared=m.predict(x,'A','新车系');
  m.add(x,'A','罕见低价',3);
  const sparse=m.predict(x,'A','罕见低价');
  assert.ok(m.predict(x,'A','常见低价')<sparse&&sparse<shared&&shared<m.predict(x,'A','常见高价'));
  m.add(x,'A','罕见低价',3,-1);assert.ok(Math.abs(m.predict(x,'A','新车系')-shared)<1e-8);
});
