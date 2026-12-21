'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const accountState=require('../app/account-state');
const {DataStore}=require('../data-store'),{GuaziAccounts}=require('../guazi-electron'),{QuoteAccountPool}=require('../quote-account-pool');
const main=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8'),renderer=fs.readFileSync(path.join(__dirname,'../app/renderer.js'),'utf8');

test('账号卡片仅三种状态；从未登录的空槽隐藏，过期的历史账号保留',()=>{
  for(const status of ['signed-out','opening','unchecked','error','verification-required'])
    assert.equal(accountState.view({status}).visible,false,status);
  for(const [status,label] of Object.entries({authenticated:'已登录',expired:'已失效','signed-out':'已失效',unknown:'已失效',unchecked:'已失效',cooldown:'限制中','verification-required':'限制中'})){
    const view=accountState.view({status,everAuthenticated:true});assert.equal(view.visible,true);assert.equal(view.label,label);
  }
  assert.equal(accountState.view({status:'checking',everAuthenticated:true}).busy,true);
  assert.equal(accountState.view({status:'unchecked',everAuthenticated:true,checking:false}).busy,false,'failed check must end loading and allow refresh');
  assert.match(accountState.view({status:'unknown',everAuthenticated:true}).detail,/尚未确认/);
  assert.equal(accountState.view({status:'authenticated'},{status:'cooldown'}).label,'限制中');
  assert.equal(accountState.hasLoginHistory({phoneMask:'188****0001'}),true);
  assert.equal(accountState.hasLoginHistory({requests:3,status:'unchecked'}),true);
  assert.equal(accountState.hasLoginHistory({hasSession:true,status:'unchecked'}),false,'cookie presence alone is not a successful login');
});

test('车300登录成功记录落库；取消新登录无卡片；重启后失效账号仍可重新登录',()=>{
  const dataStore=new DataStore(':memory:');
  const ctx={dataStore,accountState,...require('../account-phone-store'),...require('../app/account-identity'),accounts:[],monitor:null,
    quoteRecovery:{changed(){}},mainWindow:null,quotePool:null};vm.createContext(ctx);
  vm.runInContext(main.slice(main.indexOf('function initializeAccounts()'),main.indexOf('async function listAccounts()')),ctx);
  vm.runInContext(main.slice(main.indexOf('function addAccount()'),main.indexOf('async function loginAccount(')),ctx);
  try{
    ctx.initializeAccounts();assert.equal(ctx.accounts.length,1);assert.equal(accountState.hasLoginHistory(ctx.accounts[0]),false);
    const first=ctx.addAccount();assert.equal(first.id,'default');assert.equal(ctx.accounts.length,1);
    ctx.accounts[0].status='authenticated';ctx.publishAccounts();
    assert.equal(dataStore.db.prepare('SELECT ever_authenticated FROM service_accounts WHERE id=?').get('default').ever_authenticated,1);
    ctx.accounts[0].status='expired';ctx.publishAccounts();ctx.initializeAccounts();
    assert.equal(accountState.hasLoginHistory(ctx.accounts[0]),true);assert.equal(ctx.accountSnapshot()[0].everAuthenticated,true);
  }finally{dataStore.db.close();}
});

test('瓜子登录记录持久化，不以空账号、验证码页或仅有 cookie 充当成功登录',async()=>{
  const store=new DataStore(':memory:'),session={fromPartition:()=>({cookies:{flushStore:async()=>{}}})},m=new GuaziAccounts({store,session});
  try{
    const id=m.add();m.raw=async()=>({ok:false,code:'CAPTCHA_REQUIRED'});await m.refresh(id);
    assert.equal(m.snapshot()[0].everAuthenticated,false);
    m.raw=async()=>({ok:true,data:{authenticated:true}});await m.refresh(id);assert.equal(m.snapshot()[0].everAuthenticated,true);
    m.raw=async()=>({ok:false,code:'401'});await m.refresh(id);assert.equal(accountState.view(m.snapshot()[0]).label,'已失效');
    const n=new GuaziAccounts({store,session});assert.equal(n.snapshot()[0].everAuthenticated,true);
    assert.equal(accountState.view(n.snapshot()[0]).visible,true);
    m.raw=async()=>{throw Error('fixture network error')};await m.refresh(id);
    assert.equal(m.snapshot()[0].checking,false);assert.equal(accountState.view(m.snapshot()[0]).busy,false);
  }finally{m.close();store.db.close();}
});

test('连接条件：车300或瓜子任意一条已登录即可；空号、失效、限制、验证途中均不算',()=>{
  assert.equal(accountState.connectionAccess({accounts:[]}).ok,false);
  for(const status of ['signed-out','expired','unknown','unchecked','cooldown','verification-required'])
    assert.equal(accountState.connectionAccess({accounts:[{status,everAuthenticated:true}]}).ok,false,status);
  for(const provider of ['che300','guazi'])assert.equal(accountState.connectionAccess({accounts:[{provider,status:'authenticated'}]}).ok,true);
  for(const flag of ['checking','deleting','loginInProgress'])assert.equal(accountState.connectionAccess({accounts:[{status:'authenticated',[flag]:true}]}).ok,false);
  const store=new DataStore(':memory:');
  try{
    const accounts=[{id:'g',provider:'guazi',status:'authenticated'}],pool=new QuoteAccountPool({store,list:()=>accounts});
    pool.holds.guazi=Date.now()+10000;assert.equal(accountState.connectionAccess(pool.snapshot()).ok,false);
    pool.holds.guazi=0;assert.equal(accountState.connectionAccess(pool.snapshot()).ok,true);
  }finally{store.db.close();}
});

