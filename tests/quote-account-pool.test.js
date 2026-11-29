'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {DataStore}=require('../data-store');const {QuoteAccountPool}=require('../quote-account-pool');
function fixture(){
  const store=new DataStore(':memory:'),accounts=[{provider:'che300',id:'c',label:'C',status:'authenticated',n:0},{provider:'guazi',id:'g',label:'G',status:'authenticated',n:0}],trace=[];
  const args={store,list:()=>accounts,activate:a=>trace.push('activate:'+a.provider),cache:()=>null,count:a=>accounts.find(b=>b.id===a.id).n,
    request:async a=>{accounts.find(b=>b.id===a.id).n++;trace.push(a.provider);return {ok:true,provider:a.provider};}};
  const pool=new QuoteAccountPool(args);return {store,accounts,args,pool,trace};
}
test('10次车300→10次瓜子→车300，实际请求累计跨平台轮转且重开保留',async()=>{
  const f=fixture();try{
    for(let i=0;i<21;i++)await f.pool.run({forceRefresh:true});
    const providers=f.trace.filter(p=>!p.startsWith('activate:'));
    assert.deepEqual(providers,[...Array(10).fill('che300'),...Array(10).fill('guazi'),'che300']);
    assert.equal(f.pool.snapshot().roundSize,10);assert.equal(f.pool.snapshot().used,1);
    const restored=new QuoteAccountPool(f.args);assert.equal(restored.snapshot().used,1);assert.equal(restored.snapshot().current,'che300:c');
  }finally{f.store.db.close();}
});
test('升级时旧轮次已超过10次：缓存不动计数，下一笔实际请求先换账号',async()=>{
  const f=fixture();try{
    f.store.setSetting('quote.pool.v1',{current:'che300:c',used:14});
    const pool=new QuoteAccountPool(f.args);
    pool.cache=()=>({ok:true});
    assert.equal((await pool.run({})).cached,true);assert.equal(pool.snapshot().used,14);
    assert.equal((await pool.run({forceRefresh:true})).provider,'guazi');
    assert.deepEqual(f.accounts.map(a=>a.n),[0,1]);assert.equal(pool.snapshot().used,1);
  }finally{f.store.db.close();}
});
test('缓存不消耗次数，无备用账号继续用当前账号，不生成冷却',async()=>{
  const f=fixture();try{
    f.accounts.pop();for(let i=0;i<21;i++)await f.pool.run({forceRefresh:true});
    assert.equal(f.pool.state.used,21);assert.equal(f.accounts[0].status,'authenticated');
    f.pool.cache=()=>({ok:true,cached:true});for(let i=0;i<30;i++)await f.pool.run({});
    assert.equal(f.pool.state.used,21);assert.equal(f.accounts[0].n,21);
  }finally{f.store.db.close();}
});
test('先查两个平台本地精确报价：跨平台命中无需登录、不激活账号、不计次数；显式平台回归隔离',async()=>{
  for(const [current,available] of [['che300','guazi'],['guazi','che300']]){
    const f=fixture();try{
      f.pool.state.current=current+':'+(current==='guazi'?'g':'c');f.pool.state.used=9;
      f.accounts.forEach(a=>a.status='expired');const lookups=[];
      f.pool.cache=(provider,input)=>{lookups.push(provider);return provider===available&&input.mileage===10?{ok:true,cached:true,fetchedAt:1,prices:{good:{low:1,high:2}}}:null;};
      const cached=await f.pool.run({mileage:10});assert.equal(cached.provider,available);assert.equal(cached.fetchedAt,1);
      assert.deepEqual(lookups,[current,available]);assert.deepEqual(f.trace,[]);assert.equal(f.pool.state.used,9);
      assert.equal((await f.pool.run({mileage:11})).code,'AUTH_REQUIRED');
      assert.equal((await f.pool.run({mileage:10,forceRefresh:true})).code,'AUTH_REQUIRED');
      assert.equal((await f.pool.run({mileage:10},null,{provider:current})).code,'AUTH_REQUIRED');
      assert.deepEqual(f.trace,[]);
    }finally{f.store.db.close();}
  }
});
test('价/目录缺失不借另一平台补查；两个平台都限流后才停，同一平台不重复请求',async()=>{
  const f=fixture();try{
    let calls=0;f.pool.request=async()=>{calls++;return {ok:false,code:'NO_MODEL'};};
    assert.equal((await f.pool.run({})).code,'NO_MODEL');assert.equal(calls,1);assert.equal(f.pool.state.used,0);
    const tried=[];f.pool.state.used=9;f.pool.request=async a=>{tried.push(a.provider);f.accounts.find(b=>b.id===a.id).n++;return {ok:false,code:'RATE_LIMITED'};};
    assert.equal((await f.pool.run({})).code,'RATE_LIMITED');
    assert.deepEqual(tried,['che300','guazi']);
    assert.equal((await f.pool.run({})).code,'RATE_LIMITED');assert.equal(tried.length,2);
  }finally{f.store.db.close();}
});
test('回归显式限定车300；登录失效只尝试已验证账号',async()=>{
  const f=fixture();try{
    for(let i=0;i<22;i++)assert.equal((await f.pool.run({forceRefresh:true},null,{provider:'che300'})).provider,'che300');
    assert.equal(f.accounts[1].n,0);
    f.pool.request=async a=>{if(a.provider==='che300'){f.accounts[0].status='expired';return {ok:false,code:'AUTH_REQUIRED'};}return {ok:true,provider:a.provider};};
    f.pool.state.used=0;assert.equal((await f.pool.run({})).provider,'guazi');
  }finally{f.store.db.close();}
});

