'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
const {normalizeRoom,DouyinBridgeProcess}=require('../douyin-bridge-process');
const {roomFromPage,spawnPrivateBrowser}=require('../bridge-browser.cjs');
const {captureObserver}=require('../operational-alerts');
const room='Car_shop-20356',rid='7721234567890123456';
const direct=import('../douyin-direct.mjs'),service=import('../douyin-bridge-service.mjs');

test('抖音号、@、直播链接、搜索页和纯数字房间号都保存完整标识，不提取中间的数字',()=>{
  for(const value of [room,'  @'+room,'抖音号：'+room,'＠'+room,'https://live.douyin.com/'+room+'/?room_id=123456','live.douyin.com/'+room])
    assert.equal(normalizeRoom(value),room,value);
  assert.equal(normalizeRoom('0001234567'),'0001234567');
  assert.equal(normalizeRoom('http://live.douyin.com/123456?foo=9876'),'123456');
  assert.equal(normalizeRoom('https://www.douyin.com/jingxuan/search/x?live_web_rid=52345&type=live'),'52345');
  assert.equal(roomFromPage('https://live.douyin.com/'+room+'?from=a'),room);
  for(const value of ['https://evil.test/123456','https://live.douyin.com.evil.test/123456',
    'live.douyin.com/12345/other','https://live.douyin.com/@abc','https://user@live.douyin.com/12345',
    'live.douyin.com/category','https://www.douyin.com/user/12345','https://live.douyin.com/?room_id=123456',
    '小王123456','a b123456','--123456','..','**','1234','12345?show','/123456','@','12345;echo','12345\\foo',{},null]){
    assert.equal(normalizeRoom(value),'',String(value));
    assert.throws(()=>spawnPrivateBrowser('.',value,false,()=>assert.fail()),/无效房间/);
  }
  assert.equal(roomFromPage('http://live.douyin.com/123456'),'');
});

test('抖音号写入配置后重开只恢复输入，手动连接前不启动采集',t=>{
  const os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'2cat-rid-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const old=process.env.DOUYIN_ROOM_ID;
  delete process.env.DOUYIN_ROOM_ID;
  t.after(()=>{if(old!==undefined)process.env.DOUYIN_ROOM_ID=old;});
  new DouyinBridgeProcess({dataDirectory:dir}).writeRoom(room);
  const next=new DouyinBridgeProcess({dataDirectory:dir});
  assert.equal(next.snapshot().room,room);assert.equal(next.snapshot().state,'idle');assert.equal(next.child,null);
});

