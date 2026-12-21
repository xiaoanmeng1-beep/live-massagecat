'use strict';
const {DMStore,QuoteDMNotifier,DEFAULT_MESSAGE}=require('./douyin-dm');
const {DMSenderBrowser}=require('./douyin-dm-browser');
const {runAdapter,adapterPath}=require('./douyin-dm-adapter');
const {DMSessionVault}=require('./douyin-dm-session');
const fs=require('node:fs');

function createDMFeature({ipc,store,directory,log,getWindow,crypto}){
  const browser=new DMSenderBrowser(directory),outbox=new DMStore(store.db),vault=new DMSessionVault(directory,crypto);
  let working=false,lastCode='';
  const settings=()=>({enabled:store.getSetting('douyin.dm.enabled',false)===true,
    message:store.getSetting('douyin.dm.message',DEFAULT_MESSAGE),
    senderUid:store.getSetting('douyin.dm.sender',null)?.uid||''});
  const snapshot=()=>({...settings(),sender:store.getSetting('douyin.dm.sender',null),working,lastCode,adapterReady:fs.existsSync(adapterPath()),recent:outbox.recent()});
  const changed=()=>{const w=getWindow();if(w&&!w.isDestroyed())w.webContents.send('douyin-dm:state',snapshot());};
  const notifier=new QuoteDMNotifier({store:outbox,settings,log,changed,send:async request=>{
    let session;try{session=await browser.readSession();}catch{session=vault.load();}
    if(!session)return {ok:false,attempted:false,code:'OPEN_LOGIN'};
    return runAdapter({action:'send',session,...request});
  }});
  ipc.handle('douyin-dm:state',snapshot);
  ipc.handle('douyin-dm:open',async()=>{try{await browser.open();return {ok:true};}catch(error){lastCode=error.message;changed();return {ok:false,code:lastCode};}});
  ipc.handle('douyin-dm:verify',async()=>{
    if(working)return {ok:false,code:'VERIFY_RUNNING'};working=true;changed();
    try{
      const session=await browser.readSession(),result=await runAdapter({action:'verify',session});
      lastCode=result.code;
      if(result.ok){
        vault.save(session);
        const old=settings().senderUid;
        if(old&&old!==result.senderUid)store.setSetting('douyin.dm.enabled',false);
        store.setSetting('douyin.dm.sender',{uid:result.senderUid,nickname:result.nickname,handle:result.handle});
      }
      return {ok:result.ok,code:result.code};
    }catch(error){lastCode=error.message==='OPEN_LOGIN'?'OPEN_LOGIN':'LOGIN_NOT_COMPLETE';return {ok:false,code:lastCode};}
    finally{working=false;changed();}
  });
  ipc.handle('douyin-dm:settings',(_event,value)=>{
    if(typeof value?.enabled!=='boolean'||typeof value?.message!=='string'||!value.message.trim()||[...value.message.trim()].length>500)return {ok:false,code:'INVALID_SETTINGS'};
    if(value.enabled&&(!settings().senderUid||!fs.existsSync(adapterPath())))return {ok:false,code:'SENDER_NOT_READY'};
    store.setSetting('douyin.dm.message',value.message.trim());store.setSetting('douyin.dm.enabled',value.enabled);changed();return {ok:true};
  });
  const guard=(method,event)=>{try{notifier[method](event);}catch{log('私信通知处理异常',{id:event?.id});}};
  return {admit:e=>guard('admit',e),priced:e=>guard('priced',e),quoteFailed:e=>guard('quoteFailed',e),identity:e=>guard('identity',e),close:()=>notifier.close()};
}
module.exports={createDMFeature};
