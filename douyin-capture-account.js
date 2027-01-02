'use strict';
// This is the read-only LIVE account, never the DM sender's vault/profile.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

const LIVE='https://live.douyin.com/';
const PROFILE='https://www.douyin.com/user/self';
const MINUTE=60000;
const isLogin=c=>c.name==='sessionid'||c.name==='sessionid_ss';
const allowed=/^(?:sessionid(?:_ss)?|ttwid|uid_tt(?:_ss)?|sid_tt|sid_guard|passport_auth_status(?:_ss)?|sid_ucp_v1|ssid_ucp_v1|odin_tt)$/;

// Only cookies scoped to the official LIVE origin in our own interactive
// session. Do not widen host-only cookies or import cookies from other sites.
function liveCookies(cookies,now=Date.now()){
  const picked=new Map();
  for(const c of Array.isArray(cookies)?cookies:[]){
    if(!c || !allowed.test(c.name) || typeof c.value!=='string' || !/^[\x21-\x3a\x3c-\x7e]{1,4096}$/.test(c.value))continue;
    if(!['.douyin.com','live.douyin.com','.live.douyin.com'].includes(c.domain)||c.path!=='/')continue;
    if(c.domain==='.douyin.com'&&c.hostOnly)continue;
    const exp=Number(c.expirationDate)||0;
    if(exp&&(!Number.isFinite(exp)||exp*1000<=now))continue;
    if(!picked.has(c.name))picked.set(c.name,{name:c.name,value:c.value,domain:c.domain,path:'/',
      secure:!!c.secure,httpOnly:!!c.httpOnly,hostOnly:!!c.hostOnly,
      ...(exp?{expirationDate:exp}:{}),...(c.sameSite?{sameSite:c.sameSite}:{})});
  }
  return [...picked.values()];
}
function header(cookies,now){
  const live=liveCookies(cookies,now);
  if(!live.some(isLogin))return '';
  const value=live.map(c=>c.name+'='+c.value).join('; ');
  return value.length<=16384?value:'';
}
function profile(value){
  const nickname=typeof value?.nickname==='string'?value.nickname.replace(/[\r\n\t]/g,' ').trim().slice(0,64):'';
  let avatar='';
  try{
    const u=new URL(value?.avatar);
    if(u.protocol==='https:'&&!u.username&&!u.password&&u.href.length<=2048&&
      /(^|\.)(douyinpic|byteimg|douyinstatic)\.com$/.test(u.hostname))avatar=u.href;
  }catch{}
  return {nickname,avatar};
}

class CaptureVault{
  constructor(directory,crypto){
    this.file=path.join(directory,'douyin-capture','session.bin');
    this.crypto=crypto;
  }
  read(){
    if(!fs.existsSync(this.file))return null;
    const data=fs.readFileSync(this.file);
    if(data.equals(Buffer.from('expired')))return {expired:true};
    if(!this.crypto.isEncryptionAvailable())throw Error('STORAGE_UNAVAILABLE');
    const saved=JSON.parse(this.crypto.decryptString(data));
    if(saved?.version!==1||!Array.isArray(saved.cookies))throw Error('UNREADABLE');
    return saved;
  }
  write(account){
    if(account&&!this.crypto.isEncryptionAvailable())throw Error('STORAGE_UNAVAILABLE');
    const data=account?this.crypto.encryptString(JSON.stringify({...account,version:1})):Buffer.from('expired');
    fs.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
    const tmp=this.file+'.'+randomUUID()+'.tmp';
    try{
      fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600});
      fs.renameSync(tmp,this.file);
    }finally{fs.rmSync(tmp,{force:true});}
  }
  forget(){fs.rmSync(this.file,{force:true});}
}