async function rig(extra={}){
  const {listenRoom}=await direct;
  const calls=[],stages=[],events=[],timers=new Map();
  let time=1777777777400,web=0,webStops=0;
  const clock={setTimeout(fn,ms){const t={fn,at:time+ms};timers.set(t,t);return t;},clearTimeout(t){timers.delete(t);}};
  const tick=ms=>{time+=ms;for(const t of [...timers.keys()])if(time>=t.at&&timers.delete(t))t.fn();};
  const stop=listenRoom(room,{
    now:()=>time,clock,
    open(selected,receive){
      const c={room:selected,stops:0,send:(kind,fields={})=>receive({room:selected,roomId:rid,kind,...fields})};
      calls.push(c);return ()=>c.stops++;
    },
    onBrowser(){web++;return ()=>webStops++;},
    report:(phase,mode)=>stages.push(mode+'/'+phase),
    onEvent:e=>events.push(e),...extra
  });
  return {calls,events,stages,tick,stop,timers,web:()=>web,webStops:()=>webStops};
}
test('首条消息直达；不混房间、不补历史；同名同文但不同消息 ID 正常接收',async()=>{
  const r=await rig(),first=r.calls[0];
  first.send('event',{msgId:'1'});first.send('ready',{room:'other'});
  assert.equal(r.events.length,0);
  first.send('ready');
  first.send('event',{msgId:'1',roomId:'7721234567890123457'});
  first.send('event',{msgId:'2',created:1777777775});
  first.send('event',{msgId:'3',created:1777777777321});
  for(const msgId of [rid,rid,'7721234567890123457'])first.send('event',{msgId,name:'同名',text:'同一条',created:1777777777});
  assert.deepEqual(r.events.map(e=>e.msgId),[rid,'7721234567890123457']);
  assert.deepEqual(r.stages,['direct/opening','direct/listening']);
  for(let i=0;i<60;i++){r.tick(25000);first.send('beat');}
  assert.equal(r.web(),0);assert.equal(r.calls.length,1);
  r.stop();first.send('event',{msgId:'96'});first.send('failed');r.tick(100000);
  assert.equal(first.stops,1);assert.equal(r.events.length,2);assert.equal(r.web(),0);assert.equal(r.timers.size,0);
});
test('未开播与下播仅定时复查，重开后恢复，断开不会拉起网页或旧房间',async()=>{
  const r=await rig();r.calls[0].send('offline');r.calls[0].send('failed');
  assert.equal(r.stages.at(-1),'direct/offline');
  r.tick(30000);r.calls[1].send('ready');r.calls[1].send('ended');
  assert.equal(r.stages.at(-1),'direct/ended');
  r.tick(30000);r.calls[2].send('offline');r.tick(30000);r.calls[3].send('ready');
  r.calls[1].send('event',{msgId:'88'});
  assert.equal(r.events.length,0);assert.equal(r.web(),0);assert.equal(r.stages.at(-1),'direct/listening');
  r.stop();r.tick(30000);assert.equal(r.calls.length,4);
  const unknown=await rig();unknown.calls[0].send('not-found');unknown.tick(90000);
  assert.equal(unknown.stages.at(-1),'direct/not-found');assert.equal(unknown.web(),0);unknown.stop();
});
test('连接失败、超时和进程退出只回退一次；重连后缓存的原消息不重复发',async()=>{
  for(const trigger of ['error','timeout']){
    const r=await rig(),first=r.calls[0];
    if(trigger==='error')first.send('failed');else r.tick(16000);
    first.send('failed');first.send('event');first.send('ready');r.tick(100000);
    assert.equal(r.web(),1);assert.equal(first.stops,1);assert.equal(r.events.length,0);
    r.stop();r.stop();assert.equal(r.webStops(),1);
  }
  const r=await rig();
  r.calls[0].send('ready');r.calls[0].send('event',{msgId:rid});r.calls[0].send('failed');
  assert.equal(r.web(),0);r.tick(2000);
  r.calls[1].send('ready');r.calls[1].send('event',{msgId:rid});
  assert.equal(r.events.length,1);r.calls[1].send('failed');assert.equal(r.web(),1);
  r.stop();
  const forced=await rig({browserOnly:true});assert.equal(forced.web(),1);assert.equal(forced.calls.length,0);forced.stop();
});
test('直连子进程使用独立可执行文件、按行解码，关闭后不转发迟到事件',async()=>{
  const {openDirect,collectorFile}=await direct;
  const mock=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough(),exitCode:null,kill(){this.killed=true;}});
  const got=[],stop=openDirect(room,r=>got.push(r),(file,args,opt)=>{
    assert.equal(file,collectorFile());assert.deepEqual(args,[room]);
    assert.equal(opt.windowsHide,true);assert.equal(opt.env.DOUYIN_COOKIE,undefined);
    assert.equal(opt.shell,undefined);return mock;
  });
  assert.match(collectorFile('win32','x64').replaceAll('\\','/'),/app\/douyin-live\/win32-x64\/collector.exe$/);
  assert.match(collectorFile('darwin','arm64').replaceAll('\\','/'),/app\/douyin-live\/darwin-arm64\/collector$/);
  const row=Buffer.from(JSON.stringify({room,kind:'event',text:'报价啦'})+'\n');
  mock.stdout.write('noise\n{"room":"old"}\n');
  mock.stdout.write(row.subarray(0,-4));mock.stdout.write(row.subarray(-4));
  stop();mock.emit('close');mock.stdout.end(row);
  assert.equal(mock.killed,true);assert.deepEqual(got,[{room,kind:'event',text:'报价啦'}]);
});
test('同名观众不串号；仅真实入队回执取出该条头像和身份，不向公屏暴露原始资料',async()=>{
  const {directEvent,deliverDirectTicket}=await direct;
  const {mapGift,avatarAdmissions}=await service;
  const sent=[],admissions=avatarAdmissions(()=>{},t=>deliverDirectTicket(t,m=>sent.push(m)));
  const row={room,name:'同名',type:'comment',text:'送出十个爱心是啥',avatar:'https://img.douyinpic.com/a.jpg',secUid:'MS4wAAA'};
  const a=directEvent({...row,uid:rid},mapGift),b=directEvent({...row,uid:'8812345678901234567',avatar:'https://img.byteimg.com/b.jpg'},mapGift);
  for(const {event,ticket} of [a,b]){
    assert.equal(event.type,'comment');assert.ok(event.userId.startsWith('uid:'));
    assert.ok(!('avatar' in event||'secUid' in event||'recipientUid' in event));
    admissions.issuedDirect(room,ticket,event.eventId);
  }
  assert.notEqual(a.event.eventId,b.event.eventId);
  const receipt={type:'queued-avatar',id:22,eventId:b.event.eventId,room};
  admissions.accept(receipt,'old');admissions.accept({...receipt,id:0},room);assert.equal(sent.length,0);
  admissions.accept(receipt,room);admissions.accept(receipt,room);
  assert.equal(sent.length,2);assert.equal(sent[0].recipientUid,'8812345678901234567');
  assert.equal(sent[0].identitySource,'wire-message-id');assert.equal(sent[1].avatar,'https://img.byteimg.com/b.jpg');
  assert.equal(admissions.take(room).length,0);admissions.reset();
  admissions.accept({...receipt,eventId:a.event.eventId},room);assert.equal(sent.length,2);
  const fake=directEvent({...row,uid:42,secUid:'bad',avatar:'https://img.douyinpic.com.evil.test/a'},mapGift);
  assert.equal(fake.ticket.avatar,'');assert.equal(fake.event.userId,undefined);
  assert.equal(directEvent({...row,type:'unknown'},mapGift),null);
  for(const type of ['join','follow'])assert.deepEqual(directEvent({...row,type},mapGift).event,{type,name:row.name,room});
  assert.deepEqual(directEvent({...row,type:'gift',gift:'啤酒',count:3},mapGift).event,{room,name:row.name,type:'gift',raw:'啤酒',gift:'beer',count:3});
});
test('直连、未开播、网页接管分开显示；下播不是采集中断',()=>{
  const src=fs.readFileSync(path.join(__dirname,'../app/renderer.js'),'utf8');
  const dom={douyinBridgeBadge:{},douyinRoomInput:{},douyinProcessStatus:{},douyinConnectionStatus:{},document:{},setDouyinBridgeMessage(text){dom.text=text;}};
  vm.runInNewContext(src.slice(src.indexOf('function renderDouyinBridgeStatus'),src.indexOf('async function connectDouyinBridgeFromForm')),dom);
  const messages=[],obs=captureObserver(m=>messages.push(m),fn=>{messages.push('scheduled');return fn;});
  obs.select(room);
  function render(phase,mode='direct'){
    const status={room,state:'connected',process:{room,state:'running',capture:{phase,room,mode}}};
    dom.renderDouyinBridgeStatus(status);obs.status(status,true);return dom.douyinBridgeBadge.textContent;
  }
  assert.equal(render('offline'),'未开播');assert.equal(render('listening'),'采集中');assert.match(dom.text,/已直连/);
  assert.equal(render('ended'),'已下播');assert.deepEqual(messages,[]);
  assert.equal(render('not-found'),'未找到');assert.equal(render('listening','browser'),'采集中');assert.match(dom.text,/网页/);
});

