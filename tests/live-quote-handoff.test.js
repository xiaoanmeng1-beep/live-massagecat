'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {QuoteBoard,boardVoiceLink}=require('../live-board');
const {LivePlayer}=require('../app/live-voice');
const turn=()=>new Promise(setImmediate);
test('自动播报按收到留言时的开关处理，后来出价不补开头；关再开不重放',()=>{
  const sent=[],link=boardVoiceLink(()=>null,(s,room,d)=>{sent.push([s,d.id]);return true});
  const card=id=>({id,room:'r',low:2,high:3,seriesName:'车'});
  assert.equal(link.capture(41,'r'),false);
  assert.equal(link.latestCommentId,41);
  link.receive({type:'room',room:'r'});
  assert.equal(link.prepare(card(41)),false);
  assert.equal(link.capture(42,'r'),true);
  assert.equal(link.prepare(card(42)),true);
  link.capture(43,'r');link.receive({type:'room',room:''});
  link.capture(44,'r');link.receive({type:'room',room:'r'});
  assert.equal(link.prepare(card(43)),false);
  assert.equal(link.prepare(card(44)),false);
  assert.equal(link.capture(45,'r'),true);
  link.receive({type:'room',room:'r'});
  assert.equal(link.prepare(card(45)),true);
  assert.deepEqual(sent,[['quote',42],['quote',45]]);
});
test('手动断开同时撤销本场未出价、已出价待上卡、进行中任务；旧回包不串场，历史不动',async()=>{
  const calls=[],displayed=[],voices=[],failures=[],resolved=[];
  const answer={ok:true,prices:{good:{low:3,high:4}}};
  let finish;
  const b=new QuoteBoard({holdMs:0,quote:async p=>{
    calls.push(p.n);if(p.n===3)return new Promise(done=>{finish=done});return answer;
  },prepareVoice:card=>{voices.push(card.id);return true},completed:c=>displayed.push(c.id),
  priced:c=>resolved.push(c.id),quoteFailed:c=>failures.push(c.id)});
  for(let id=1;id<=5;id++)b.add({id,room:id===5?'new':'r',input:{n:id}});
  await turn();
  assert.deepEqual(calls,[1,2,3]);assert.deepEqual(voices,[1,2]);assert.deepEqual(displayed,[1]);
  assert.equal(b.cancelRoom('r'),3);
  assert.equal(b.current,null);assert.deepEqual(b.snapshot().pending.map(x=>x.id),[5]);
  assert.equal(b.voiceHolds.size,0);assert.deepEqual(b.history.map(x=>x.id),[1]);
  finish({ok:false,code:'NO_MODEL'});await turn();
  assert.deepEqual(calls,[1,2,3,5]);assert.deepEqual(failures,[]);
  assert.deepEqual(displayed,[1,5]);assert.deepEqual(resolved,[1,2,5]);
  assert.equal(b.cancelRoom('r'),0);assert.equal(b.voiceHolds.get(5),'new');
  assert.deepEqual(b.history.map(x=>x.id),[5,1]);
});
test('手动断开终止下次报价计时和待展示计时，晚到成功结果也不再上卡',async()=>{
  const waits=[],called=[];
  const wait=(ms,signal)=>new Promise(resolve=>{
    waits.push(signal);signal.addEventListener('abort',resolve,{once:true});
  });
  const answer={ok:true,prices:{good:{low:3,high:4}}};
  const b=new QuoteBoard({pause:wait,now:()=>1000,quote:async i=>{called.push(i.n);return answer}});
  for(const id of [1,2])b.add({id,room:'r',input:{n:id}});
  await turn();
  b.stage({id:3,room:'r'});assert.equal(waits.length,2);
  b.cancelRoom('r');await turn();
  assert.ok(waits.every(s=>s.aborted));assert.equal(b.busy,false);
  assert.equal(b.presenting,false);assert.deepEqual(called,[1]);assert.equal(b.history[0].id,1);
  let resolve;const late=new QuoteBoard({quote:()=>new Promise(r=>{resolve=r})});
  late.add({id:4,room:'r',input:{}});await turn();late.cancelRoom('r');resolve(answer);
  await turn();assert.equal(late.history.length,0);assert.equal(late.staged.length,0);
  assert.equal(late.busy,false);
});

