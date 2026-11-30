'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {captureObserver,queueObserver}=require('../operational-alerts');
const {QuoteBoard}=require('../live-board');

function captureRig(){
  let now=0;const timers=new Map(),sent=[];
  const o=captureObserver(s=>sent.push(s),(fn,ms)=>{const t={fn,at:now+ms};timers.set(t,t);return t;},t=>timers.delete(t));
  const tick=ms=>{now+=ms;for(const t of timers.values())if(now>=t.at){timers.delete(t);t.fn();}};
  const status=(phase,{socket=true,room='12345',target=room,proc='running',readable=false}={})=>
    o.status({room:target,lastMessageAt:0,process:{room:target,state:proc,capture:{phase,room,readable}}},socket);
  return {o,tick,status,sent};
}
test('采集：未开始、首次准备、没人发弹幕、短暂重连和手动断开均静默',()=>{
  const {o,tick,status,sent}=captureRig();status('opening');tick(35000);
  o.select('12345');status('waiting-chat',{readable:true});tick(60000);
  status('listening');tick(3600000);
  status('opening');tick(29999);status('waiting-chat',{readable:true});tick(60000);
  status('listening',{socket:false});o.select('');tick(35000);assert.deepEqual(sent,[]);
});
test('采集：重连循环不重置 30 秒钟，WS 单独连通不报恢复，空评论区可确认恢复',()=>{
  const {o,tick,status,sent}=captureRig();o.select('12345');status('listening');
  status('listening',{socket:false});tick(28000);status('opening');tick(1999);assert.equal(sent.length,0);
  tick(1);assert.match(sent[0],/采集中断.*12345/);
  status('waiting-chat');tick(60000);assert.equal(sent.length,1);
  status('waiting-chat',{readable:true,socket:false});assert.equal(sent.length,1);
  status('waiting-chat',{readable:true});status('listening');assert.equal(sent.length,2);assert.match(sent[1],/已恢复/);
  status('listening',{proc:'stopped'});tick(30000);assert.equal(sent.length,3);
});
test('切房取消旧告警，旧房间反馈不为新房间解警，主动停止不发假恢复',()=>{
  const {o,tick,status,sent}=captureRig();o.select('12345');status('listening');status('opening');
  o.select('22222');tick(60000);assert.equal(sent.length,0);
  status('listening',{room:'12345',target:'22222'});status('opening',{room:'22222'});tick(60000);assert.equal(sent.length,0);
  status('listening',{room:'22222'});status('opening',{room:'22222'});tick(30000);assert.match(sent[0],/22222/);
  status('listening',{room:'12345',target:'22222'});assert.equal(sent.length,1);
  // Intentional externally configured room change, then normal stop.
  status('opening',{room:'33333'});status('listening',{room:'33333'});o.select('');assert.equal(sent.length,1);
});

const turn=()=>new Promise(r=>setImmediate(r));
test('报价：实队列暂停时含队首不含已报价卡；反复重试、旧卡上屏、空价都不解警',async()=>{
  const sent=[],events=[],observe=queueObserver(s=>sent.push(s)),requests=[];
  const b=new QuoteBoard({quote:()=>new Promise(r=>requests.push(r)),queueEvent:e=>{events.push(e);observe(e);},
    holdMs:0,prepareVoice:()=>true});
  const job=id=>({id,room:'12345',input:{}}),good={ok:true,prices:{good:{low:1,high:2}}};
  const respond=async result=>{assert.ok(requests.length);requests.shift()(result);await turn();};
  for(let i=1;i<=5;i++)b.add(job(i));await turn();
  await respond(good);await respond(good);assert.equal(b.staged.length,1);assert.equal(sent.length,0);
  await respond({code:'RATE_LIMITED'});assert.equal(b.snapshot().pending.length,4);
  assert.deepEqual(events.at(-1),{type:'blocked',code:'RATE_LIMITED',waiting:3});assert.match(sent[0],/暂停.*3 台/);
  b.releaseVoice(1,'12345');assert.equal(b.history[0].id,2);assert.equal(sent.length,1);
  b.resume();await turn();await respond({code:'AUTH_REQUIRED'});assert.equal(sent.length,1);
  b.resume();await turn();await respond({ok:false});await respond({...good,historicalFallback:true});
  assert.equal(sent.length,1);await respond({...good,cached:true});assert.match(sent[1],/恢复.*#5/);
  b.add(job(6));await turn();await respond(good);assert.equal(sent.length,2);
  b.add(job(7));await turn();await respond({code:'CAPTCHA_REQUIRED'});assert.equal(sent.length,3);assert.match(sent[2],/人工验证/);
});
