'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {QuoteBoard,boardVoiceLink}=require('../live-board');
const {LivePlayer}=require('../app/live-voice');
const turn=()=>new Promise(setImmediate);

function clock(){
  let t=0;const timers=new Set();
  function wakeIn(ms,fn){const v={at:t+ms,fn};timers.add(v);return ()=>timers.delete(v)}
  return {now:()=>t,wakeIn,pause:(ms,signal)=>new Promise(resolve=>{
    const cancel=wakeIn(ms,finish);
    function finish(){cancel();signal.removeEventListener('abort',finish);resolve()}
    signal.addEventListener('abort',finish,{once:true});if(signal.aborted)finish();
  }),async step(ms){t+=ms;
    for(const v of [...timers].sort((a,b)=>a.at-b.at))if(v.at<=t&&timers.delete(v))v.fn();
    await turn();
  }};
}
const good={ok:true,prices:{good:{low:1.25,high:2.4}}};
function job(id){return {id,room:'直播',seriesName:'车'+id,car:'车'+id+' 自动挡',name:'车主'+id,input:{id}}}

test('主卡计时从真正上卡开始；错房、迟到释放无效；重载或关播时不锁卡',async()=>{
  const c=clock(),shown=[],prepared=[],spoken=[],requests=[];
  const link=boardVoiceLink(()=>b,(scene,_room,e)=>{(scene==='quote'?prepared:spoken).push(e.id);return true});
  const b=new QuoteBoard({...c,holdMs:7000,prepareVoice:link.prepare,
    completed:(row,_all,held)=>{shown.push([row.id,c.now()]);link.feature(row,held)},
    quote:async i=>{requests.push([i.id,c.now()]);return good}});
  link.receive({type:'room',room:'直播'});[1,2,3].forEach(i=>b.add(job(i)));await turn();
  await c.step(7000);await c.step(7000);
  assert.deepEqual(requests,[[1,0],[2,7000],[3,14000]]);
  assert.deepEqual(prepared,[1,2,3]);assert.deepEqual(spoken,[1]);assert.deepEqual(b.snapshot().pending.map(r=>r.id),[2,3]);
  link.receive({type:'release',id:1,room:'别的房间'});assert.equal(b.history[0].id,1);
  link.receive({type:'release',id:1,room:'直播'});assert.equal(b.history[0].id,2);
  await c.step(2400);link.reset();await turn();
  await c.step(4599);assert.equal(b.history[0].id,2);await c.step(1);
  assert.deepEqual(shown,[[1,0],[2,14000],[3,21000]]);assert.deepEqual(spoken,[1,2]);
  link.receive({type:'release',id:1,room:'直播'});await c.step(30000);
  assert.equal(b.history[0].id,3);assert.equal(b.voiceHolds.size,0);
});