class CaptureAccount{
  #current=null;
  constructor({vault,portal,notify=()=>{},sync=()=>{},now=Date.now,clock=globalThis}){
    Object.assign(this,{vault,portal,notify,sync,now,clock});
    this.state='guest';this.note='';this.opening=false;this.disposed=false;
    this.revision=0;this.action=0;this.lastFailCheck=-Infinity;this.savingFailed=false;
    this.walls=0;this.retryReader=false;
  }
  snapshot(){
    return {state:this.state,opening:this.opening,revision:this.revision,
      ...profile(this.#current),note:this.note||(this.savingFailed?'登录仅本次有效，本机保存失败。':'')};
  }
  emit(){
    if(this.disposed)return;
    ++this.revision;this.notify(this.snapshot());
  }
  forReader(){return this.disposed||this.#current?.paused?'':header(this.#current?.cookies,this.now());}
  restore(){
    let saved;
    try{saved=this.vault.read();}
    catch{this.state='locked';this.note='本机登录状态暂时读不到。';this.emit();return;}
    if(!saved)return;
    if(saved.expired){this.state='expired';this.emit();return;}
    this.#current={...profile(saved),cookies:liveCookies(saved.cookies,this.now()),paused:saved.paused===true};
    if(!header(this.#current.cookies,this.now())){this.expire();return;}
    this.state=this.#current.paused?'expired':'checking';this.emit();
    return this.check();
  }
  schedule(wait){
    this.clock.clearTimeout(this.timer);
    if(!this.#current||this.disposed)return;
    // A local expiry can precede the next online check. Re-evaluate on resume too.
    const ends=this.#current.cookies.filter(isLogin).map(c=>c.expirationDate?c.expirationDate*1000:Infinity);
    const ttl=Math.max(...ends)-this.now();
    this.timer=this.clock.setTimeout(()=>this.check(),Math.max(0,Math.min(wait,ttl)));
    this.timer.unref?.();
  }
  expire(){
    // Only local expiry of the actual account session is destructive. A
    // temporarily anonymous profile on the site must not erase a QR login.
    this.clock.clearTimeout(this.timer);
    this.#current=null;this.state='expired';this.note='';this.savingFailed=false;
    this.retryReader=false;this.walls=0;
    try{this.vault.write(null);}catch{
      try{this.vault.forget();}catch{this.note='旧登录记录清理失败，请退出后重新登录。';}
    }
    this.sync();this.emit();
  }
  pause(){
    const first=!this.#current.paused;
    this.#current.paused=true;this.retryReader=false;
    this.state='expired';this.note='';
    if(first){
      // Keep the encrypted record for independent re-verification only.
      // It cannot be used by the collector while paused, even on relaunch.
      try{this.vault.write(this.#current);}catch{this.note='请重新登录采集账号。';}
      this.sync();
    }
    this.schedule((first?2:15)*MINUTE);this.emit();
  }
  use(result,interactive){
    const cookies=liveCookies(result.cookies,this.now());
    if(!header(cookies,this.now()))return false;
    const details=profile(result);
    const previous=interactive?null:this.#current;
    const rotated=previous&&cookies.filter(isLogin).some(c=>
      !previous.cookies.some(old=>old.name===c.name&&old.value===c.value));
    this.#current={nickname:details.nickname||previous?.nickname||'',
      avatar:details.avatar||previous?.avatar||'',cookies};
    this.state='signed-in';this.note='';this.savingFailed=false;this.walls=0;
    if(interactive)this.lastFailCheck=-Infinity;
    try{this.vault.write(this.#current);}
    catch{
      this.savingFailed=true;
      // Never restore the previous person after an explicit account change.
      if(interactive)try{this.vault.forget();}catch{this.note='旧登录记录清理失败，重开前请先退出。';}
    }
    // Routine verification must not interrupt a healthy comment stream.
    if(interactive||this.retryReader||previous?.paused||rotated){
      this.retryReader=false;this.sync();
    }
    this.schedule(15*MINUTE);this.emit();return true;
  }
  async check(){
    if(this.disposed||!this.#current)return;
    if(!header(this.#current.cookies,this.now())){this.expire();return;}
    if(this.opening||this.verifying)return;
    const token=++this.action;
    this.verifying=true;
    let result;
    try{result=await this.portal.run({cookies:this.#current.cookies,visible:false});}
    catch{result=null;}
    if(this.disposed||token!==this.action)return;
    this.verifying=false;
    if(!this.#current)return;
    if(result?.state==='verified'&&this.use(result,false))return;
    if(!header(this.#current.cookies,this.now())){this.expire();return;}
    // A single anonymous shell (even with a login QR) is inconclusive.
    // Two independent loads, or a login wall plus removal by the site,
    // temporarily suspend the reader without losing the local login.
    this.walls=result?.state==='login-wall'?this.walls+1:0;
    if(this.walls>=2||result?.state==='revoked'||this.#current.paused){this.pause();return;}
    // A disconnected network, challenge, slow page, or an offline streamer
    // is not proof that a saved login expired. Keep the saved session.
    this.state='unknown';this.note='暂未确认登录状态，稍后自动重试。';
    this.schedule(this.walls?30000:2*MINUTE);this.emit();
  }
  checkAfterFailure(){
    if(this.disposed||!this.#current||this.#current.paused)return;
    this.retryReader=true;
    const remaining=this.lastFailCheck+2*MINUTE-this.now();
    if(remaining>0){
      if(!this.verifying&&!this.opening)this.schedule(remaining);
      return;
    }
    this.lastFailCheck=this.now();
    void this.check();
  }
  login(){
    if(this.disposed)return this.snapshot();
    if(this.opening){this.portal.focus();return this.snapshot();}
    const token=++this.action;
    this.verifying=false;
    this.portal.cancel();
    this.opening=true;this.note='';this.emit();
    const finish=result=>{
      if(token!==this.action||this.disposed)return;
      this.opening=false;
      if(result?.state==='verified'&&this.use(result,true))return;
      if(result?.state!=='cancelled')this.note='登录未完成，请重新打开抖音登录页。';
      if(this.#current)this.schedule(500);
      this.emit();
    };
    try{this.portal.run({visible:true}).then(finish,()=>finish(null));}catch{finish(null);}
    return this.snapshot();
  }
  logout(){
    this.cancel();this.#current=null;this.retryReader=false;this.savingFailed=false;
    this.walls=0;this.lastFailCheck=-Infinity;
    this.note='';this.state='guest';
    try{this.vault.forget();}catch{this.state='locked';this.note='本机记录清理失败，请重试退出。';}
    this.sync();this.emit();return this.snapshot();
  }
  cancel(){
    ++this.action;this.opening=false;this.verifying=false;
    this.clock.clearTimeout(this.timer);this.portal.cancel();
  }
  close(){this.disposed=true;this.cancel();this.#current=null;}
}

function registerCaptureAccount({electron,directory,getWindow,sync,onState}){
  const {ipcMain,safeStorage,powerMonitor}=electron;
  const {CapturePortal}=require('./douyin-capture-window');
  let lastState='';
  const account=new CaptureAccount({vault:new CaptureVault(directory,safeStorage),
    portal:new CapturePortal(electron,getWindow),sync,
    notify:state=>{
      // The runtime log gets status changes only, never the account profile.
      if(lastState!==state.state){
        lastState=state.state;onState?.(state.state);
      }
      const win=getWindow();
      if(win&&!win.isDestroyed())win.webContents.send('capture:account',state);
    }});
  for(const [name,act] of [['status','snapshot'],['login','login'],['logout','logout']]){
    ipcMain.handle('capture:'+name,event=>{
      const contents=getWindow()?.webContents;
      if(!contents||event.sender!==contents||event.senderFrame!==contents.mainFrame)throw Error('只允许主窗口管理采集账号');
      return account[act]();
    });
  }
  powerMonitor?.on('resume',()=>void account.check());
  return account;
}
module.exports={CaptureAccount,CaptureVault,registerCaptureAccount,liveCookies,header,isLogin,profile,LIVE,PROFILE};
