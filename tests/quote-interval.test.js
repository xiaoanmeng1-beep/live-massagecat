'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {DataStore}=require('../data-store');
const {QuoteLearning,features,MAX_SAMPLES}=require('../quote-learning');
const {holdout,saved,score,accuracyTarget}=require('../scripts/compare-quote-learning.cjs');
const v={name:'思域 自动',brandName:'本田',seriesName:'思域',catalogPrice:'15',cityName:'广州'};
const input={mileage:8,registration:'2018-03'},at=Date.UTC(2026,10,29);
const res=(low,high,extra)=>({ok:true,fetchedAt:at,prices:{good:{low,high}},...extra});
function run(fn){const s=new DataStore(':memory:');try{fn(new QuoteLearning(s),s)}finally{s.db.close()}}
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
test('同中点的宽、窄区间学出不同两端；未见车系无需接口也能预测',()=>run(m=>{
  for(let i=0;i<100;i++){
    m.observe(v,input,res(4,8),'a'+i);
    m.observe({...v,seriesName:'家用'},input,res(5.9,6.1),'b'+i);
  }
  const wide=m.predict(v,input,at),tight=m.predict({...v,seriesName:'家用'},input,at);
  assert.ok(wide.low<4.3&&wide.high>7.8);assert.ok(tight.low>5.7&&tight.high<6.3);
  const unseen=m.predict({brandName:'新品牌',seriesName:'新系列'},input,at);
  assert.ok(unseen.low>0&&unseen.high>=unseen.low&&Number.isFinite(unseen.high));
}));
test('先预测后存档；学习一端变化不拖动另一端；撤销/重启一致',()=>run((m,s)=>{
  for(let i=0;i<30;i++)m.observe(v,input,res(4,8,{learningBackfill:true}),'old'+i);
  const initial=m.predict(v,input,at),direct=m.predictDirect(v,input,at);assert.equal(saved(s.db,at).length,0);
  for(const flag of ['shadow','cached','historicalFallback'])assert.equal(m.observe(v,input,res(1,100,{[flag]:true}),'bad'),false);
  m.observe(v,input,res(4,12),'new');
  assert.equal(m.observe(v,input,res(1,200),'new'),false);
  const [row]=saved(s.db,at);assert.equal(row.pred[2].low,direct.low);assert.equal(row.pred[2].high,direct.high);
  assert.equal(row.pred[3].low,initial.low);assert.equal(row.pred[3].high,initial.high);
  // Repeating the lower target also reduces ridge shrinkage slightly. Compare
  // to a head with the same 31 low labels but no increase of the high label.
  const {IntervalShadow}=require('../quote-interval'),control=new IntervalShadow(),x=features(v,input,at);
  for(let i=0;i<31;i++)control.add(x,v.brandName,v.seriesName,4,8);
  const now=m.predict(v,input,at),reference=control.predict(x,v.brandName,v.seriesName);
  close(m.predictDirect(v,input,at).low,reference.low);assert.ok(now.high>reference.high);
  const restored=new QuoteLearning(s);close(restored.predict(v,input,at).high,now.high);
  restored.invalidate(['new']);const undo=restored.predict(v,input,at);
  close(undo.low,initial.low);close(undo.high,initial.high);assert.equal(saved(s.db,at).length,0);
}));
test('存储失败不训练也不留下预测，旧数据迁移不编造历史成绩',()=>run((m,s)=>{
  for(let i=0;i<35;i++)m.observe(v,input,res(4,8),'old'+i);
  s.db.exec('DROP TABLE shadow_interval_v3');m=new QuoteLearning(s);
  assert.equal(saved(s.db,at).length,0);
  const before=m.predict(v,input,at);assert.ok(before);
  s.db.exec("CREATE TRIGGER reject_forecast BEFORE INSERT ON shadow_interval_v3 BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.throws(()=>m.observe(v,input,res(20,25),'failed'),/test/);
  assert.deepEqual(m.predict(v,input,at),before);
  assert.equal(s.db.prepare("SELECT count(*) n FROM shadow_samples WHERE sample_key='failed'").get().n,0);
}));
test('冻结回测：改测试集的答案不会改变任何预测，同一时间不拆分',()=>run((m,s)=>{
  for(let i=0;i<50;i++)
    m.observe(v,input,res(4,8,{learningBackfill:true,fetchedAt:at+Math.floor(i/3)}),'che300:20:20:'+i+':2018-03:8:'+i);
  const first=holdout(s.db,at+100);
  assert.equal(first.train,39);assert.equal(first.rows.length,11);
  assert.ok(first.rows.every(r=>r.novelInput&&r.novelModel));
  s.db.prepare('UPDATE shadow_samples SET actual_high=80 WHERE observed_at>=?').run(first.testStart);
  const second=holdout(s.db,at+100);
  assert.deepEqual(second.rows.map(r=>r.pred),first.rows.map(r=>r.pred));assert.equal(second.rows[0].hi,80);
  assert.ok(score(second.rows)[2].上限中位误差元>700000);
}));
test('以接口区间宽度的10%为两端各自的容差；越界、零宽和缺报',()=>{
  const row=(low,high)=>({lo:4.2,hi:4.8,pred:[null,null,null,{low,high}]});
  assert.deepEqual(accuracyTarget([row(4.14,4.86),row(4.2,4.8),row(4.135,4.865),row(4.2,4.861),{lo:4.2,hi:4.8}]),
    {hits:2,total:5,rate:.4});
  assert.equal(accuracyTarget([{...row(4,4),lo:4,hi:4},{...row(4,4.001),lo:4,hi:4}]).hits,1);
  assert.deepEqual(accuracyTarget([]),{hits:0,total:0,rate:null});
});
test('同一新款多次报价只算一次首报，区分新配置和整个新车系',()=>run((m,s)=>{
  for(let i=0;i<50;i++){
    const id=i<40?'1':i<46?'2':'3';
    m.observe(i<46?v:{...v,brandName:'同名车系的其他品牌'},input,res(4,8,{learningBackfill:true,fetchedAt:at+i}),'che300:20:20:'+id+':2018-03:8:'+i);
  }
  const {rows}=holdout(s.db,at+50);assert.equal(rows.length,10);
  assert.equal(rows.filter(r=>r.novelModel).length,10);
  assert.equal(rows.filter(r=>r.firstNewModel).length,2);
  assert.equal(rows.filter(r=>r.novelFamily).length,4);
}));
test('满容量逐出旧记录和预测，两端参数与重新打开一致',()=>run((m,s)=>{
  const json=JSON.stringify(features(v,input,at)),n=MAX_SAMPLES;
  const sample=s.db.prepare('INSERT INTO shadow_samples VALUES(?,?,?,?,?,NULL,NULL)');
  const meta=s.db.prepare('INSERT INTO shadow_retention_v2 VALUES(?,?,?,NULL)');
  s.transaction(()=>{for(let i=0;i<n;i++){sample.run('old'+i,at+i,json,i===0?1:4,i===0?50:8);meta.run('old'+i,'本田','思域')}});
  s.db.exec("INSERT INTO shadow_interval_v3 VALUES('old0',1,50,1,50,1,50)");
  m=new QuoteLearning(s);m.observe(v,input,res(4,9,{fetchedAt:at+n}),'latest');
  assert.equal(m.interval.lower.count,n);assert.equal(m.interval.upper.count,n);
  assert.equal(m.refs.rows.size,n);assert.ok(!m.refs.rows.has('old0')&&m.refs.rows.has('latest'));
  assert.equal(s.db.prepare("SELECT count(*) n FROM shadow_interval_v3 WHERE sample_key='old0'").get().n,0);
  const p=m.predict(v,input,at),restored=new QuoteLearning(s).predict(v,input,at);
  close(p.low,restored.low);close(p.high,restored.high);
}));

test('近邻同时考虑车况输入和报价日期，无同系可用相近车，差异大的影响更小',()=>{
  const {ComparableQuotes}=require('../quote-comparables'),refs=new ComparableQuotes();
  const x=features(v,input,at),far=features({...v,catalogPrice:'65',name:'四驱 纯电'}, {registration:'2025-11',mileage:1},at);
  refs.remember('close-old',x,'甲','兄弟车系',4,8,at-365*86400000);
  refs.remember('close-new',x,'甲','兄弟车系',4.2,8.2,at);
  refs.remember('far',far,'乙','远车',20,30,at);
  const choices=refs.nearest(x,'甲','新车系',at);
  assert.deepEqual(choices.map(c=>c.row.key),['close-new','close-old','far']);
  const baseline={predict:()=>({low:3,high:6,mid:4.5,shadow:true})};
  const blank=new ComparableQuotes().predict(baseline,x,'甲','新车系',at);
  const p=refs.predict(baseline,x,'甲','新车系',at);assert.equal(blank.low,3);assert.ok(p.low>blank.low&&p.high>blank.high&&p.low<p.high);
});
test('真实新报价事务成功后才成为参照；相同款的首次预测只标一次且旧记录不补成绩',()=>run((m,s)=>{
  for(let i=0;i<32;i++)m.observe(v,input,res(4,8,{learningBackfill:true}),'che300:20:20:101:2018-03:8:'+i);
  const other={...v,seriesName:'新车系'},k1='guazi:dealer:20:20:102:2018-03:8:1',k2='guazi:dealer:20:20:102:2018-03:8:2';
  const prior=m.predict(other,input,at);
  assert.equal(m.observe(other,input,res(2,4),k1),true);assert.ok(m.refs.rows.has(k1));
  const newer=m.predict(other,input,at);assert.ok(newer.low<prior.low);
  m.observe(other,input,res(2.1,4.1),k2);
  const rows=saved(s.db,at);assert.equal(rows.length,2);
  assert.deepEqual(rows.map(r=>r.firstNewModel),[true,false]);assert.deepEqual(rows.map(r=>r.novelFamily),[true,false]);
  assert.equal(rows[0].pred[3].low,prior.low);assert.equal(rows[1].pred[3].low,newer.low);
  const n=m.refs.rows.size;s.db.exec("CREATE TRIGGER bad_v4 BEFORE INSERT ON shadow_comparables_v4 BEGIN SELECT RAISE(ABORT,'test V4'); END");
  assert.throws(()=>m.observe(other,input,res(1,2),'new-failed'),/test V4/);assert.equal(m.refs.rows.size,n);assert.ok(!m.refs.rows.has('new-failed'));
  m.invalidate([k1,k2]);assert.ok(!m.refs.rows.has(k1)&&!m.refs.models.has('102'));close(m.predict(other,input,at).low,prior.low);
}));
