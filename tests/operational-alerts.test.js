'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {accountObserver,quoteVoiceAlert}=require('../operational-alerts');
const {deliver,watchdog}=require('../feishu-worker');

test('登录过期与需验证按账号、按状态变化报告，不把新账号当成失效',()=>{
  const sent=[],scan=accountObserver(s=>sent.push(s));
  const set=(status,probe)=>scan('瓜子',[{id:'a',label:'一号',status}],probe);
  set('signed-out');set('unchecked',{anonymousId:'a'});assert.deepEqual(sent,[]);
  set('authenticated');set('unchecked');set('signed-out');set('signed-out');
  scan('车300',[{id:'a',label:'二号',status:'expired'}]);
  set('authenticated');set('unchecked',{anonymousId:'a'});set('verification-required');set('verification-required');
  scan('瓜子',[]);set('signed-out',{anonymousId:'a',hadSession:true});
  assert.deepEqual(sent.map(s=>s.split(' ')[0]),['瓜子｜一号','车300｜二号','瓜子｜一号','瓜子｜一号','瓜子｜一号']);
  assert.match(sent[3],/人工验证/);
});
test('报价音频只告警合成错误和合成超时，不向群发送原始错误、路径或凭据',()=>{
  const f=(stage,reason,reasonCode)=>quoteVoiceAlert({stage,reason,reasonCode,quoteId:42});
  assert.match(f('合成失败','未返回音频'),/#42.*未返回音频/);
  assert.match(f('取消','生成超过 15 秒','SYNTH_TIMEOUT'),/超过 15 秒/);
  for(const stage of ['取消','播放失败','播完'])assert.equal(f(stage,'手动停止'),'');
  const unknown=f('合成失败','/private/credentials 内部错误');assert.match(unknown,/本机日志/);assert.doesNotMatch(unknown,/credentials/);
});
test('独立心跳区分主进程和主窗口、同一次卡住只报一次；关闭窗口和系统睡眠不误报',()=>{
  let now=0;const events=[],w=watchdog(s=>events.push(s),()=>now);
  const ticks=(n,main=false,ui=false)=>{while(n--){now+=2000;if(main)w.beat();if(ui)w.uiBeat();w.tick();}};
  w.watchUI(true);ticks(14,true);assert.equal(events.length,0);ticks(5,true);assert.equal(events.length,1);
  assert.match(events[0],/主窗口/);ticks(1,true,true);ticks(15,true);assert.equal(events.length,2);
  w.watchUI(false);ticks(20,true);assert.equal(events.length,2);
  w.watchUI(true);ticks(20);assert.equal(events.length,3);assert.match(events[2],/主进程连续/);
  ticks(1,true,true);now+=3600000;w.tick();ticks(10,true,true);assert.equal(events.length,3);
});
test('发送确认业务 code，不记录错误正文或地址；支持飞书签名',async()=>{
  const cfg={webhook:'unused',secret:'test-only'};
  await deliver(cfg,'【测试】',async(_,o)=>{
    const b=JSON.parse(o.body);assert.deepEqual(b.content,{text:'【测试】'});assert.equal(o.redirect,'error');
    assert.equal(b.sign,require('node:crypto').createHmac('sha256',b.timestamp+'\n'+cfg.secret).digest('base64'));
    return Response.json({code:0});
  });
  await assert.rejects(deliver(cfg,'test',async()=>Response.json({code:19024,msg:'private'})),{message:'机器人返回错误码 19024'});
  await assert.rejects(deliver(cfg,'test',async()=>new Response('private',{status:503})),{message:'HTTP 503'});
  await assert.rejects(deliver(cfg,'test',async()=>{throw Error('private URL')}),{message:'网络连接失败或超时'});
});