function liveQueue(t){
  const {VoiceLibrary}=require('../voice-library'),ResidentVoice=require('../resident-voice');
  const {randomUUID}=require('node:crypto');
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const lib=Object.assign(Object.create(VoiceLibrary.prototype),{
    transient:new Set(),splitJobs:new Map(),options:()=>({engine:'base'}),
    inspectTake:async()=>({ok:true}),supportsDirection:()=>false
  });
  let lane;
  lib.pool=new ResidentVoice(lib,{makeLane:notify=>lane={
    begin(j){this.job=j},close(){},abort(){this.end('cancelled')},
    end(label){const j=this.job;this.job=null;notify(j,null,Buffer.from(label))}
  }});
  const played=[],released=[],log=[],sent=[],notes=[];
  const player=new LivePlayer({engineTimesQuotes:true,ident:randomUUID,report(){},rng:()=>.9,
    trace:x=>log.push(x),abort:id=>lib.cancelLive(id),release:e=>released.push(e.id),
    yieldWaitingReply:ids=>lib.yieldWaitingReply(ids),onViewer:e=>notes.push(e),
    load:(k,item)=>item.bytes,play:(b,done)=>{played.push(b.toString());done()},
    synth:(text,id,scene,deadline,quoteTimeoutSeconds,quoteId,voice)=>{
      const req={text,id,scene,deadline,quoteTimeoutSeconds,quoteId,
        viewerReply:scene==='reply',replyStartBy:voice?.replyStartBy,verbatim:voice?.verbatim===true};
      sent.push(req);return lib.ephemeral(req)
    }});
  player.update({scenes:{quote:{rows:[]},intro:{rows:[]},welcome:{rows:[]},missing:{rows:[]},reply:{rows:[]}}});
  player.setAuto(true);player.live('直播');
  const quote=id=>player.cue('quote','直播',{id,series:'朗逸',low:1.2,high:2.5,issuedAt:Date.now()});
  const show=id=>player.cue('featured','直播',{id});
  t.after(()=>{player.live('');lib.pool.close()});
  return {lib,lane,player,played,released,log,sent,quote,show,notes};
}
test('开关前收到的普通咨询即便在开启后才送达渲染进程，也不补问',async t=>{
  const {player}=liveQueue(t),asked=[];
  player.setReplyHandler(async req=>{asked.push(req.id);return {ok:true,reply:'已收到'}});
  const question={room:'直播',text:'两款选哪个',intent:{route:'reply'}};
  player.comment({...question,id:10,autoAtReceipt:false});
  player.comment({...question,id:11,autoAtReceipt:true});
  await turn();
  assert.deepEqual(asked,[11]);
});
test('暂时断流和抖音下播时在途车价继续播，手动断开阻止迟到的音频',async t=>{
  const {livePlaybackRoom}=require('../app/live-voice');
  const {player,lane,quote,show,played,lib}=liveQueue(t);
  const sync=(state,phase,captureRequested=true)=>{
    const room='直播';
    player.live(livePlaybackRoom({state,room,captureRequested,process:{capture:{room,phase}}},player.room));
  };
  quote(1);show(1);quote(2);await turn();
  sync('disconnected','opening');sync('connected','ended');await turn();
  assert.equal(lane.job.req.quoteId,1);
  lane.end('第一辆');await turn();
  show(2);await turn();assert.equal(lane.job.req.quoteId,2);
  lane.end('第二辆');await turn();
  assert.deepEqual(played,['第一辆','第二辆']);
  quote(3);show(3);quote(4);await turn();
  assert.equal(lane.job.req.quoteId,3);
  sync('closed','ended',false);await turn();
  assert.equal(player.room,'');assert.equal(player.slots.size,0);
  assert.equal(lib.pool.queue.length,0);
  t.mock.timers.tick(90000);await turn();
  assert.deepEqual(played,['第一辆','第二辆']);
});
test('新回复可替换还在等引擎的旧文本，旧文本没过期仍会补；不重新问豆包',async t=>{
  const {lane,player,played,quote,show,lib}=liveQueue(t),asked=[];
  player.setReplyHandler(async req=>{asked.push(req.id);return {ok:true,reply:req.question}});
  quote(1);show(1);
  player.consult({id:10,question:'比较旧的回复。'});await turn();
  assert.equal(lib.pool.queue.length,1);
  t.mock.timers.tick(5000);player.consult({id:11,question:'比较新的回复。'});await turn();
  assert.equal(lane.job.req.quoteId,1);assert.equal(lib.pool.queue.length,1);
  lane.end('报价');await turn();assert.match(lane.job.req.text,/比较新的回复/);
  lane.end('新留言');await turn();assert.match(lane.job.req.text,/比较旧的回复/);
  lane.end('旧留言');await turn();
  assert.deepEqual(played,['报价','新留言','旧留言']);assert.deepEqual(asked,[10,11]);
  assert.equal(lib.transient.size,0);
});
test('60 秒从收到留言计时：已经送给引擎、还没开工的普通咨询要过期，报价不跟着失效',async t=>{
  const {lib,player,lane,played,quote,show,notes}=liveQueue(t);
  player.setReplyHandler(async req=>({ok:true,reply:req.question}));
  quote(1);show(1);quote(2);player.consult({id:3,question:'普通咨询。'});await turn();
  t.mock.timers.tick(45000);lane.end('车一');await turn();show(2);
  assert.equal(lane.job.req.quoteId,2);t.mock.timers.tick(15000);assert.equal(lib.pool.queue.length,1);
  t.mock.timers.tick(1);await turn();assert.equal(lib.pool.queue.length,0);
  assert.equal(player.replyJobs.size,0);assert.ok(notes.some(e=>e.id===3&&e.stage==='回复过期'));
  assert.equal(lib.pool.misses,0);lane.end('车二');await turn();assert.deepEqual(played,['车一','车二']);
});
test('普通回复在 60 秒内真正开工，跨过时限仍保留音色检测和重试，不被新回答打断',async t=>{
  const {lib,player,lane,played,notes}=liveQueue(t);
  player.setReplyHandler(async req=>({ok:true,reply:req.question}));
  lib.inspectTake=async(_job,b)=>({ok:b.toString()!=='异常'});
  player.consult({id:1,question:'甲观众的问题。'});await turn();
  const key=lane.job.req.id;
  t.mock.timers.tick(59000);player.consult({id:2,question:'乙观众的问题。'});await turn();
  assert.equal(lane.job.req.id,key);
  t.mock.timers.tick(2000);player.tick();lane.end('异常');await turn();
  assert.match(lane.job.req.text,/甲观众/);lane.end('甲');await turn();
  lane.end('乙');await turn();assert.deepEqual(played,['甲','乙']);
  assert.ok(!notes.some(e=>e.stage==='回复过期'));
});
test('直播进程：排队 119 秒也有完整 60 秒合成时间；真超时仅释放本车',async t=>{
  const {lane,player,played,released,log,quote,show}=liveQueue(t);
  quote(1);show(1);quote(2);quote(3);
  t.mock.timers.tick(59000);lane.end('车一');await turn();
  show(2);t.mock.timers.tick(60000);player.tick();await turn();
  assert.deepEqual(released,[1,2]);assert.equal(lane.job.req.quoteId,3);
  assert.equal(lane.job.req.deadline,279000);
  show(3);t.mock.timers.tick(17000);lane.end('车三');await turn();
  assert.deepEqual(played,['车一','车三']);assert.deepEqual(released,[1,2,3]);
  assert.deepEqual(log.filter(e=>e.reasonCode==='SYNTH_TIMEOUT').map(e=>e.quoteId),[2]);
});
test('重新选种子保留用时，重试等待另一笔 45 秒不扣减；换房时不复活',async t=>{
  const {lib,lane,player,played,released,quote,show}=liveQueue(t);
  lib.inspectTake=async(_job,b)=>({ok:b.toString()!=='异常'});
  quote(1);show(1);quote(2);
  t.mock.timers.tick(40000);lane.end('异常');await turn();
  assert.equal(lane.job.req.quoteId,2);t.mock.timers.tick(45000);lane.end('车二');await turn();
  assert.equal(lane.job.req.quoteId,1);assert.equal(lane.job.req.deadline,Date.now()+20000);
  t.mock.timers.tick(18000);lane.end('车一');await turn();show(2);await turn();
  assert.deepEqual(played,['车一','车二']);quote(3);quote(4);player.live('另一间');await turn();
  assert.deepEqual(released,[1,2,3,4]);assert.deepEqual(played,['车一','车二']);assert.equal(lib.transient.size,0);
});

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