test('手动跨平台切换操作全局指针，仅有一个当前账号，切换后从该账号开始计数',async()=>{
  const f=fixture();try{
    await f.pool.run({forceRefresh:true});assert.equal(f.pool.state.used,1);
    const first=f.pool.snapshot();assert.equal(first.accounts.filter(a=>a.current).length,1);
    f.pool.select('guazi','g');assert.equal(f.pool.snapshot().current,'guazi:g');assert.equal(f.pool.state.used,0);
    assert.equal(f.pool.snapshot().accounts.find(a=>a.provider==='che300').current,false);
    const n=f.pool.revision;f.pool.select('guazi','g');assert.equal(f.pool.revision,n);
    assert.equal((await f.pool.run({forceRefresh:true})).provider,'guazi');assert.equal(f.pool.state.used,1);
    f.pool.select('che300','c');assert.equal(f.pool.snapshot().current,'che300:c');
    assert.equal(f.pool.snapshot().accounts.filter(a=>a.current).length,1);
    f.accounts[1].status='verification-required';assert.throws(()=>f.pool.select('guazi','g'),/验证/);
    assert.equal(f.pool.snapshot().current,'che300:c');
  }finally{f.store.db.close();}
});

test('账号冷却、另一个平台登录失效、再接可用账号：同一辆车不跳过也不重复完成',async()=>{
  const {QuoteBoard}=require('../live-board');
  const f=fixture();try{
    f.accounts.push({provider:'che300',id:'c2',status:'authenticated',n:0});
    const tried=[],done=[],input={modelId:'123',registration:'2022-01',mileage:7};
    f.pool.request=async(a,v)=>{
      assert.deepEqual(v,input);tried.push(a.id);
      if(a.id==='c')return {ok:false,code:'RATE_LIMITED',limitScope:'account'};
      if(a.id==='c2'){a.status='expired';return {ok:false,code:'AUTH_REQUIRED'};}
      return {ok:true,prices:{good:{low:3,high:4}}};
    };
    const board=new QuoteBoard({holdMs:0,quote:v=>f.pool.run(v),completed:card=>done.push(card.id)});
    board.add({id:1,name:'观众',input});await new Promise(setImmediate);
    assert.deepEqual(tried,['c','c2','g']);assert.deepEqual(done,[1]);assert.equal(board.blocked,null);
    assert.deepEqual(f.pool.ready().map(a=>a.id),['g']);
    const restored=new QuoteAccountPool(f.args);assert.deepEqual(restored.ready().map(a=>a.id),['g']);
  }finally{f.store.db.close();}
});
test('瓜子未注明范围的限流保留平台冷却，另一平台照常查；限定平台不跨查',async()=>{
  const f=fixture();try{
    f.accounts.push({provider:'guazi',id:'g2',status:'authenticated',n:0});
    f.pool.select('guazi','g');
    const calls=[];f.pool.request=async a=>{calls.push(a.id);return a.provider==='guazi'?{ok:false,code:'RATE_LIMITED'}:{ok:true};};
    assert.equal((await f.pool.run({})).ok,true);assert.deepEqual(calls,['g','c']);
    assert.equal((await f.pool.run({},null,{provider:'guazi'})).code,'RATE_LIMITED');assert.deepEqual(calls,['g','c']);
  }finally{f.store.db.close();}
});
test('全不可用时原车留队，登录恢复或冷却到点自动续跑，期间不重复试价',async()=>{
  const {quoteAvailability}=require('../quote-availability'),{QuoteBoard}=require('../live-board');
  for(const restoredBy of ['login','cooldown']){
    const f=fixture();let wake;try{
      let now=1000,job,delay;const calls=[],done=[],deferred=[];
      f.pool.now=()=>now;f.accounts[1].status='signed-out';
      f.pool.request=async a=>{
        calls.push(a.id);
        if(a.id==='c'&&now<2000){a.status='cooldown';a.cooldownUntil=2000;return {ok:false,code:'RATE_LIMITED',limitScope:'account',retryAt:2000};}
        return {ok:true,prices:{good:{low:1,high:2}}};
      };
      const board=new QuoteBoard({holdMs:0,quote:v=>f.pool.run(v),completed:c=>done.push(c.id),
        change:s=>{if(s.blocked)wake.changed();}});
      wake=quoteAvailability({getBoard:()=>board,getPool:()=>f.pool,getAccounts:()=>f.accounts,now:()=>now,
        expire:a=>{a.cooldownUntil=0;a.status='authenticated';},defer:fn=>deferred.push(fn),
        later:(fn,ms)=>{job=fn;delay=ms;return 1;},clear:()=>{job=null;}});
      board.add({id:42,input:{modelId:'42'}});board.add({id:43,input:{modelId:'43'}});
      await new Promise(setImmediate);deferred.splice(0).forEach(fn=>fn());
      assert.equal(board.blocked,'RATE_LIMITED');assert.deepEqual(board.snapshot().pending.map(j=>j.id),[42,43]);
      assert.deepEqual(calls,['c']);assert.equal(delay,1000);
      if(restoredBy==='login'){f.accounts[1].status='authenticated';wake.changed();wake.changed();}
      else {now=2000;job();}
      deferred.splice(0).forEach(fn=>fn());await new Promise(setImmediate);
      assert.deepEqual(done,[42,43]);assert.deepEqual(calls,restoredBy==='login'?['c','g','g']:['c','c','c']);
      assert.equal(board.blocked,null);
    }finally{wake?.close();f.store.db.close();}
  }
});
test('瓜子回执区分账户限额和平台限流，没有明确范围不视为账号冷却',()=>{
  const {normalizeError}=require('../guazi-service');
  assert.equal(normalizeError({code:429,message:'当前账号估值次数已达上限'}).limitScope,'account');
  assert.equal(normalizeError({code:429,message:'服务请求频繁'}).limitScope,'provider');
});