test('30 分钟虚拟直播：提前取价、乱序合成、超时、完整暖场与 FIFO 上卡，播每句时核对实际主卡',async()=>{
  const c=clock(),ids=[],shown=[],said=[],cancelled=[],stock=[],activeJobs=new Map(),ended=new Set(),starts=new Map();
  let hero=null,active=null,seq=0,board;
  const link=boardVoiceLink(()=>board,(scene,room,e)=>{queueMicrotask(()=>p.cue(scene,room,e));return true});
  const p=new LivePlayer({...c,rng:()=>.8,ident:()=>String(++seq),report:()=>{},
    settings:()=>({templates:['{车系}，{价格}。']}),release:e=>queueMicrotask(()=>link.receive({type:'release',...e})),
    synth:(words,key)=>new Promise(resolve=>{
      const id=Number(words.match(/车(\d+)/)[1]);starts.set(id,c.now());
      // Deliver even cancelled results to exercise rejection of late worker replies.
      const delay=[16500,5500,750,12500][id%4];activeJobs.set(key,id);
      c.wakeIn(delay,()=>{activeJobs.delete(key);resolve(Buffer.from('audio'+id))});
    }),abort:key=>cancelled.push(activeJobs.get(key)),load:(_key,row)=>row.bytes||row.clip,
    play:(bytes,done,tag)=>{
      assert.equal(active,null,'并行播放');const id=tag.slot?.quoteId;
      if(tag.scene==='quote'){assert.equal(id,hero,'播错主卡');assert.equal(bytes.toString(),'audio'+id);said.push(id)}else stock.push(tag.scene);
      const event=active={scene:tag.scene,id,ended:false};
      const cancel=c.wakeIn(tag.scene==='quote'?4250:6500,()=>{
        if(id){assert.equal(hero,id,'主句未结束就换卡');ended.add(id)}
        event.ended=true;done();
      });
      return ()=>{assert.ok(event.ended,'正在播放的欢迎/介绍或报价被打断');cancel();active=null};
    }});
  p.update({scenes:{intro:{rows:[{id:'i',clip:'i',text:'介绍'}]},welcome:{rows:[{id:'w',clip:'w',text:'欢迎'}]},quote:{rows:[]},missing:{rows:[]}}});
  p.setAuto(true);p.live('直播');link.receive({type:'room',room:'直播'});
  board=new QuoteBoard({...c,holdMs:3000,quote:async()=>good,prepareVoice:link.prepare,
    completed:(r,_cards,held)=>{
      if(hero&&hero%4!==0)assert.ok(ended.has(hero),'主卡等待报价完成');
      hero=r.id;shown.push([hero,c.now()]);link.feature(r,held);
    }});
  let n=0;
  for(let sec=0;sec<31*60;sec++){
    if(sec<30*60&&sec%60===0)for(let i=0;i<6;i++){ids.push(++n);board.add(job(n))}
    p.tick();for(let i=0;i<4;i++)await c.step(250);
  }
  assert.deepEqual(shown.map(([id])=>id),ids);
  assert.ok(shown.every(([,t],i)=>!i||t-shown[i-1][1]>=3000));
  assert.ok(shown.some(([id,t])=>t-starts.get(id)>10000),'应有备好超过 10 秒才上卡的报价');
  assert.deepEqual(said,ids.filter(i=>i%4!==0));assert.deepEqual(cancelled,ids.filter(i=>i%4===0));
  assert.ok(stock.includes('welcome')&&stock.includes('intro'));assert.equal(board.voiceHolds.size,0);assert.equal(p.slots.size,0);
});

test('主进程也按每笔截止时间取消引擎；迟到字节丢弃，已及时返回的任务不被事后取消',async t=>{
  const {VoiceLibrary}=require('../voice-library'),{randomUUID}=require('node:crypto');
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const lib=Object.create(VoiceLibrary.prototype),jobs=new Map(),cancelled=[];
  lib.transient=new Set();lib.options=()=>({});
  lib.pool={run:req=>new Promise(resolve=>jobs.set(req.id,resolve)),cancel:id=>cancelled.push(id)};
  function quote(){return {id:randomUUID(),scene:'quote',deadline:Date.now()+15000,text:'测试车型，五万。'}}
  const a=quote(),pending=lib.ephemeral(a);
  t.mock.timers.tick(11000);
  const b=quote(),ready=lib.ephemeral(b);jobs.get(b.id)(Buffer.from('b'));assert.equal((await ready).toString(),'b');
  t.mock.timers.tick(3999);assert.deepEqual(cancelled,[]);
  t.mock.timers.tick(1);assert.deepEqual(cancelled,[a.id]);jobs.get(a.id)(Buffer.from('late'));assert.equal(await pending,null);
  const expired=quote();expired.deadline=Date.now()-1;assert.equal(await lib.ephemeral(expired),null);assert.ok(!jobs.has(expired.id));
  t.mock.timers.tick(60000);assert.deepEqual(cancelled,[a.id]);assert.equal(lib.transient.size,0);
});

test('主进程使用该笔配置的上限而非固定15秒；跨过15秒仍可成功，延迟派发不重置期限',async t=>{
  const {VoiceLibrary}=require('../voice-library'),{randomUUID}=require('node:crypto');
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const lib=Object.create(VoiceLibrary.prototype),jobs=new Map(),cancelled=[];
  lib.transient=new Set();lib.options=()=>({});
  lib.pool={run:req=>new Promise(resolve=>jobs.set(req.id,resolve)),cancel:id=>cancelled.push(id)};
  const deadline=Date.now()+22000;
  const make=()=>({id:randomUUID(),text:'一台车，三万。',scene:'quote',quoteTimeoutSeconds:22,deadline});
  const a=make(),ra=lib.ephemeral(a);t.mock.timers.tick(16000);
  assert.deepEqual(cancelled,[]);jobs.get(a.id)(Buffer.from('ok'));assert.equal((await ra).toString(),'ok');
  const b=make(),rb=lib.ephemeral(b);t.mock.timers.tick(5999);assert.deepEqual(cancelled,[]);
  t.mock.timers.tick(1);assert.deepEqual(cancelled,[b.id]);jobs.get(b.id)(Buffer.from('late'));assert.equal(await rb,null);
});