test('报价主进程向语音传递对应卡片昵称，保留原名并按房间派发',()=>{
  const sent=[];const link=boardVoiceLink(()=>null,(scene,room,event)=>{sent.push({scene,room,event});return true});
  link.receive({type:'room',room:'直播'});
  const card={...job(7),name:'🌸小林123456',low:1.25,high:2.4};
  assert.equal(link.prepare(card,321),true);
  assert.deepEqual(sent,[{scene:'quote',room:'直播',event:{id:7,name:card.name,series:'车7',low:1.25,high:2.4,issuedAt:321}}]);
  assert.equal(link.prepare({...card,room:'其他直播间'},322),false);
  assert.equal(sent.length,1);assert.equal(card.name,'🌸小林123456');
});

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

test('30 分钟虚拟直播：提前取价、乱序合成、超时、等介绍说完、只打断欢迎，逐笔核对主卡',async()=>{
  const c=clock(),ids=[],shown=[],said=[],cancelled=[],stock=[],activeJobs=new Map(),ended=new Set(),starts=new Map();
  let hero=null,active=null,seq=0,board;
  const link=boardVoiceLink(()=>board,(scene,room,e)=>{queueMicrotask(()=>p.cue(scene,room,e));return true});
  const p=new LivePlayer({...c,rng:()=>.8,ident:()=>String(++seq),report:()=>{},
    // Exercise a deliberately short user setting: the 16.5 s job must expire.
    settings:()=>({quoteTimeoutSeconds:15,templates:['{车系}，{价格}。']}),release:e=>queueMicrotask(()=>link.receive({type:'release',...e})),
    synth:(words,key)=>new Promise(resolve=>{
      const id=Number(words.match(/车(\d+)/)[1]);starts.set(id,c.now());
      assert.ok(words.startsWith('车主'+id+'，'),'昵称随同一笔报价传入，不串到其他观众');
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
      return handoff=>{
        if(!event.ended){
          assert.equal(event.scene,'welcome','只允许打断欢迎，报价和介绍都要完整说完');
          assert.equal(handoff,true,'打断暖场时平滑切换');
        }
        cancel();active=null;
      };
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
  lib.splitJobs=new Map();lib.inspectTake=async()=>({ok:true}); // This timer test uses byte labels, not WAV.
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
  lib.splitJobs=new Map();lib.inspectTake=async()=>({ok:true});
  lib.pool={run:req=>new Promise(resolve=>jobs.set(req.id,resolve)),cancel:id=>cancelled.push(id)};
  const deadline=Date.now()+22000;
  const make=()=>({id:randomUUID(),text:'一台车，三万。',scene:'quote',quoteTimeoutSeconds:22,deadline});
  const a=make(),ra=lib.ephemeral(a);t.mock.timers.tick(16000);
  assert.deepEqual(cancelled,[]);jobs.get(a.id)(Buffer.from('ok'));assert.equal((await ra).toString(),'ok');
  const b=make(),rb=lib.ephemeral(b);t.mock.timers.tick(5999);assert.deepEqual(cancelled,[]);
  t.mock.timers.tick(1);assert.deepEqual(cancelled,[b.id]);jobs.get(b.id)(Buffer.from('late'));assert.equal(await rb,null);
});
