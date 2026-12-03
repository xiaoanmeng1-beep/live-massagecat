'use strict';
const {randomUUID}=require('node:crypto');

// App confirmations stay in the private right-hand panel. Native file pickers
// remain file pickers; never turn an unanswered confirmation into approval.
function createRightDialog({ipcMain,nativeDialog,getWindow}){
  const pending=new Map();
  ipcMain.on('right-dialog:reply',(event,{id,response}={})=>{
    const item=pending.get(id);
    if(!item||event.sender!==item.window.webContents||event.sender!==getWindow()?.webContents
      ||event.senderFrame!==event.sender.mainFrame||!Number.isInteger(response)||response<0||response>=item.buttons.length)return;
    item.finish(response);
  });
  function showMessageBox(window,options={}){
    const buttons=options.buttons?.length?options.buttons:['确定'];
    const cancelId=Number.isInteger(options.cancelId)&&options.cancelId>=0&&options.cancelId<buttons.length?options.cancelId:0;
    if(!window||window!==getWindow()||window.isDestroyed()||window.webContents.isDestroyed())return Promise.resolve({response:cancelId});
    return new Promise(resolve=>{
      const id=randomUUID(),wc=window.webContents;
      const cancel=()=>finish(cancelId),navigate=(_e,_url,inPlace,main)=>{if(main&&!inPlace)cancel();};
      function finish(response){
        if(!pending.delete(id))return;
        window.removeListener('closed',cancel);wc.removeListener('destroyed',cancel);wc.removeListener('render-process-gone',cancel);wc.removeListener('did-start-navigation',navigate);
        resolve({response});
      }
      pending.set(id,{window,buttons,finish});
      window.once('closed',cancel);wc.once('destroyed',cancel);wc.once('render-process-gone',cancel);wc.on('did-start-navigation',navigate);
      try{wc.send('right-dialog:show',{id,options:{title:options.title||'操作确认',message:options.message||'',detail:options.detail||'',
        buttons:buttons.map(String),cancelId,defaultId:options.defaultId??cancelId,type:options.type||'question'}});}catch{cancel();}
    });
  }
  return {showMessageBox,showOpenDialog:(...args)=>nativeDialog.showOpenDialog(...args),showSaveDialog:(...args)=>nativeDialog.showSaveDialog(...args)};
}
module.exports={createRightDialog};