test('等开播时一次查房失败不弹浏览器；换房后旧房的消息和延迟回调全部失效',async()=>{
  const r=await rig();
  r.calls[0].send('offline');r.tick(30000);
  r.calls[1].send('failed');assert.equal(r.web(),0);
  r.tick(30000);r.calls[2].send('ready');r.calls[2].send('event',{msgId:rid});
  assert.equal(r.events.length,1);
  r.stop();r.calls[2].send('event',{msgId:'456'});r.calls[2].send('failed');r.tick(100000);
  assert.equal(r.events.length,1);assert.equal(r.timers.size,0);assert.equal(r.web(),0);
});
test('主播名称仅来自当前房间的直连状态，不显示旧房间的名称',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../app/renderer.js'),'utf8');
  const ui={douyinBridgeBadge:{},douyinRoomInput:{},douyinProcessStatus:{},douyinConnectionStatus:{},document:{},setDouyinBridgeMessage(text){ui.msg=text;}};
  vm.runInNewContext(source.slice(source.indexOf('function renderDouyinBridgeStatus'),source.indexOf('async function connectDouyinBridgeFromForm')),ui);
  let capture;
  const r=await rig({report:(phase,mode,anchor)=>{capture={room,phase,mode,anchor};}});
  r.calls[0].send('ready',{anchor:'测试主播'});
  const show=id=>ui.renderDouyinBridgeStatus({room:id,state:'connected',process:{state:'running',capture}});
  show(room);assert.match(ui.msg,/已直连「测试主播」/);
  show('999999');assert.doesNotMatch(ui.msg,/测试主播/);r.stop();
});

