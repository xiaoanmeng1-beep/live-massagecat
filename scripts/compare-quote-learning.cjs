'use strict';
// Both modes are read-only. Default: predictions saved before learning each
// new platform response. --holdout: rebuild in memory, freeze, then evaluate
// every later record without updating from ANY answer in the test period.
const {DatabaseSync}=require('node:sqlite');
const path=require('node:path');
const {RetentionShadow}=require('../quote-retention');
const {IntervalShadow}=require('../quote-interval');
const {ComparableQuotes,identity}=require('../quote-comparables');
const {legacyRegression}=require('../quote-learning');
const labels=['V1 原区间','V2 中点＋历史平均相对宽度','V3 直接学两端','V4 相近车参照'];
// The allowance is 10% of the teacher's WIDTH, not 10% of each price.
// Zero-width answers require an exact match (up to floating-point noise).
function accuracyTarget(rows,j=3){
  const hits=rows.reduce((n,r)=>{
    const p=r.pred?.[j],eps=8*Number.EPSILON*Math.max(1,r.hi);
    const ok=p && Number.isFinite(p.low)&&Number.isFinite(p.high)&&p.low>0&&p.low<=p.high&&
      Number.isFinite(r.hi)&&r.lo>0&&r.hi>=r.lo&&Math.max(Math.abs(p.low-r.lo),Math.abs(p.high-r.hi))<=(r.hi-r.lo)*.1+eps;
    return n+Number(Boolean(ok));
  },0);
  return {hits,total:rows.length,rate:rows.length?hits/rows.length:null};
}
function quantile(values,fraction){
  values.sort((a,b)=>a-b);
  const i=(values.length-1)*fraction,lo=Math.floor(i);
  return values[lo]+(values[Math.ceil(i)]-values[lo])*(i-lo);
}
function score(rows){
  return labels.slice(0,rows[0]?.pred.length||0).map((name,j)=>{
    const low=[],high=[],pair=[],width=[];
    for(const {lo,hi,pred} of rows){
      const p=pred[j],l=Math.abs(p.low-lo),h=Math.abs(p.high-hi);
      low.push(l);high.push(h);pair.push((l+h)/2);width.push(Math.abs((p.high-p.low)-(hi-lo)));
    }
    const yuan=n=>Math.round(n*10000);
    return {模型:name,下限中位误差元:yuan(quantile(low,.5)),上限中位误差元:yuan(quantile(high,.5)),
      单车两端平均误差中位数元:yuan(quantile(pair,.5)),单车两端平均误差P90元:yuan(quantile([...pair],.9)),
      区间宽度中位误差元:yuan(quantile(width,.5))};
  });
}
const has=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
function saved(db,cutoff){
  if(!has(db,'shadow_interval_v3')||!has(db,'shadow_comparables_v4'))return [];
  return db.prepare(`SELECT s.actual_low lo,s.actual_high hi,v.*,c.low v4lo,c.high v4hi,c.novel_model,c.novel_family FROM shadow_samples s
    JOIN shadow_interval_v3 v USING(sample_key) JOIN shadow_comparables_v4 c USING(sample_key)
    WHERE s.observed_at<=? ORDER BY s.observed_at,s.rowid`).all(cutoff)
    .map(r=>({lo:r.lo,hi:r.hi,firstNewModel:r.novel_model===1,novelFamily:r.novel_family===1,
      pred:[{low:r.v1_low,high:r.v1_high},{low:r.v2_low,high:r.v2_high},{low:r.low,high:r.high},{low:r.v4lo,high:r.v4hi}]}));
}
function holdout(db,cutoff,trainThrough){
  if(!has(db,'shadow_samples'))return null;
  const join=has(db,'shadow_retention_v2');
  const rows=db.prepare(`SELECT s.sample_key,s.observed_at,s.actual_low lo,s.actual_high hi,s.features,
    ${join?'v.make,v.series':'NULL make,NULL series'} FROM shadow_samples s
    ${join?'LEFT JOIN shadow_retention_v2 v USING(sample_key)':''}
    WHERE s.observed_at<=? ORDER BY s.observed_at,s.rowid`).all(cutoff);
  let split=trainThrough==null?Math.floor(rows.length*.8):rows.filter(r=>r.observed_at<=trainThrough).length;
  while(split>0&&split<rows.length&&rows[split].observed_at===rows[split-1].observed_at)split--;
  if(split<30||split===rows.length)return null;
  const names=db.prepare(`SELECT DISTINCT b.name make,s.name series FROM models m
    JOIN brands b ON b.category=m.category AND b.id=m.brand_id
    JOIN series s ON s.category=m.category AND s.brand_id=m.brand_id AND s.id=m.series_id WHERE m.id=? LIMIT 2`);
  const cache=new Map(),trainInputs=new Set(),trainModels=new Set(),trainFamilies=new Set(),testModels=new Set();
  let legacy=legacyRegression.initial();
  const center=new RetentionShadow(),interval=new IntervalShadow(),refs=new ComparableQuotes(),out=[];
  // Learning curve: keep the test vehicles fixed; only change how many
  // earlier labels V3 has seen. Round both cut points to a timestamp boundary.
  let half=Math.floor(split/2);
  while(half>0 && rows[half].observed_at===rows[half-1].observed_at)half--;
  const earlier=half>=30?new IntervalShadow():null;
  for(const [i,r] of rows.entries()){
    const {input:inputKey,id}=identity(r.sample_key); // neither is a training feature
    if(r.make==null){
      if(id&&!cache.has(id)){const found=names.all(id);cache.set(id,found.length===1?found[0]:{});}
      r.make=cache.get(id)?.make||'';r.series=cache.get(id)?.series||'';
    }
    const x=JSON.parse(r.features),{make,series,lo,hi}=r;
    const family=make&&series?JSON.stringify([make,series]):null;
    if(i<split){
      legacy=legacyRegression.fit(legacy,x,lo,hi);
      center.add(x,make,series,(lo+hi)/2);interval.add(x,make,series,lo,hi);
      refs.remember(r.sample_key,x,make,series,lo,hi,r.observed_at);
      if(earlier && i<half)earlier.add(x,make,series,lo,hi);
      if(id)trainModels.add(id);if(inputKey)trainInputs.add(inputKey);
      if(family)trainFamilies.add(family);
    }else{
      out.push({lo,hi,novelInput:inputKey!=null&&!trainInputs.has(inputKey),novelModel:id!=null&&!trainModels.has(id),
        firstNewModel:!!id&&!trainModels.has(id)&&!testModels.has(id),novelFamily:!!family&&!trainFamilies.has(family),
        earlier:earlier?.predict(x,make,series),
        pred:[legacyRegression.predict(legacy,x),interval.baseline(center.predict(x,make,series)),interval.predict(x,make,series),refs.predict(interval,x,make,series,r.observed_at)]});
      if(id)testModels.add(id);
    }
  }
  return {train:split,earlyTrain:earlier?half:0,cutoff:rows.at(-1).observed_at,testStart:rows[split].observed_at,rows:out};
}
function run(){
  const args=process.argv.slice(2),dbFile=args.find(a=>!a.startsWith('--')),through=args.find(a=>a.startsWith('--through='))?.slice(10);
  const cutoff=through===undefined?Number.MAX_SAFE_INTEGER:Number(through);
  const trainArg=args.find(a=>a.startsWith('--train-through='))?.slice('--train-through='.length);
  const trainThrough=trainArg==null?null:Number(trainArg);
  if(!Number.isSafeInteger(cutoff)||cutoff<=0)throw Error('--through= 应为毫秒时间戳');
  if(trainThrough!=null&&(!Number.isSafeInteger(trainThrough)||trainThrough<=0||trainThrough>=cutoff))throw Error('--train-through= 应早于数据截止时间');
  const db=new DatabaseSync(dbFile||path.resolve(__dirname,'../data/valuation.sqlite'),{readOnly:true});
  const show=(title,rows)=>{console.log(title+'：'+rows.length+' 条');if(rows.length)console.table(score(rows));};
  const target=(name,rows)=>{
    const rates=[2,3].map(j=>{const {hits,total,rate}=accuracyTarget(rows,j);
      return labels[j]+'：'+(total?hits+'/'+total+'，'+(100*rate).toFixed(1)+'%':'暂无样本')});
    console.log(name+'（目标90%，两端各允许偏差为接口区间宽度的10%）：'+rates.join('；'));
  };
  try{
    if(args.includes('--holdout')){
      const run=holdout(db,cutoff,trainThrough);
      if(!run){console.log('历史样本不足以按时间留出对照。');return;}
      console.log('先训练 '+run.train+' 条，冻结后再测试；测试起点 '+new Date(run.testStart).toISOString()+'，数据截止 --through='+run.cutoff);
      show('全部后续报价',run.rows);
      show('其中训练未见同报价条件',run.rows.filter(r=>r.novelInput));
      show('其中训练未见该车型配置 ID',run.rows.filter(r=>r.novelModel));
      target('未见款型，每款只取第一笔',run.rows.filter(r=>r.firstNewModel));
      target('未见款型，按报价笔数',run.rows.filter(r=>r.novelModel));
      target('整个品牌＋车系未见，按报价笔数',run.rows.filter(r=>r.novelFamily));
      if(run.earlyTrain){
        console.log('同一批测试车，V3 增加历史训练量前后（不是上线后的成绩）');
        console.table([score(run.rows.map(r=>({...r,pred:[...r.pred.slice(0,2),r.earlier]})))[2],score(run.rows)[2]]
          .map((r,i)=>({...r,训练条数:i?run.train:run.earlyTrain})));
      }
    }else{
      const rows=saved(db,cutoff);show('真实新报价，四套预测均在学习本条前已记录',rows);
      if(rows.length){
        target('前瞻样本总体（含已见款型）',rows);
        target('前瞻：预测时参照库未见该款型',rows.filter(r=>r.firstNewModel));
        target('前瞻：预测时参照库未见整个车系',rows.filter(r=>r.novelFamily));
      }
      if(rows.length>=100){
        show('上一个 50 条',rows.slice(-100,-50));show('最近 50 条',rows.slice(-50));
      }
      if(!rows.length)console.log('尚无前瞻对照。历史回填不冒充实测；可用 --holdout 做离线时间留出。');
    }
  }finally{db.close();}
}
if(require.main===module)run();
module.exports={score,holdout,saved,accuracyTarget};
