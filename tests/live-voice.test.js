'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {LivePlayer,salutation,reasonLabels}=require('../app/live-voice');
const amount=require('../app/quote-amount');
const turn=()=>new Promise(r=>setImmediate(r));
function rig(random=()=>0){
  let clock=0;
  const jobs=[],played=[],cancelled=[],notes=[],traces=[],releases=[];
  const p=new LivePlayer({now:()=>clock,wakeIn:()=>()=>{},rng:random,ident:()=>'j'+jobs.length,
    load:(key,row)=>row.bytes||key,report:n=>notes.push(n),abort:k=>cancelled.push(k),trace:e=>traces.push(e),release:e=>releases.push(e),
    play:(bytes,done,tag)=>{const event={bytes,done,tag};played.push(event);return ()=>event.stopped=true},
    synth:(text,id,scene)=>new Promise((resolve,reject)=>jobs.push({text,id,scene,resolve,reject}))});
  p.update({scenes:Object.fromEntries(['quote','intro','welcome','missing'].map(k=>[k,{enabled:true,rows:
    Array.from({length:3},(_,i)=>({id:k+i,clip:k+i,text:k+i,reason:k==='missing'?['DATE','MULTIPLE_CARS','NO_TRIM'][i]:undefined,role:k==='quote'?'tail':undefined}))}]))});
  p.setAuto(true);p.live('room');
  const cue=(scene,e)=>p.cue(scene,'room',e);
  const prep=(id,series='朗逸')=>cue('quote',{id,series,low:1.77,high:2.3}),show=id=>cue('featured',{id});
  return {p,jobs,played,cancelled,notes,traces,releases,cue,prep,show,quote:(id,series)=>{prep(id,series);show(id)},
    advance:ms=>{clock+=ms;p.tick()},ready:async n=>{jobs[n].resolve(Buffer.from('wav '+n));await turn()},end:async()=>{played.at(-1).done();await turn()}};
}
test('点名只截取屏幕上的前五个字符，复合 emoji、组合字不拆；没有昵称只念老板',()=>{
  assert.equal(salutation(' 春天里的小汽车 '),'春天里的小老板');
  assert.equal(salutation('小林'),'小林老板');assert.equal(salutation('12345678'),'12345老板');
  assert.equal(salutation('👩🏽‍🔧a\u0301你好呀呀'),'👩🏽‍🔧a\u0301你好呀老板');
  assert.equal(salutation('直播观众'),'直播观众老板');assert.equal(salutation(null),'老板');
});
test('报价按卡片数字读，不读原始的元数；单价、区间都以万收尾',()=>{
  for(const [lo,hi,label,voice] of [
    [5.6079,7.2903,'5.61～7.29','五点六一到七点二九万'],
    [.4533,.5893,'0.45～0.59','零点四五到零点五九万'],
    [14.0558,18.2725,'14.06～18.27','十四点零六到十八点二七万'],
    [2.3,2.3,'2.30','二点三零万'],[1.231,1.232,'1.23～1.23','一点二三到一点二三万'],
    [0,2,'',''],[3,2,'',''],[NaN,1,'','']]){
    assert.equal(amount.parts(lo,hi).join('～'),label);assert.equal(amount.spoken(lo,hi),voice);
  }
  const r=rig();r.p.settings=()=>({templates:['{车系}，{价格}万。']});r.quote(1);
  assert.equal(r.jobs[0].text,'朗逸，一点七七到二点三零万。');
});
test('定时欢迎和三秒补介绍；每轮不重复；同一个欢迎池',async()=>{
  const r=rig();for(let i=0;i<2;i++)r.cue('welcome');await turn();assert.equal(r.played.length,0);
  r.cue('welcome');await turn();assert.equal(r.played.length,0);r.advance(60000);await turn();assert.equal(r.played.at(-1).tag.scene,'welcome');await r.end();
  r.advance(2999);await turn();assert.equal(r.played.length,1);
  for(let i=0;i<3;i++){r.advance(i?3000:1);await turn();assert.equal(r.played.at(-1).tag.scene,'intro');await r.end()}
  assert.equal(new Set(r.played.slice(1).map(e=>e.bytes)).size,3);
});
test('三秒时开始介绍；报价及时生成，等介绍完整播完再报价',async()=>{
  const r=rig(()=>.8);r.quote(1);r.advance(2999);await turn();assert.equal(r.played.length,0);
  r.advance(1);await turn();assert.equal(r.played[0].tag.scene,'intro');await r.ready(0);
  assert.equal(r.played.length,1);assert.ok(!r.played[0].stopped);r.advance(15000);await turn();
  await r.end();assert.equal(r.played[1].tag.slot.quoteId,1);assert.deepEqual(r.releases,[]);
  await r.end();assert.deepEqual(r.releases,[{id:1,room:'room'}]);assert.equal(r.p.slots.size,0);
});
test('后台乱序就绪：不抢话、不抢卡；15 秒后上卡仍可播，积压不接尾句',async()=>{
  const r=rig();r.prep(1);r.prep(2);r.prep(3);await r.ready(2);await r.ready(0);await r.ready(1);
  assert.equal(r.played.length,0);r.advance(18000);await turn();assert.equal(r.played[0].tag.scene,'intro');
  r.show(1);await r.end();await r.end();r.show(2);await turn();await r.end();r.show(3);await turn();await r.end();
  assert.deepEqual(r.played.map(x=>x.tag.slot?.quoteId),[undefined,1,2,3]);
  assert.deepEqual(r.releases.map(x=>x.id),[1,2,3]);assert.equal(r.p.slots.size,0);
});
test('每台车独立 15 秒，超时取消引擎、释放本车；迟到不播、不影响下一辆',async()=>{
  const r=rig(()=>.8);r.quote(1);r.advance(4000);r.prep(2);r.advance(10999);
  await turn();assert.deepEqual(r.cancelled,[]);r.advance(1);assert.deepEqual(r.cancelled,['j0']);
  await r.ready(0);await r.ready(1);assert.deepEqual(r.releases.map(x=>x.id),[1]);
  r.show(2);await r.end();assert.equal(r.played.at(-1).tag.slot.quoteId,2);
  await r.end();assert.deepEqual(r.releases.map(x=>x.id),[1,2]);
});
test('断线和关闭清理所有预生成／已就绪语音，过期页回调不播',async()=>{
  for(const close of [r=>r.p.live(''),r=>r.p.setAuto(false)]){
    const r=rig();r.quote(1);r.prep(2);r.prep(3);await r.ready(0);await r.ready(2);
    const old=r.played[0];close(r);await r.ready(1);old.done();
    assert.deepEqual(r.cancelled,['j1']);assert.equal(r.played.length,1);assert.equal(r.p.slots.size,0);
    assert.deepEqual(r.releases.map(x=>x.id).sort(),[1,2,3]);
  }
});
test('普通报价随机接一段现成尾句，不额外生成；概率没命中只报主句',async()=>{
  for(const [rand,expect] of [[.3,['quote','tail']],[.34,['quote']]]){
    const r=rig(()=>rand);r.quote(7);r.quote(7);await r.ready(0);await r.end();
    assert.deepEqual(r.played.map(x=>x.tag.scene),expect);assert.equal(r.jobs.length,1);
  }
});
test('信息不足按原因点名，只在空闲时播、每分钟最多一次，已入队或过期的提醒不补播',async()=>{
  const r=rig();const hint=()=>r.cue('missing',{viewer:'u1',name:'阿杰是个老司机',code:'MULTIPLE_CARS'});
  hint();assert.equal(r.jobs[0].text,'阿杰是个老老板，');
  await r.ready(0);assert.equal(r.played.length,0);r.advance(3000);await turn();assert.equal(r.played.at(-1).tag.scene,'missing');
  await r.end();assert.equal(r.played.at(-1).bytes,'missing1');await r.end();hint();assert.equal(r.jobs.length,1);
  const s=rig();s.cue('missing',{viewer:'m',name:'小小',code:'DATE'});s.cue('admitted',{viewer:'m'});await s.ready(0);
  assert.deepEqual(s.cancelled,['j0']);assert.equal(s.played.length,0);
  const t=rig();t.cue('missing',{viewer:'b',name:'小小',code:'DATE'});t.advance(10001);await t.ready(0);
  assert.ok(!t.played.some(x=>x.tag.scene==='missing'));assert.deepEqual(t.cancelled,['j0']);
});
test('绑定原因录音时先点名再播指定文件；失败的报价不读假价格',async()=>{
  const r=rig();r.p.library.scenes.missing.rows=[{id:'custom',clip:'custom',reason:'DATE',text:'年份没看清'}];
  r.cue('missing',{viewer:'u',name:'小林',code:'DATE'});assert.equal(r.jobs[0].text,'小林老板，');
  await r.ready(0);r.advance(9600);await turn();r.advance(1500);await r.end();assert.equal(r.played.at(-1).bytes,'custom');
  await r.end();r.quote(4);r.jobs[1].reject(Error('模型失败'));await turn();
  assert.equal(r.played.filter(x=>x.tag.scene==='quote').length,0);
});

