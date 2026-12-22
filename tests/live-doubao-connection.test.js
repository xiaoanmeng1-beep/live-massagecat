'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DoubaoAppService}=require('../doubao-app-service');
const {DoubaoAppRuntime}=require('../doubao-app-runtime');
const {DoubaoAppDirect}=require('../integrations/doubao/app-direct.cjs');
const {registerDoubao}=require('../doubao-feature');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function gate(){
  let resolve;const promise=new Promise(r=>{resolve=r});
  return {promise,resolve};
}
function setup(t,platform='win32'){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'2cat-room-test-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const file=platform==='win32'?'D:\\应用\\Doubao\\Doubao.exe':'/Applications/Doubao.app';
  const exe=platform==='win32'?file:file+'/Contents/MacOS/Doubao';
  const events=[],calls=[];
  let pid=71,debug=false,installed=true,session=0;
  const runtime=new DoubaoAppRuntime({platform,exists:()=>installed,env:{},wait:tick,
    checkPid:id=>{if(pid!==id||!debug)throw Error('ESRCH')},
    run:async(name,args,options)=>{
      assert.equal(options.windowsHide,true);
      if(name.endsWith('PlistBuddy'))return {stdout:'com.bot.pc.doubao'};
      if(name==='powershell.exe')return {stdout:''};
      if(platform==='win32'){assert.equal(name,'taskkill.exe');assert.deepEqual(args,['/PID',String(pid),'/T']);}
      else{assert.equal(name,'/bin/kill');assert.deepEqual(args,['-TERM',String(pid)]);}
      events.push('stop');pid=0;debug=false;
      // A helper can exit before taskkill processes the last child.
      if(platform==='win32')throw Object.assign(Error('already closed'),{code:128});
      return {stdout:''};
    }});
  runtime.processes=async()=>pid?[{pid,ppid:1,exe},...(platform==='win32'?[{pid:pid+1,ppid:pid,exe}]:[])]:[];
  runtime.listeners=async()=>debug?[{pid,address:'127.0.0.1'}]:[];
  runtime.launch=async(target,mode)=>{
    assert.equal(target,file);assert.equal(pid,0);pid=80+events.length;debug=mode;
    events.push(mode?'managed':'normal');
  };
  const direct={
    newWindow:()=>assert.fail('extra window'),endWindow:()=>assert.fail('closed user window'),
    status:async()=>({ok:true}),close:async()=>{},
    ask:async req=>{
      calls.push(req);
      if(!req.conversationId)session++;
      return {ok:true,attempted:true,conversationId:req.conversationId||String(100000000000+session),reply:'回执'};
    }
  };
  const client=new DoubaoAppService({runtime,direct,directory,wait:tick});
  client.settings.initialPrompt='初始化';client.settings.requestTemplate='{留言}';
  const frame={},wc={mainFrame:frame},handlers={};
  const feature=registerDoubao({app:new EventEmitter(),ipcMain:{handle:(key,fn)=>handlers[key]=fn},
    getWindow:()=>({webContents:wc}),createClient:()=>client});
  const call=(k,p)=>handlers['doubao:'+k]({sender:wc,senderFrame:frame},p);
  return {client,feature,runtime,direct,call,calls,events,file,
    open:(auto=false)=>call('open',{confirmed:true,reuseConnected:auto}),close:()=>call('close'),
    ask:prompt=>call('ask',{prompt}),uninstall:()=>{installed=false}};
}

