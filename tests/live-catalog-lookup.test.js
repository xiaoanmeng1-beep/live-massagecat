'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DataStore}=require('../data-store');
const {GuaziService}=require('../guazi-service');
const {QuoteAccountPool}=require('../quote-account-pool');
const {makeParser}=require('../live-parser');
const {LiveModelRecovery,readHint}=require('../app/live-model-match');
const {LiveCatalogLookup}=require('../app/live-catalog-lookup');

const tick=()=>new Promise(setImmediate);
const brand={id:'40',name:'本田',initial:'H'},family={id:'388',name:'思域'};
const trim=(id,year,name)=>({id,year,name:year+'款 思域 '+name,minRegistrationYear:year,maxRegistrationYear:year});
const old=trim('1231162','2019','220TURBO CVT劲动版 国V');
const added=trim('1212345','2021','220TURBO CVT劲动版 国VI');
function fixture(t,{withBrand=true,withFamily=true,withGuazi=false,timeoutMs}={}){
  const store=new DataStore(':memory:');
  t.after(()=>store.db.close());
  store.replaceRegions([{id:'20',name:'广东',cities:[{id:'20',name:'广州'},{id:'50',name:'深圳'}]}]);
  if(withBrand){
    store.replaceBrands('passenger',[brand]);
    store.replaceSeries('passenger',brand.id,[{id:'400',name:'飞度'},...(withFamily?[family]:[])]);
    if(withFamily)store.replaceModels('passenger',brand.id,family.id,[old]);
  }
  const calls=[],jobs=[],progress=[],queries=[],logs=[];
  const dropdown={
    brands:async category=>(calls.push(['brands',category]),[brand]),
    series:async(c,b)=>(calls.push(['series',c,b]),[family,{id:'389',name:'思域(进口)'}]),
    models:async(c,b,s)=>(calls.push(['models',c,b,s]),s===family.id?[added]:[old])
  };
  const response={brands:{filterValue:{common:{H:[{id:'1196',name:'本田'}]}}},
    series:{filterValue:{tagList:[{id:'2711',name:'思域'},{id:'2712',name:'思域(进口)'}]}},
    cities:{common:{G:[{city_id:'81',name:'广州'}],S:[{city_id:'82',name:'深圳'}]}},
    models:{cheXingList:[{displayName:'2021款',fieldValue:'2021',filterValue:[
      {fieldValue:'190436',displayName:'2021款 220TURBO CVT劲动版 国VI'}]}]},
    quote:{priceBegin:60000,priceEnd:70000}};
  const service=new GuaziService({store,call:async(method,params)=>{
    queries.push({method,params});return {ok:true,data:response[method]};
  }});
  const catalog=new LiveCatalogLookup({store,dropdown,guazi:()=>withGuazi?service:null,timeoutMs});
  const parse=makeParser(store.db,{strictQuotes:true});
  const ctx={generation:1,room:'room',details:new Map(),
    awaitDetail(ref,id){const d={};this.details.set(id,d);return d},
    clearDetail(ref,id){this.details.delete(id)}};
  const supplied={原文:'思域',品牌:'本田',车系:'思域',modelId:'1231162',价格:100,里程:'8万公里'};
  let sent=0;
  const recovery=new LiveModelRecovery({db:store.db,parse,context:ctx,catalog,
    recognizer:()=>async text=>{sent++;return {ok:true,hint:readHint(JSON.stringify(supplied),text)}},
    log:(msg,info)=>logs.push([msg,info]),progress:(e,stage)=>progress.push(stage)});
  const run=(text='2021款本田思域跑了6万公里，深圳，能卖多少钱',id=1,failure={code:'NO_SERIES'})=>{
    const e={room:'room',id,text,userId:'u'+id,name:'观众'+id,intent:{route:'quote',ref:{id}}};
    return recovery.resolve(e,failure,j=>{jobs.push(j);return {ok:true,job:j}});
  };
  return {store,parse,run,ctx,sent:()=>sent,supplied,dropdown,calls,progress,jobs,logs,queries,service,response};
}
test('库里有品牌、车系和车款时不碰平台目录；缺品牌或缺车系只读对应下拉框、增量写回后重新估价',async t=>{
  for(const opts of [{},{withFamily:false},{withBrand:false}]){
    const f=fixture(t,opts);
    f.supplied.车系='思域';
    const before=f.parse({text:'2021款本田思域6万公里'});
    assert.ok(!before.ok||before.job.input.modelId!==added.id);
    const a=await f.run();
    assert.ok(a.ok,JSON.stringify([a,f.logs]));
    assert.equal(f.jobs.length,1);
    const j=f.jobs[0];
    assert.deepEqual(j.input,{modelId:added.id,mileage:6,registration:'2021-01',cityId:'50',provinceId:'20'});
    assert.equal(f.sent(),1);
    assert.deepEqual(f.progress,['豆包识别车型','平台复查车型','等待估价']);
    assert.equal(f.calls.some(x=>x[0]==='brands'),opts.withBrand===false);
    assert.deepEqual(f.calls.filter(x=>x[0]==='models').map(x=>x.at(-1)),[family.id]);
    assert.equal(f.parse({text:'2021款本田思域，里程8千公里'}).job?.input.modelId,added.id);
    assert.equal(f.parse({text:'2021款本田思域，里程8千公里'}).job?.input.mileage,.8);
    if(opts.withBrand!==false)assert.ok(f.store.getSeries('passenger',brand.id).some(s=>s.name==='飞度'));
    if(opts.withFamily!==false&&opts.withBrand!==false)
      assert.equal(f.store.getModels('passenger',brand.id,family.id)[0].name,old.name);
    assert.equal(f.store.timestamp('brands:passenger')>0,opts.withBrand!==false);
    const n=f.calls.length;
    await f.run('2021款思域3万公里多少钱',2);
    assert.equal(f.calls.length,n);assert.equal(f.jobs[1]?.input.mileage,3);
    assert.equal(f.progress.filter(x=>x==='平台复查车型').length,1);
  }
});
test('同车系并行复查只读一次目录，每条保留自己的用户、里程和城市',async t=>{
  const f=fixture(t);
  const results=await Promise.all([f.run(),f.run('广州，21款本田思域，实跑8万公里',2)]);
  assert.ok(results.every(r=>r.ok),JSON.stringify(results));
  assert.equal(f.calls.filter(x=>x[0]==='models').length,1);
  assert.deepEqual(f.jobs.map(j=>[j.id,j.userId,j.input.mileage,j.input.cityId]),
    [[1,'u1',6,'50'],[2,'u2',8,'20']]);
});
test('平台迟到、观众已更正或断开：原任务不二次入队，迟到的车300数据不写入',async t=>{
  for(const action of ['timeout','disconnect','correct']){
    const f=fixture(t,{timeoutMs:action==='timeout'?30:2000});
    let resolve;
    f.dropdown.models=()=>new Promise(done=>{resolve=done});
    const task=f.run();await tick();
    assert.ok(resolve);
    if(action==='disconnect')f.ctx.generation++;
    if(action==='correct')f.ctx.details.get(1).filled=true;
    if(action!=='timeout')resolve([added]);
    const result=await task;
    if(action==='timeout'){
      assert.match(result.operatorDetail,/超时/);
      resolve([added]);await tick();
    }else assert.ok(result.cancelled);
    assert.equal(f.jobs.length,0);
    assert.equal(f.store.getModels('passenger',brand.id,family.id).length,1);
  }
});
test('跨品牌、借另一款替换原车、没有原文证据时不启动目录补全',async t=>{
  const f=fixture(t,{withGuazi:true});
  for(const [text,source] of [['本田飞度2021款','飞度'],['2021款本田自动挡','自动挡'],['本田2021款','本田'],['这台车多少钱','思域']]){
    f.supplied.原文=source;
    assert.ok(!(await f.run(text)).ok);
  }
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.queries,[]);assert.deepEqual(f.jobs,[]);
});
test('下拉框是部分结果：忽略坏行、重复 ID 或换父级的 ID；不删除或覆盖本地目录',t=>{
  const {store}=fixture(t);
  const add=(family,rows)=>store.addCatalogFamily('passenger',brand,family,rows);
  assert.equal(add(family,[{...old,name:'错误名称'}]),0);
  assert.equal(add({id:'400',name:'飞度'},[old]),0);
  assert.equal(add({...family,name:'飞度'},[added]),0);
  assert.equal(add(family,[{...added,id:'gz-1-2-3'},{...added,minRegistrationYear:'未知'},{...added,year:'2022'}]),0);
  assert.equal(add(family,[old,added]),1);
  assert.equal(add(family,[old,added]),0);
  assert.deepEqual(store.getModels('passenger',brand.id,family.id).map(x=>x.name),[old.name,added.name]);
});
test('下拉框仍显示上一辆车的结果时，拒绝把别的车款录到目标车系',async t=>{
  const f=fixture(t);
  f.dropdown.models=async()=>[{...added,name:'2021款 飞度 CVT潮享版'}];
  const a=await f.run();
  assert.ok(!a.ok);
  assert.equal(f.jobs.length,0);
  assert.deepEqual(f.store.getModels('passenger',brand.id,family.id).map(m=>m.id),[old.id]);
});
test('多词车系不能只比较首个单词；瓜子只给配置名仍可用，明确写了其他车系就排除',()=>{
  const {makeTitleGuard}=require('../app/catalog-identity');
  const {nativeRows}=require('../app/guazi-native');
  const families=['Model 3','Model Y','Model Y L'].map((name,i)=>({id:String(i+1),name}));
  const matchY=makeTitleGuard(families[1],families);
  assert.ok(matchY('2023款 Model Y 后轮驱动版'));
  assert.ok(!matchY('2023款 改款 Model 3 后轮驱动版'));
  assert.ok(!matchY('2026款 MODEL Y L 六座版'));
  assert.ok(makeTitleGuard(families[2],families)('2026款 Model Y L 六座版'));
  const filterValue=['后轮驱动版','Model 3 后轮驱动版','Model Y L 六座版']
    .map((trim,i)=>({fieldValue:String(i+1),displayName:'2023款 '+trim}));
  const data={cheXingList:[{displayName:'2023款',fieldValue:'2023',filterValue}]};
  assert.deepEqual(nativeRows({id:7},families[1],data,families).map(m=>m.name),['2023款 Model Y 后轮驱动版']);
});
test('只有瓜子有车款：独立目录复核、账号池只选瓜子，价格走车商接口，缓存不占用车300 ID',async t=>{
  const f=fixture(t,{withGuazi:true});
  f.dropdown.models=async()=>[old];
  const matched=await f.run();
  assert.ok(matched.ok,JSON.stringify([matched,f.logs]));
  const input=f.jobs[0].input;
  assert.equal(input.modelId,'gz-1196-2711-190436');
  assert.equal(f.store.getModels('passenger',brand.id,family.id).length,1);
  const providers=[];
  const pool=new QuoteAccountPool({store:f.store,list:()=>['che300','guazi'].map(provider=>({id:provider,status:'authenticated',provider})),
    activate(){},count(){return 0},
    cache:(p,x)=>{assert.equal(p,'guazi');return f.service.getCached(x)},
    request:(a,x)=>{providers.push(a.provider);return f.service.quote(x)}});
  const quote=await pool.run(input);
  assert.equal(quote.ok,true,JSON.stringify(quote));
  assert.equal(quote.prices.good.low,6);
  assert.equal(quote.providerModel.id,'190436');
  assert.equal(f.queries.find(q=>q.method==='models').params.selectedCity,'82');
  assert.deepEqual(f.queries.filter(q=>q.method==='quote').map(q=>q.params),
    [{carId:190436,tagId:2711,cityId:82,roadHaul:60000}]);
  assert.equal((await pool.run(input)).cached,true);
  assert.deepEqual(providers,['guazi']);
  assert.equal(f.service.getCached({...input,modelId:'190436'}),null);
  assert.equal((await pool.run({...input,modelId:'gz-1196-2711-999999'})).ok,false);
  assert.equal(f.queries.filter(q=>q.method==='quote').length,1);
});
test('两边都没明确匹配时，不把可上牌年份当成车款，不改用最接近年份',async t=>{
  const f=fixture(t,{withGuazi:true});
  f.dropdown.models=async()=>[{...old,maxRegistrationYear:'2022'}];
  const res=await f.run('2022款思域，4万公里，多少钱');
  assert.ok(!res.ok,JSON.stringify(res));
  assert.equal(f.jobs.length,0);
  assert.equal(f.queries.filter(q=>q.method==='quote').length,0);
  assert.match(res.operatorDetail,/2022款/);
});
test('车300缺整条品牌时，瓜子目录独立复核跨年上牌，下一条未匹配仍说明具体车款',async t=>{
  const f=fixture(t,{withBrand:false,withGuazi:true});
  f.dropdown.brands=async()=>[{id:'40',name:'本田'}];
  Object.assign(f.supplied,{原文:'特斯拉 Y',品牌:'特斯拉',车系:'Model Y'});
  f.response.brands={filterValue:{common:{T:[{id:'102715',name:'特斯拉'}]}}};
  f.response.series={filterValue:{tagList:[{id:'162471',name:'Model Y'},{id:'164004',name:'Model Y L'}]}};
  f.response.models={cheXingList:[
    {displayName:'2024款',fieldValue:'2024',filterValue:[{fieldValue:'222280',displayName:'2024款 后轮驱动版'}]},
    {displayName:'2023款',fieldValue:'2023',filterValue:[
      {fieldValue:'222279',displayName:'2023款 后轮驱动版'},
      {fieldValue:'222281',displayName:'2023款 长续航全轮驱动版'}]},
    {displayName:'2022款',fieldValue:'2021',filterValue:[{fieldValue:'222282',displayName:'2022款 后轮驱动版'}]}
  ]};
  const text='特斯拉23款标续Y24年1月上牌5.8万整公里0出险两件局补左前门右后门都是局部补漆电池96双SS';
  const ok=await f.run(text);
  assert.ok(ok.ok,JSON.stringify(f.logs));
  assert.equal(f.jobs.length,1);
  const j=f.jobs[0];
  assert.equal(j.input.modelId,'gz-102715-162471-222279');
  assert.equal(j.input.registration,'2024-01');assert.equal(j.input.mileage,5.8);
  assert.match(j.car,/2023款 Model Y 后轮驱动版/);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM models').get().n,0);
  assert.equal((await f.service.resolve({...j.input,requiredModelYear:2024})).ok,false);
  const p=await f.service.resolve({...j.input,requiredModelYear:j.requiredModelYear});
  assert.deepEqual(p.params,{carId:222279,tagId:162471,cityId:81,roadHaul:58000});
  const saved=f.queries.length;
  const conflict=await f.run(text.replace('23款','22款'),2);
  assert.ok(!conflict.ok);
  assert.equal(f.jobs.length,1);assert.equal(f.queries.length,saved);
  assert.match(conflict.operatorDetail,/Model Y.*未找到2022款/);
});