test('欢迎已经开口就说完；就绪的主卡报价排在下一句',async()=>{
  const r=rig(()=>.8);r.advance(60000);await turn();assert.equal(r.played[0].tag.scene,'welcome');
  r.quote(1);await r.ready(0);assert.equal(r.played.length,1);assert.ok(!r.played[0].stopped);
  await r.end();await r.end();assert.deepEqual(r.played.map(x=>x.tag.scene),['welcome','quote']);
  r.advance(60000);await turn();assert.equal(r.played.at(-1).tag.scene,'welcome');
});
test('只有主卡参与 3 秒静等；后台生成不压住到点介绍，失败释放主卡',async()=>{
  const r=rig();r.advance(2850);r.prep(2);r.advance(150);await turn();
  assert.equal(r.played.at(-1).tag.scene,'intro');r.show(2);r.jobs[0].reject(Error('模型异常'));await turn();
  assert.equal(r.releases[0].id,2);assert.equal(r.traces.at(-1).stage,'合成失败');
});
test('零进场零评论也定时欢迎；关闭或断线不播，重新开启从新周期计时',async()=>{
  const r=rig(()=>.8);
  // Remove other scenes to measure welcome without a playing intro masking the exact boundary.
  r.p.library.scenes.intro.rows=[];r.advance(59999);await turn();assert.equal(r.played.length,0);
  r.advance(1);await turn();assert.deepEqual(r.played.map(x=>x.tag.scene),['welcome']);await r.end();
  r.advance(59999);await turn();assert.equal(r.played.length,1);r.advance(1);await turn();assert.equal(r.played.length,2);
  r.p.setAuto(false);r.advance(180000);await turn();assert.equal(r.played.length,2);r.p.setAuto(true);r.p.live('');
  r.advance(180000);await turn();assert.equal(r.played.length,2);r.p.live('another-room');r.advance(59999);await turn();
  assert.equal(r.played.length,2);r.advance(1);await turn();assert.equal(r.played.length,3);
});

