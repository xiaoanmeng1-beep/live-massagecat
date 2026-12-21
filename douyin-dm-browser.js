'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {findChrome}=require('./bridge-browser.cjs');

async function json(url){const r=await fetch(url,{signal:AbortSignal.timeout(3000)});if(!r.ok)throw Error('BROWSER_NOT_READY');return r.json();}
async function connect(url){
  const ws=new WebSocket(url);let seq=0;const pending=new Map();
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.close();reject(Error('BROWSER_TIMEOUT'));},8000);ws.onopen=()=>{clearTimeout(timer);resolve();};ws.onerror=()=>{clearTimeout(timer);reject(Error('BROWSER_NOT_READY'));};});
  ws.onmessage=e=>{let m;try{m=JSON.parse(e.data);}catch{return;}const p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error('BROWSER_READ_FAILED')):p.resolve(m.result);}};
  ws.onclose=()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('BROWSER_CLOSED'));}pending.clear();};
  return {call:(method,params={})=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('BROWSER_TIMEOUT'));},10000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));}),close:()=>ws.close()};
}
class DMSenderBrowser {
  constructor(directory){this.profile=path.join(directory,'douyin-dm','browser-profile');this.child=null;this.opening=null;}
  async endpoint(){
    const [port,browserPath]=fs.readFileSync(path.join(this.profile,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/);
    if(!/^\d{1,5}$/.test(port)||!browserPath?.startsWith('/devtools/browser/'))throw Error('OPEN_LOGIN');
    const base='http://127.0.0.1:'+port,version=await json(base+'/json/version');
    if(new URL(version.webSocketDebuggerUrl).pathname!==browserPath)throw Error('BROWSER_OWNER_MISMATCH');
    return base;
  }
  async open(){
    if(this.opening)return this.opening;
    this.opening=this.openOnce().finally(()=>{this.opening=null;});return this.opening;
  }
  async openOnce(){
    try{const base=await this.endpoint();const tabs=await json(base+'/json/list');const page=tabs.find(t=>t.type==='page'&&t.url?.startsWith('https://www.douyin.com/'));
      if(page){const c=await connect(page.webSocketDebuggerUrl);try{await c.call('Page.bringToFront');}finally{c.close();}return;}}
    catch{}
    const executable=findChrome();if(!executable)throw Error('CHROME_MISSING');
    fs.mkdirSync(this.profile,{recursive:true,mode:0o700});
    this.child=spawn(executable,['--remote-debugging-port=0','--user-data-dir='+this.profile,'--no-first-run','--no-default-browser-check','--lang=zh-CN','https://www.douyin.com/jingxuan'],{stdio:'ignore'});
    this.child.unref();
    let launchError;this.child.once('error',()=>{launchError=true;});
    for(let i=0;i<40;i++){if(launchError)throw Error('BROWSER_LAUNCH_FAILED');await new Promise(r=>setTimeout(r,250));try{await this.endpoint();return;}catch{}}
    throw Error('BROWSER_NOT_READY');
  }
  async readSession(){
    let base;try{base=await this.endpoint();}catch{throw Error('OPEN_LOGIN');}
    const tabs=await json(base+'/json/list');const tab=tabs.find(t=>t.type==='page'&&t.url?.startsWith('https://www.douyin.com/'));
    if(!tab)throw Error('OPEN_LOGIN');const c=await connect(tab.webSocketDebuggerUrl);
    try{
      const r=await c.call('Runtime.evaluate',{returnByValue:true,awaitPromise:true,expression:`(async()=>{
        if(location.origin!=='https://www.douyin.com')return null;
        const webProtect=localStorage.getItem('security-sdk/s_sdk_sign_data_key/web_protect'),keys=localStorage.getItem('security-sdk/s_sdk_crypt_sdk');
        if(!webProtect||!keys)return null;
        const w=JSON.parse(JSON.parse(webProtect).data),k=JSON.parse(JSON.parse(keys).data);
        if(!w.ticket||!w.ts_sign||!k.ec_privateKey||(w.private_key&&w.private_key!==k.ec_privateKey))return null;
        const ua=navigator.userAgentData,extra=ua?await ua.getHighEntropyValues(['fullVersionList','platformVersion']):{};
        return {webProtect,keys,profile:{ua:navigator.userAgent,platform:navigator.platform,os:ua?.platform||'',language:navigator.language,cores:navigator.hardwareConcurrency,memory:navigator.deviceMemory||8,width:screen.width,height:screen.height,innerWidth,innerHeight,outerWidth,outerHeight,availWidth:screen.availWidth,availHeight:screen.availHeight,brands:ua?.brands||[],...extra}};
      })()`});
      const value=r.result?.value;if(!value||r.exceptionDetails)throw Error('LOGIN_NOT_COMPLETE');
      const response=await c.call('Network.getCookies',{urls:['https://www.douyin.com/','https://creator.douyin.com/','https://imapi.douyin.com/']});
      const cookies=new Map();for(const cookie of response.cookies)if(!cookies.has(cookie.name))cookies.set(cookie.name,cookie.value);
      if(!cookies.get('sessionid')&&!cookies.get('sessionid_ss'))throw Error('LOGIN_NOT_COMPLETE');
      return {...value,cookies:[...cookies].map(([k,v])=>k+'='+v).join('; ')};
    }finally{c.close();}
  }
}
module.exports={DMSenderBrowser};