test('主进程统一拦截：缺账号时不选直播间、不启动桥；启动检查完成后再次核验',async()=>{
  const calls=[],rows=[];let resolve;
  const ctx={liveConnectIntent:0,getLiveStatus:()=>({state:'closed'}),accountState,quotePool:{snapshot:()=>({accounts:rows})},accounts:[],guaziSessionRestore:Promise.resolve(),
    liveConnectWait:require('../app/live-connect-wait'),liveAccountWaits:new Set(),emitLog(){},
    startupAccountVerification:Promise.resolve(),monitor:{capture:{select:r=>calls.push('select:'+r)}},
    douyinBridgeSession:{connect:async r=>{calls.push('connect:'+r);return {room:r}}},publishLiveStatus:()=>calls.push('publish')};
  vm.createContext(ctx);vm.runInContext(main.slice(main.indexOf('async function startDouyinBridge('),main.indexOf('function initializeQuoteBoard()')),ctx);
  await assert.rejects(ctx.startDouyinBridge('12345'),/LIVE_ACCOUNT_REQUIRED/);assert.deepEqual(calls,[]);
  ctx.startupAccountVerification=new Promise(r=>{resolve=r});
  const pending=ctx.startDouyinBridge('12345');await Promise.resolve();assert.deepEqual(calls,[]);
  rows.push({provider:'guazi',status:'authenticated'});resolve();await pending;
  assert.deepEqual(calls,['select:12345','connect:12345','publish']);
  calls.length=0;rows.length=0;ctx.startupAccountVerification=new Promise(r=>{resolve=r});
  const canceled=ctx.startDouyinBridge('54321');ctx.liveConnectIntent++;rows.push({status:'authenticated'});resolve();
  assert.equal((await canceled).state,'closed');assert.deepEqual(calls,[]);
  assert.match(main,/ipcMain\.handle\('live:connect', connectDouyinBridge\)/);
  assert.match(main,/ipcMain\.handle\('live:set-room', \(_event, room\) => setDouyinRoom\(room\)\)/);
});

test('缺少账号仅显示行内红字，不弹窗；点击和回车共用拦截，途中失效不继续连接',async()=>{
  const calls=[],alerts=[],button={},input={value:'12345',focus:()=>calls.push('focus')};
  const api={checkLiveAccounts:async()=>accountState.connectionAccess({accounts:[]}),setLiveRoom:async r=>{calls.push('connect:'+r);return {}}};
  const ctx={liveConnectAttempt:0,liveConnectOperation:null,liveConnectError:'',window:{desktop:api,LiveConnectWait:require('../app/live-connect-wait'),RightFeedback:{notice:async s=>alerts.push(s)}},connectDouyinBridgeButton:button,douyinRoomInput:input,
    setDouyinBridgeMessage:(m)=>{ctx.message=m},renderDouyinBridgeStatus:()=>calls.push('render')};
  vm.createContext(ctx);vm.runInContext(renderer.slice(renderer.indexOf('async function connectDouyinBridgeFromForm()'),renderer.indexOf('async function disconnectDouyinBridgeFromForm()')),ctx);
  await ctx.connectDouyinBridgeFromForm();assert.deepEqual(calls,[]);assert.match(ctx.message,/至少一个车300或瓜子账号/);assert.equal(button.disabled,false);assert.deepEqual(alerts,[]);
  input.value='';await ctx.connectDouyinBridgeFromForm();assert.deepEqual(alerts,[]);assert.match(ctx.message,/至少一个车300或瓜子账号/);
  api.checkLiveAccounts=async()=>({ok:true});input.value='12345';await ctx.connectDouyinBridgeFromForm();assert.deepEqual(calls,['connect:12345','render']);
  calls.length=0;api.setLiveRoom=async()=>{throw Error('LIVE_ACCOUNT_REQUIRED: 请先登录账号')};
  await ctx.connectDouyinBridgeFromForm();assert.equal(ctx.message,'请先登录账号');assert.deepEqual(calls,[]);assert.deepEqual(alerts,[]);
  api.checkLiveAccounts=async()=>{throw Error('fixture check failed')};await ctx.connectDouyinBridgeFromForm();assert.deepEqual(calls,[]);assert.equal(button.disabled,false);
  let resolve;api.checkLiveAccounts=()=>new Promise(r=>{resolve=r});
  const pending=ctx.connectDouyinBridgeFromForm();ctx.liveConnectAttempt++;resolve({ok:true});await pending;assert.deepEqual(calls,[]);
  assert.match(renderer,/ButtonLoading\.run\(connectDouyinBridgeButton,connectDouyinBridgeFromForm\)/);
});
