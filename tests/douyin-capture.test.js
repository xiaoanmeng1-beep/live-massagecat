'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),vm=require('node:vm');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const {CaptureAccount,CaptureVault,header,profile,liveCookies,registerCaptureAccount}=require('../douyin-capture-account');
const {ownProfile,official,setDetails}=require('../douyin-capture-window');
const {normalizeBridgeEvent}=require('../douyin-bridge');
const next=()=>new Promise(r=>setImmediate(r));
const fake='isolated-test-value';
const base=1800000000000;
const cookie={domain:'.douyin.com',name:'sessionid',value:fake,path:'/',secure:true,httpOnly:true};
const good={state:'verified',nickname:'本地账号',avatar:'https://p3.douyinpic.com/test.jpg',cookies:[cookie]};
function fixture(saved=null){
  const steps=[],notifications=[],switches=[],timers=new Map();
  let time=base;
  const portal={run(o){return new Promise(resolve=>steps.push({...o,finish:resolve}));},
    cancel(){},focus(){this.focused=true;}};
  const vault={read(){return saved;},write(v){saved=v||{expired:true};},forget(){saved=null;}};
  const clock={setTimeout(f,ms){const t={f,at:time+ms};timers.set(t,t);return t;},clearTimeout(t){timers.delete(t);}};
  const tick=ms=>{time+=ms;for(const t of [...timers.keys()])if(t.at<=time&&timers.delete(t))t.f();};
  const opts={vault,portal,clock,now:()=>time,notify:s=>notifications.push(s),sync:()=>switches.push(!!a.forReader())};
  const a=new CaptureAccount(opts);
  return {a,steps,vault,portal,switches,notifications,tick,timers};
}
test('空白安装走游客；扫码一次后保留登录，断开不丢，重新启动时验证但不再弹登录',async()=>{
  const r=fixture(),a=r.a;
  await a.restore();assert.equal(a.snapshot().state,'guest');assert.equal(a.forReader(),'');
  assert.equal(a.login().opening,true);a.login();
  assert.equal(r.steps.length,1);assert.equal(r.portal.focused,true);
  r.steps[0].finish(good);await next();
  assert.deepEqual(r.switches,[true]);assert.equal(a.snapshot().nickname,good.nickname);
  assert.equal(a.forReader(),'sessionid='+fake);
  assert.ok(!JSON.stringify(r.notifications).includes(fake));
  a.close();assert.equal(a.forReader(),'');assert.equal(r.timers.size,0);
  const second=fixture(r.vault.read());
  const checked=second.a.restore();assert.equal(second.steps[0].visible,false);
  assert.equal(second.a.snapshot().state,'checking');
  second.steps[0].finish(good);await checked;
  assert.equal(second.a.snapshot().state,'signed-in');assert.equal(second.switches.length,0);
  assert.equal(second.a.logout().state,'guest');assert.equal(second.vault.read(),null);
  assert.equal(second.a.forReader(),'');
});
test('网络失败不当作过期；确认无效后提示并退到游客，重登只切采集身份',async()=>{
  const r=fixture(good),a=r.a;
  const result=a.restore();r.steps[0].finish({state:'unknown'});await result;
  assert.equal(a.snapshot().state,'unknown');assert.ok(a.forReader());assert.equal(r.vault.read(),good);
  a.checkAfterFailure();a.checkAfterFailure();assert.equal(r.steps.length,2);
  r.steps[1].finish({state:'revoked'});await next();
  assert.equal(a.snapshot().state,'expired');assert.equal(a.snapshot().nickname,good.nickname);
  assert.equal(a.forReader(),'');assert.deepEqual(r.switches,[false]);
  const reopened=fixture(r.vault.read()),recheck=reopened.a.restore();
  assert.equal(reopened.a.snapshot().state,'expired');assert.equal(reopened.a.forReader(),'');
  reopened.steps[0].finish({state:'unknown'});await recheck;
  assert.equal(reopened.a.snapshot().state,'expired');assert.equal(reopened.a.forReader(),'');
  a.login();r.steps[2].finish({state:'cancelled'});await next();
  assert.equal(a.snapshot().state,'expired');
  a.login();r.steps[3].finish({...good,nickname:'另一个用户'});await next();
  assert.deepEqual(r.switches,[false,true]);assert.equal(a.snapshot().nickname,'另一个用户');
});
test('二维码登录后个人页短暂显示未登录：保留加密记录，重查正常且不打断直连',async()=>{
  const r=fixture(good),a=r.a;
  const first=a.restore();r.steps[0].finish({state:'login-wall'});await first;
  assert.equal(a.snapshot().state,'unknown');assert.ok(a.forReader());assert.equal(r.vault.read(),good);
  r.tick(30000);assert.equal(r.steps.length,2);
  r.steps[1].finish(good);await next();
  assert.equal(a.snapshot().state,'signed-in');assert.deepEqual(r.switches,[]);
});
test('两次独立登录墙仅暂停采集身份；重启后确认有效自动恢复，不需要再扫',async()=>{
  const r=fixture(good),a=r.a;
  const start=a.restore();r.steps[0].finish({state:'login-wall'});await start;
  r.tick(30000);r.steps[1].finish({state:'login-wall'});await next();
  assert.equal(a.snapshot().state,'expired');assert.equal(a.forReader(),'');
  assert.deepEqual(r.switches,[false]);assert.equal(r.vault.read().paused,true);
  const nextApp=fixture(r.vault.read()),restored=nextApp.a.restore();
  assert.equal(nextApp.a.forReader(),'');assert.equal(nextApp.steps[0].visible,false);
  nextApp.steps[0].finish(good);await restored;
  assert.equal(nextApp.a.snapshot().state,'signed-in');assert.ok(nextApp.a.forReader());
  assert.deepEqual(nextApp.switches,[true]);assert.ok(!nextApp.vault.read().paused);
});
test('登录凭据续期仅替换采集连接，普通网页标记变化不触发重连',async()=>{
  const r=fixture(good),a=r.a;
  const first=a.restore();
  r.steps[0].finish({...good,cookies:[cookie,{...cookie,name:'ttwid',value:'other'}]});await first;
  assert.deepEqual(r.switches,[]);
  const second=a.check();r.steps[1].finish({...good,cookies:[{...cookie,value:'rotated'}]});await second;
  assert.deepEqual(r.switches,[true]);assert.equal(a.forReader(),'sessionid=rotated');
});
test('超过本地登录有效期立即清理，已知过期不尝试使用旧会话',async()=>{
  const r=fixture();r.a.login();
  r.steps[0].finish({...good,cookies:[{...cookie,expirationDate:base/1000+20}]});
  await next();r.tick(19999);assert.equal(r.a.snapshot().state,'signed-in');
  r.tick(1);assert.equal(r.a.snapshot().state,'expired');assert.deepEqual(r.switches,[true,false]);
  assert.equal(r.a.forReader(),'');assert.equal(r.steps.length,1);
});
test('迟到的网页成功或失效回调不复活已退出账号，不覆盖新扫码',async()=>{
  const r=fixture(good);const check=r.a.restore();
  r.a.login();r.steps[1].finish({...good,nickname:'新绑定'});await next();
  r.steps[0].finish({state:'expired'});await check;
  assert.equal(r.a.snapshot().nickname,'新绑定');
  r.a.login();r.a.logout();r.steps[2].finish(good);await next();
  assert.equal(r.vault.read(),null);assert.equal(r.a.snapshot().state,'guest');
  assert.deepEqual(r.switches,[true,false]);
});
test('只接受用于抖音直播域的本次登录会话，不把私信账号或其他域交给采集器',()=>{
  const invalid=[{...cookie,path:'/im'},{...cookie,domain:'www.douyin.com'},
    {...cookie,domain:'.douyin.com.bad.test'},{...cookie,name:'private-other-field'},
    {...cookie,expirationDate:base/1000},{...cookie,value:'a\nb'},{...cookie,value:'a;b'}];
  assert.equal(header(invalid,base),'');
  assert.equal(header([cookie,...invalid],base),'sessionid='+fake);
  assert.ok(!header([{...cookie,name:'ttwid'}],base));
  assert.equal(liveCookies([cookie,cookie],base).length,1);
  const scoped=setDetails({...cookie,hostOnly:true,domain:'live.douyin.com'});
  assert.equal(scoped.domain,undefined);assert.equal(scoped.url,'https://live.douyin.com/');
  assert.equal(profile({avatar:'https://x.byteimg.com.other.test/p.jpg'}).avatar,'');
  assert.equal(official('https://www.douyin.com/user/self'),true);
  for(const u of ['http://www.douyin.com','https://douyin.com.evil.test/','https://bad@www.douyin.com','file:///foo','javascript:alert(1)'])assert.equal(official(u),false);
});
test('空白页和验证页不是掉登录；抖音游客页也有未登录标题、获赞和粉丝',()=>{
  const probe=(name,body,pathname='/user/self')=>{
    const el={getClientRects:()=>[{}],innerText:name};
    const box={innerText:body,querySelector:q=>q.includes('h1')?el:null,querySelectorAll:()=>[]};
    return vm.runInNewContext('('+ownProfile.toString()+')()',{location:{origin:'https://www.douyin.com',pathname},
      document:{body:{innerText:body},querySelector:()=>box}});
  };
  assert.equal(probe('未登录','未登录\n关注\n粉丝\n获赞\n登录后即可观看喜欢、收藏的视频\n扫码登录').signedOut,true);
  for(const blank of ['','验证后继续','网络连接异常','未登录\n粉丝\n获赞']){
    const x=probe('未登录',blank);assert.ok(!x.signedOut&&!x.self);
  }
  assert.equal(probe('采集用户','采集用户\n编辑资料\n抖音号：1').nickname,'采集用户');
  assert.ok(!probe('其他人','其他人\n获赞','/user/somebody').self);
});
test('采集会话只存系统密文；退出只清本机采集文件，私信文件保持不动',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'capture-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,'douyin-dm'));const dm=path.join(dir,'douyin-dm','session.bin');fs.writeFileSync(dm,'fixture');
  let inMemory;
  const vault=new CaptureVault(dir,{isEncryptionAvailable:()=>true,encryptString(value){inMemory=value;return Buffer.from('protected');},
    decryptString:()=>inMemory});
  vault.write(good);assert.equal(fs.readFileSync(vault.file,'utf8'),'protected');
  assert.equal(vault.read().nickname,'本地账号');
  const locked=new CaptureVault(dir,{isEncryptionAvailable:()=>false});
  assert.throws(()=>locked.write(good),/STORAGE_UNAVAILABLE/);
  assert.equal(fs.readFileSync(vault.file,'utf8'),'protected');
  vault.write(null);assert.ok(vault.read().expired);vault.forget();
  assert.ok(!fs.existsSync(vault.file));assert.equal(fs.readFileSync(dm,'utf8'),'fixture');
});
test('只主界面管理登录；网页、子框架和其他窗口无权操作或获得会话',()=>{
  const map={},mainFrame={},webContents={mainFrame};
  const a=registerCaptureAccount({electron:{ipcMain:{handle:(k,v)=>map[k]=v}},directory:'/not-used',getWindow:()=>({webContents}),sync(){}});
  assert.deepEqual(Object.keys(map).sort(),['capture:login','capture:logout','capture:status']);
  for(const handler of Object.values(map)){
    assert.throws(()=>handler({sender:{},senderFrame:mainFrame}));
    assert.throws(()=>handler({sender:webContents,senderFrame:{}}));
  }
  assert.equal(map['capture:status']({sender:webContents,senderFrame:mainFrame}).state,'guest');a.close();
});
test('只在右侧提示掉线：游客、临时读不到、确认过期、扫码重连和迟到的旧状态',async()=>{
  const elements=new Map();
  const el=id=>{
    if(!elements.has(id))elements.set(id,{hidden:true,dataset:{},listeners:{},
      addEventListener(k,f){this.listeners[k]=f;},
      setAttribute(k,v){this[k]=v;},getAttribute(k){return this[k];},
      removeAttribute(k){delete this[k];},toggleAttribute(k,on){if(on)this[k]='';else delete this[k];}});
    return elements.get(id);
  };
  let publish,report,resolveOld,clicks=0;
  const api={onChange:f=>publish=f,status:()=>new Promise(r=>resolveOld=r),
    login:async()=>{clicks++;return {revision:4,state:'expired',opening:true};}};
  const desktop={captureAccount:api,onLiveStatus:f=>report=f,getLiveStatus:async()=>({connected:false})};
  vm.runInNewContext(fs.readFileSync(require.resolve('../app/douyin-capture-view.js'),'utf8'),{
    document:{getElementById:el,querySelector:()=>el('tab')},
    window:{desktop,ButtonLoading:{run:(_b,doIt)=>doIt()}}});
  publish({state:'guest',revision:1});assert.equal(el('captureLogin').textContent,'登录抖音');
  publish({state:'unknown',revision:2,nickname:'采集员',note:'正在重试'});
  assert.equal(el('captureLoginWarning').hidden,true);
  publish({state:'expired',revision:3,nickname:'采集员'});
  report({connected:true,process:{capture:{access:'guest',mode:'direct'}}});
  resolveOld({state:'signed-in',revision:1});await next();
  assert.equal(el('captureLoginWarning').hidden,false);
  assert.equal(el('tab')['data-capture-expired'],'');
  assert.equal(el('captureLogin').hidden,false);
  assert.equal(el('captureLogin').textContent,'重新登录');
  assert.match(el('captureNotice').textContent,/游客/);
  await el('captureLogin').listeners.click();assert.equal(clicks,1);
  assert.equal(el('captureState').textContent,'等待登录');
  publish({state:'signed-in',revision:5,nickname:'已确认'});
  report({connected:true,process:{capture:{access:'account',mode:'direct'}}});
  assert.equal(el('tab')['data-capture-expired'],undefined);
  assert.ok(el('captureLoginWarning').hidden&&el('captureLogin').hidden&&el('captureNotice').hidden);
  assert.equal(el('captureLogout').hidden,false);assert.equal(el('captureName').textContent,'已确认');
});
test('会话仅经子进程私有管道，命令行、环境和直播状态没有会话内容',async()=>{
  const {openDirect}=await import('../douyin-direct.mjs');
  const mock=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){},exitCode:null});
  let sent='';
  mock.stdin.on('data',c=>sent+=c);
  const key=header([cookie],base);
  const stop=openDirect('demo27fb',()=>{},(_,args,opts)=>{
    assert.deepEqual(args,['demo27fb','--account-stdin']);assert.ok(!JSON.stringify(opts).includes(fake));return mock;
  },key);
  assert.equal(sent,key+'\n');stop();
  assert.throws(()=>openDirect('demo27fb',()=>{},()=>mock,key+'\nextra'));
});
test('直连登录、过期、重新扫码不重放上一条、不串房；账号读失败先退游客再考虑网页',async()=>{
  const {listenRoom}=await import('../douyin-direct.mjs');
  const calls=[],seen=[],statuses=[];let failures=0,web=0;
  const room='demo27fb';
  const stop=listenRoom(room,{session:'a',report:(...args)=>statuses.push(args),onEvent:r=>seen.push(r.msgId),
    onSessionFailure:()=>++failures,onBrowser(){web++;return ()=>{};},
    open:(r,cb,key)=>{
      const c={key,send(kind,msgId){cb({room:r,kind,msgId,roomId:'111111',account:!!key});}};
      calls.push(c);return ()=>{c.closed=true;};
    }});
  calls[0].send('ready');calls[0].send('event','21');
  stop.setSession('');assert.equal(calls[0].closed,true);
  calls[0].send('event','77');calls[1].send('ready');calls[1].send('event','21');calls[1].send('event','22');
  stop.setSession('b');calls[2].send('ready');calls[2].send('event','23');
  assert.deepEqual(seen,['21','22','23']);assert.deepEqual(calls.map(c=>c.key),['a','','b']);
  assert.deepEqual(statuses.filter(x=>x[0]==='listening').map(x=>x[3]),['account','guest','account']);
  calls[2].send('failed');await new Promise(r=>setTimeout(r,12));
  assert.equal(failures,1);assert.equal(web,0);assert.equal(calls[3].key,'');
  calls[3].send('ready');calls[3].send('event','24');stop();stop.setSession('a');
  assert.equal(calls.length,4);assert.deepEqual(seen,['21','22','23','24']);
});
test('游客重复占位 ID 不作为私信或上下文身份，消息号及昵称保留',async()=>{
  const {directEvent,deliverDirectTicket}=await import('../douyin-direct.mjs');
  const room='111111',row={room,uid:'111111',type:'comment',name:'王***',text:'看看',avatar:'https://p3.douyinpic.com/shared.jpg'};
  const {event,ticket}=directEvent(row);
  assert.equal(event.name,row.name);assert.equal(event.userId,undefined);assert.equal(ticket.avatar,'');
  const sent=[];deliverDirectTicket(ticket,m=>sent.push(m));assert.equal(sent.length,1);assert.equal(sent[0].reason,'no-avatar');
  const normalized=normalizeBridgeEvent({...event,userId:'uid:111111',eventId:'111111'});
  assert.equal(normalized.userId,'');assert.equal(normalized.room,room);assert.equal(normalized.eventId,'111111');
  assert.equal(directEvent({...row,uid:'22222'}).event.userId,'uid:22222');
});
