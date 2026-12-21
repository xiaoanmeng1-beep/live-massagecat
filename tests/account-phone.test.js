'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {DataStore}=require('../data-store'),identity=require('../app/account-identity');
const {ensurePhoneColumn,saveVerifiedPhone}=require('../account-phone-store');
const {GuaziAccounts,registerGuaziLoginIpc}=require('../guazi-electron');
const {EventEmitter}=require('node:events');
test('手机号原样显示，旧星号不补猜；两个账号分别保留身份',()=>{
  assert.equal(identity.normalizePhone('+86 188-0000-0001'),'18800000001');
  for(const s of ['188****0001','123456','188000000011','x18800000001',{},null])assert.equal(identity.normalizePhone(s),'');
  assert.equal(identity.title({label:'账号 1',phone:'18800000001',phoneMask:'188****0001'}),'账号 1 · 18800000001');
  assert.equal(identity.title({label:'账号 2',phoneMask:'188****0002'}),'账号 2 · 188****0002');
});
test('车300旧库迁移只加手机号列，确认登录后保存，保留脱敏兼容字段',()=>{
  const store=new DataStore(':memory:'),db=store.db;
  try{
    db.exec("CREATE TABLE service_accounts(id TEXT PRIMARY KEY,phone_mask TEXT NOT NULL DEFAULT '')");
    db.prepare('INSERT INTO service_accounts VALUES (?,?)').run('one','188****0001');
    db.prepare('INSERT INTO service_accounts VALUES (?,?)').run('two','188****0002');
    ensurePhoneColumn(db);ensurePhoneColumn(db);
    assert.equal(db.prepare('SELECT phone FROM service_accounts WHERE id=?').get('one').phone,'');
    const a={id:'one'};assert.equal(saveVerifiedPhone(db,a,'18800000001'),true);
    assert.equal(a.phone,'18800000001');assert.equal(a.phoneMask,'188****0001');
    assert.equal(saveVerifiedPhone(db,a,'188****0002'),false);
    assert.equal(db.prepare('SELECT phone FROM service_accounts WHERE id=?').get('one').phone,'18800000001');
    assert.equal(db.prepare('SELECT phone FROM service_accounts WHERE id=?').get('two').phone,'');
  }finally{db.close()}
});
test('瓜子手机号只在新登录通过后保存；失败和其他账号不冒用；重建管理器仍保留号码',async()=>{
  const store=new DataStore(':memory:'),m=new GuaziAccounts({store,session:{fromPartition:()=>({cookies:{flushStore:async()=>{}}})}});
  try{
    const id=m.add(),other=m.add();m.loginAccountId=id;m.noteSubmittedPhone('18800000001');
    assert.equal(m.get(id).phone,'');
    m.raw=async()=>({ok:false,code:'401'});await m.refresh(id,false,m.pendingLoginPhone.phone);
    assert.equal(m.get(id).phone,'');
    m.raw=async()=>({ok:true,data:{authenticated:true}});await m.refresh(id,false,m.pendingLoginPhone.phone);
    assert.equal(m.get(id).phone,'18800000001');assert.equal(m.get(other).phone,'');
    assert.equal(new GuaziAccounts({store}).snapshot().find(a=>a.id===id).phone,'18800000001');
    assert.equal(m.pendingLoginPhone,null);
  }finally{m.close();store.db.close()}
});
test('手机号IPC只接收正在登录的官方面板主框架，不接收其他窗口或子框架',()=>{
  const listeners=new Map(),main={},frame={},remote={mainFrame:frame},phones=[];
  const manager={loginPanel:{webContents:remote},noteSubmittedPhone:p=>phones.push(p)};
  registerGuaziLoginIpc({on:(k,f)=>listeners.set(k,f),handle:(k,f)=>listeners.set(k,f)},()=>({webContents:main}),manager);
  const submit=listeners.get('guazi-login:phone-submitted');
  submit({sender:main,senderFrame:frame},'18800000001');submit({sender:remote,senderFrame:{}},'18800000001');assert.equal(phones.length,0);
  submit({sender:remote,senderFrame:frame},'18800000001');assert.deepEqual(phones,['18800000001']);
});
test('瓜子完整链路：提交号码后会话更新并确认登录，才把号码落到对应账号',async()=>{
  const store=new DataStore(':memory:'),jars=new Map();
  class Window extends EventEmitter{
    constructor(){super();this.webContents=new EventEmitter();this.webContents.setWindowOpenHandler=()=>{}}
    loadURL(){return Promise.resolve()}isDestroyed(){return false}destroy(){this.emit('closed')}
  }
  const session={fromPartition:partition=>{
    if(!jars.has(partition)){const cookies=new EventEmitter();cookies.flushStore=async()=>{};
      jars.set(partition,{cookies,webRequest:{onBeforeRequest(){}},setProxy:async()=>{},closeAllConnections:async()=>{},clearCache:async()=>{}})}
    return jars.get(partition);
  }};
  const m=new GuaziAccounts({store,session,BrowserWindow:Window});
  try{
    const first=m.add(),second=m.add();await m.window(m.get(first));await m.window(m.get(second));
    m.loginAccountId=first;m.noteSubmittedPhone('18800000001');m.raw=async()=>({ok:true,data:{authenticated:true}});
    session.fromPartition(m.partition(m.get(second))).cookies.emit('changed',{}, {name:'CHDSSO',domain:'.guazi.com',value:'fixture'},'explicit',false);
    session.fromPartition(m.partition(m.get(first))).cookies.emit('changed',{}, {name:'CHDSSO',domain:'.guazi.com',value:'fixture'},'explicit',false);
    await new Promise(resolve=>setTimeout(resolve,900));
    assert.equal(m.get(first).phone,'18800000001');assert.equal(m.get(second).phone,'');
  }finally{m.close();store.db.close()}
});
test('瓜子表单仅在用户提交时传手机号，不读取验证码、不自动提交',()=>{
  const events={},sent=[],phone={value:'18800000001'};
  const document={head:{append(){}},documentElement:{},createElement:()=>({}),
    querySelector:s=>s.includes('input[name="username"]')?phone:null,querySelectorAll:()=>[],addEventListener:(name,fn)=>events[name]=fn};
  const window={addEventListener:(name,fn)=>{if(name==='DOMContentLoaded')fn()}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../guazi-auth-preload.js'),'utf8'),{
    window,document,location:{hostname:'www.guazi.com',pathname:'/gujia/'},require:()=>({ipcRenderer:{send:(...args)=>sent.push(args)}}),
    MutationObserver:class{observe(){}disconnect(){}},setTimeout,getComputedStyle:()=>({})
  });
  const phones=()=>sent.filter(x=>x[0]==='guazi-login:phone-submitted');assert.equal(phones().length,0);
  events.click({target:{closest:()=>null}});assert.equal(phones().length,0);
  events.click({target:{closest:selector=>selector.endsWith('.form-btn')?{}:null}});
  assert.deepEqual(phones(),[['guazi-login:phone-submitted','18800000001']]);
  phone.value='123456';events.submit({target:{closest:()=>({})}});assert.equal(phones().at(-1)[1],'');
});