test('空分类、未分类、未知原因均不播；有录音时只取命中的分类，与编辑器筛选无关',async()=>{
  for(const code of Object.keys(reasonLabels)){
    const r=rig();r.p.library.scenes.missing.rows=[{id:'1',clip:'other',reason:code==='DATE'?'NO_TRIM':'DATE'},{id:'2',clip:'old'}];
    r.p.settings=()=>({reasons:{[code]:'旧版自定义文字'}});
    for(const c of [code,undefined,'UNKNOWN'])r.cue('missing',{name:'小林',code:c});
    assert.equal(r.jobs.length,0);
    r.p.library.scenes.missing.rows.push({id:'3',clip:'exact',reason:code,text:'同分类'});
    r.cue('missing',{name:'小林',code});await r.ready(0);r.advance(3000);await turn();
    assert.equal(r.jobs[0].text,'小林老板，');await r.end();assert.equal(r.played.at(-1).bytes,'exact');
  }
});
test('移除正在等候的分类录音，取消称呼，迟到的音频也不播',async()=>{
  const r=rig();r.cue('missing',{name:'小林',code:'DATE'});
  const state=structuredClone(r.p.library);state.scenes.missing.rows=[];r.p.update(state);
  await r.ready(0);r.advance(3000);await turn();assert.deepEqual(r.cancelled,['j0']);assert.ok(r.played.every(x=>x.tag.scene!=='missing'));
});
test('后台备音直到上卡；显示时主播报错或手动接管均释放一次',async()=>{
  for(const end of [r=>r.played[0].done('坏音频'),r=>r.p.stop(false)]){
    const r=rig();r.prep(1);await r.ready(0);r.show(1);await turn();end(r);await turn();r.played[0].done();
    assert.deepEqual(r.releases,[{id:1,room:'room'}]);
  }
});

test('修改生成上限只影响后续报价，在途任务保留原截止时间和日志秒数',async()=>{
  const r=rig();let seconds=24;r.p.settings=()=>({quoteTimeoutSeconds:seconds});
  r.prep(1);seconds=5;r.prep(2);r.advance(4999);assert.deepEqual(r.cancelled,[]);
  r.advance(1);assert.deepEqual(r.cancelled,['j1']);r.advance(10000);
  assert.deepEqual(r.cancelled,['j1']);r.advance(8999);assert.deepEqual(r.cancelled,['j1']);
  r.advance(1);assert.deepEqual(r.cancelled,['j1','j0']);
  assert.deepEqual(r.traces.filter(x=>x.stage==='取消').map(x=>x.reason),['生成超过 5 秒','生成超过 24 秒']);
});

test('飞书收到的是报价合成的终态：报错、空音频和超时，正常取消不计',async()=>{
  const {quoteVoiceAlert}=require('../operational-alerts');
  const r=rig();r.prep(1);r.jobs[0].reject(Error('模型未就绪'));await turn();
  r.prep(2);r.jobs[1].resolve(null);await turn();
  r.prep(3);r.advance(15000);await r.ready(2);
  r.prep(4);r.p.stop();await r.ready(3);
  const alerts=r.traces.map(quoteVoiceAlert).filter(Boolean);
  assert.equal(alerts.length,3);
  assert.match(alerts[0],/#1.*生成失败/);assert.match(alerts[1],/#2.*未返回音频/);assert.match(alerts[2],/#3.*超过 15 秒/);
});