test('本地桥先连、未开播和下播不再触发空闲报价；下播保留已入队工作，手动断开才清场',()=>{
  const main=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
  let profile='',idle='',avatars='';
  const context={douyinBridgeSession:{active:true},avatarDelivery:{keepRoom:r=>{avatars=r}},
    liveCommentContext:{session:r=>{profile=r;},get room(){return profile;}},
    idleQuotes:{setSession:r=>{idle=r;},stop:()=>{idle='';}},
    monitor:null,voiceLibrary:null,mainWindow:null,hdBoard:null};
  vm.runInNewContext(main.slice(main.indexOf('function liveWorkRoom('),main.indexOf('function getLiveStatus(')),context);
  function send(phase,connected=true){
    context.publishLiveStatus({connected,room,process:{capture:{room,phase}}});
  }
  send('opening');assert.equal(idle,'');
  send('offline');assert.equal(idle,'');
  send('listening');assert.equal(idle,room);assert.equal(profile,room);
  send('ended');assert.equal(idle,'');assert.equal(profile,room);assert.equal(avatars,room);
  context.douyinBridgeSession.active=false;send('ended',false);
  assert.equal(profile,'');assert.equal(idle,'');assert.equal(avatars,'');
});

test('连接入口和本地接收过滤使用同一个抖音号，输入 @ 或粘贴链接也不会吞掉真实留言',async()=>{
  const {DouyinBridgeSession}=require('../douyin-bridge-process');
  const calls=[];
  const proc={start:value=>calls.push(value),waitUntilReady:async()=>{},snapshot:()=>({})};
  const client={setRoom:value=>calls.push(value),connect(){},snapshot:()=>({})};
  const s=new DouyinBridgeSession(proc,client);
  await s.connect('＠'+room);await s.connect('https://live.douyin.com/'+room+'?room_id='+rid);
  await assert.rejects(s.connect('https://not-douyin.test/'+room));
  assert.deepEqual(calls,[room,room,room,room]);
});

test('一开播就使用之前保存的抖音号；临时断线先直连重试，不靠评论数量判断',async()=>{
  const r=await rig();
  r.calls[0].send('offline');r.tick(30000);
  assert.equal(r.calls[1].room,room);r.calls[1].send('ready');
  r.calls[1].send('failed');r.tick(2000);
  assert.equal(r.web(),0);assert.equal(r.calls[2].room,room);
  r.calls[2].send('ready');r.tick(70000);r.calls[2].send('beat');
  r.tick(15000);assert.equal(r.calls.length,3);r.stop();
});
