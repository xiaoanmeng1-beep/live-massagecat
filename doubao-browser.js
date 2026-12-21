'use strict';
const {performance} = require('node:perf_hooks');
const page = require('./doubao-page');
const ORIGIN='https://www.doubao.com', HOME=ORIGIN+'/chat/';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

class DoubaoBrowser {
  constructor({BrowserWindow,session,show=false}={}) {
    this.BrowserWindow=BrowserWindow;this.session=session;this.visible=show;
    this.window=null;this.busy=false;this.closed=false;
  }
  async open() {
    if(this.closed) throw Error('BRIDGE_CLOSED');
    if(!this.window || this.window.isDestroyed()) {
      const ses=this.session.fromPartition('persist:2cat-doubao');
      ses.setPermissionRequestHandler((_wc,_permission,cb)=>cb(false));
      this.window=new this.BrowserWindow({width:1100,height:800,show:this.visible,
        title:'2CatPrice · 豆包独立连接',
        webPreferences:{session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});
      this.window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      this.window.webContents.on('will-navigate',(event,url)=>{if(!url.startsWith(ORIGIN+'/'))event.preventDefault();});
      this.window.webContents.on('will-redirect',(event,url)=>{if(!url.startsWith(ORIGIN+'/'))event.preventDefault();});
      await this.window.loadURL(HOME);
    }
    return this.waitReady(30000);
  }
  async execute(fn,arg) {
    const wc=this.window?.webContents;
    if(!wc||wc.isDestroyed())throw Error('WINDOW_CLOSED');
    if(!wc.getURL().startsWith(ORIGIN+'/'))throw Error('UNEXPECTED_PAGE');
    return wc.executeJavaScript(page.script(fn,arg),true);
  }
  async status() {
    if(!this.window || this.window.isDestroyed())return {open:false,busy:this.busy};
    const state=await this.execute(page.inspectPage);
    return {open:true,busy:this.busy,...state};
  }
  async waitReady(timeoutMs) {
    const started=performance.now();
    let readySince=0;
    while(performance.now()-started<timeoutMs) {
      const state=await this.execute(page.inspectPage);
      if(state.challenge)throw Error('HUMAN_VERIFICATION_REQUIRED');
      if(state.downloadPopup){await this.execute(page.dismissDownload);continue;}
      if(state.dialogText && /登录|验证码/.test(state.dialogText))throw Error('LOGIN_REQUIRED');
      // The editor appears before React has hydrated the mode/send controls.
      if(state.editor&&state.mode){
        if(!readySince)readySince=performance.now();
        if(performance.now()-readySince>=300)return state;
      }else readySince=0;
      await delay(150);
    }
    throw Error('PAGE_READY_TIMEOUT');
  }
  show() {this.visible=true;if(this.window&&!this.window.isDestroyed())this.window.show();}
  async ask({prompt,timeoutMs=45000}={}) {
    if(typeof prompt!=='string'||!prompt.trim()||prompt.length>16000)return {ok:false,code:'INVALID_PROMPT',attempted:false};
    if(!Number.isFinite(timeoutMs)||timeoutMs<1000||timeoutMs>180000)return {ok:false,code:'INVALID_TIMEOUT',attempted:false};
    if(this.busy)return {ok:false,code:'BUSY',attempted:false};
    this.busy=true;const started=performance.now();let submitted=false;
    try {
      let state=await this.open();
      const readyMs=Math.round(performance.now()-started);
      if(state.receivedCount||state.input||!/^https:\/\/www\.doubao\.com\/chat\/?$/.test(state.url)) {
        if(!await this.execute(page.newConversation))throw Error('NEW_CONVERSATION_CONTROL_MISSING');
        const resetStarted=performance.now();
        do {await delay(100);state=await this.execute(page.inspectPage);}
        while((state.receivedCount||state.input||!/^https:\/\/www\.doubao\.com\/chat\/?$/.test(state.url)) && performance.now()-resetStarted<10000);
        if(state.receivedCount||state.input||!/^https:\/\/www\.doubao\.com\/chat\/?$/.test(state.url))throw Error('NEW_CONVERSATION_TIMEOUT');
        state=await this.waitReady(10000);
      }
      if(state.mode!=='快速')throw Error('QUICK_MODE_REQUIRED');
      if(!await this.execute(page.focusEditor)){
        state=await this.waitReady(10000);
        if(!await this.execute(page.focusEditor))throw Error('EDITOR_MISSING');
      }
      await this.window.webContents.insertText(prompt);
      const inputStarted=performance.now();
      do {state=await this.execute(page.inspectPage);if(state.input===prompt&&state.canSend)break;await delay(50);}
      while(performance.now()-inputStarted<5000);
      if(state.input!==prompt)throw Error('INPUT_MISMATCH');
      if(!state.canSend)throw Error('SEND_CONTROL_NOT_READY');
      const prepareMs=Math.round(performance.now()-started);
      submitted=true;
      const result=await this.execute(page.sendAndObserve,{prompt,timeoutMs});
      if(!result.ok && /LOGIN|VERIFICATION/.test(result.code))this.show();
      return {...result,source:'doubao-web-independent',mode:'快速',guest:state.loginButton,
        timings:{readyMs,prepareMs,submitToFirstTextMs:result.firstTextMs??null,
          submitToCompleteMs:result.ok?result.elapsedMs:null,observationMs:result.elapsedMs??null,totalMs:Math.round(performance.now()-started)}};
    } catch(error) {
      const code=String(error.message||error).slice(0,300);
      if(/LOGIN|VERIFICATION/.test(code))this.show();
      return {ok:false,code,attempted:submitted,timings:{totalMs:Math.round(performance.now()-started)}};
    } finally {this.busy=false;}
  }
  close() {this.closed=true;if(this.window&&!this.window.isDestroyed())this.window.destroy();this.window=null;}
}
module.exports={DoubaoBrowser};