for(const platform of ['win32','darwin']){
  test(platform+' · 连接与直播联动只建一个会话；重连换对话；断开只还原受管进程',async t=>{
    const f=setup(t,platform);
    const [manual,auto]=await Promise.all([f.open(),f.open(true)]);
    assert.equal(manual.initialPromptSent,true);assert.equal(auto.settings.conversationId,manual.settings.conversationId);
    assert.deepEqual(f.events,['stop','managed']);assert.equal(f.calls.length,1);
    const recognizer=f.feature.recognizer();assert.ok(recognizer);
    assert.ok(await f.call('live',true));
    assert.ok((await f.open(true)).reused);
    await f.ask('第一条');await f.ask('第二条');
    assert.deepEqual(f.calls.map(q=>[q.prompt,q.conversationId]),[
      ['初始化',''],['第一条','100000000001'],['第二条','100000000001']]);
    const [a,b]=await Promise.all([f.close(),f.close()]);
    assert.equal(a.connected,false);assert.equal(b.closed,true);assert.equal(f.feature.recognizer(),null);
    assert.deepEqual(f.events,['stop','managed','stop','normal']);
    assert.equal((await f.ask('断开后')).code,'CONNECT_FIRST');
    assert.equal((await f.open()).settings.conversationId,'100000000002');
    assert.equal(f.calls.length,4);assert.equal(f.calls[3].prompt,'初始化');
    await f.close();
  });

  test(platform+' · 正在回复和两条排队时可立刻断开；重连后旧答案不写回', {timeout:2500},async t=>{
    const f=setup(t,platform),pending=gate(),real=f.direct.ask;
    await f.open();await f.call('live',true);
    f.direct.ask=()=>pending.promise;
    const first=f.ask('慢问题'),second=f.ask('排队二'),third=f.ask('排队三');await tick();
    assert.equal(f.client.queue.pending.length,2);
    assert.equal((await f.open(true)).reused,true);
    const close=f.close();
    assert.equal(f.client.connected,false);assert.equal(f.feature.recognizer(),null);
    const stopped=await close;assert.equal(stopped.ok,true);assert.equal(stopped.connected,false);
    assert.equal((await first).code,'LIVE_CANCELLED');
    for(const result of await Promise.all([second,third]))assert.ok(result.ignored);
    f.direct.ask=real;const next=await f.open();
    pending.resolve({ok:true,reply:'旧答案',conversationId:'100000000001'});await tick();
    assert.equal(f.client.settings.conversationId,next.settings.conversationId);
    assert.equal(f.client.uncertain,false);
    const reply=await f.ask('新问题');assert.equal(reply.reply,'回执');
    assert.equal(f.calls.at(-1).conversationId,'100000000002');
    assert.deepEqual(f.calls.map(q=>q.prompt),['初始化','初始化','新问题']);
    await f.close();
  });
}
test('发现、端口检查与初始化过程中均可取消；慢回执不抢回新对话', {timeout:3000},async t=>{
  for(const step of ['discover','listeners','status','ask']){
    const f=setup(t),pending=gate(),target=['discover','listeners'].includes(step)?f.runtime:f.direct,original=target[step];
    let started=false;
    target[step]=()=>{started=true;return pending.promise};
    const open=f.open();await tick();assert.equal(started,true);
    assert.equal(f.client.connected,false);
    assert.equal((await f.close()).ok,true);assert.equal((await open).code,'LIVE_CANCELLED');
    assert.equal(f.feature.recognizer(),null);
    target[step]=original.bind(target);
    const next=await f.open();assert.equal(next.initialPromptSent,true);
    pending.resolve(step==='discover'?f.file:step==='listeners'?[]:{ok:true,conversationId:'888888888888'});await tick();
    assert.equal(f.client.settings.conversationId,'100000000001');
    assert.equal(f.client.connected,true);assert.equal(f.calls.length,1);await f.close();
  }
});
test('Windows 进程切换中取消：等旧进程退出，只还原普通启动，不再新建对话',async t=>{
  const f=setup(t),pending=gate(),run=f.runtime.run;
  f.runtime.run=async(name,args,opts)=>{
    if(name==='taskkill.exe')await pending.promise;
    return run(name,args,opts);
  };
  const attempt=f.open();await tick();assert.ok(f.runtime.switching);
  const cleanup=f.close();assert.equal(f.client.connected,false);
  assert.equal((await attempt).code,'LIVE_CANCELLED');
  pending.resolve();
  assert.equal((await cleanup).ok,true);assert.deepEqual(f.events,['stop','normal']);
  assert.equal(f.calls.length,0);assert.equal(f.runtime.managedPath,'');
});
test('手动已连接但账号后来登出：连接直播不得假报已连接，不二次初始化',async t=>{
  const f=setup(t);await f.open();
  f.direct.status=async()=>({ok:false,code:'LOGIN_REQUIRED'});
  const result=await f.open(true);
  assert.equal(result.connected,false);assert.equal(result.code,'LOGIN_REQUIRED');
  assert.equal(f.calls.length,1);assert.equal(f.feature.recognizer(),null);
  await f.close();
});
test('旧设置面板上的状态检查晚于连接成功：不抹掉新进程和会话',async t=>{
  const f=setup(t),pending=gate(),listeners=f.runtime.listeners;
  f.runtime.listeners=()=>pending.promise;
  const passive=f.call('status');await tick();
  f.runtime.listeners=listeners;
  assert.ok((await f.open()).ok);pending.resolve([]);await passive;
  assert.ok(f.client.connected);assert.ok(f.feature.recognizer());
  assert.ok((await f.ask('验收')).ok);assert.equal(f.calls.length,2);await f.close();
});
test('初始提示词无确认、登录失败：不注册自动回复，不退回旧会话，不反复发送',async t=>{
  for(const code of ['LOGIN_REQUIRED','REPLY_TIMEOUT','MISSING_RECEIPT']){
    const f=setup(t);let sends=0;f.client.settings.conversationId='999999999999';
    if(code==='LOGIN_REQUIRED')f.direct.status=async()=>({ok:false,code});
    f.direct.ask=async()=>{sends++;return code==='MISSING_RECEIPT'?{ok:true,reply:'准备'}:{ok:false,code,attempted:true}};
    const r=await f.open(true);
    assert.equal(r.code,code);assert.equal(r.connected,false);
    assert.equal(await f.call('live',true),false);assert.equal(f.feature.recognizer(),null);
    assert.equal((await f.ask('不发送')).ok,false);
    assert.equal(sends,code==='LOGIN_REQUIRED'?0:1);
    assert.equal((await f.close()).ok,true);
  }
});
test('固定网页目标；刷新顺序变化不换窗口，目标消失不重开，断开后才重新选择',async t=>{
  const adapter=new DoubaoAppDirect(),seen=[];
  let ids=['first','other'];
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'http://127.0.0.1:9225/json/list');
    return Response.json(ids.map(id=>({id,type:'page',url:'doubao://doubao-chat/chat/',
      webSocketDebuggerUrl:'ws://127.0.0.1:9225/'+id})));
  });
  class TestSocket extends EventTarget{
    constructor(url){super();seen.push(new URL(url).pathname);queueMicrotask(()=>this.dispatchEvent(new Event('open')))}
    close(){this.dispatchEvent(new Event('close'))}
    send(text){
      const {id,method}=JSON.parse(text);assert.equal(method,'Runtime.evaluate');
      const data=JSON.stringify({id,result:{result:{value:{ok:true}}}});
      queueMicrotask(()=>this.dispatchEvent(new MessageEvent('message',{data})));
    }
  }
  const prior=globalThis.WebSocket;globalThis.WebSocket=TestSocket;t.after(()=>{globalThis.WebSocket=prior});
  assert.ok((await adapter.status()).ok);ids.reverse();
  assert.ok((await adapter.status()).ok);
  ids=['other'];assert.equal((await adapter.status()).code,'DOUBAO_CHAT_RUNTIME_MISSING');
  await adapter.close();assert.ok((await adapter.status()).ok);
  assert.deepEqual(seen,['/first','/first','/other']);assert.equal(adapter.clients.size,0);
  await adapter.close();
});
