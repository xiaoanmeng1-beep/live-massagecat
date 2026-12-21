'use strict';
const {DoubaoAppService}=require('./doubao-app-service');
function registerDoubao({ipcMain,getWindow,directory,app,choosePath,log,latestCommentId=()=>0,createClient=options=>new DoubaoAppService(options)}) {
  let client,closing,quitReady=false,live;
  const owned=()=>client||(client=createClient({directory,choosePath,log}));
  // Pricing may finish minutes after receipt. A later switch-on is not
  // permission to backfill an old supplement or a failed model lookup.
  // Use the current question's ID, not the older card a follow-up amends.
  const beforeSwitch=(id,kind)=>{
    if(!Number.isSafeInteger(id)||id<=0||(live&&id>live.through))return;
    const code=live?'BEFORE_LIVE_ENABLED':'LIVE_CANCELLED';
    log?.('直播豆包请求',{id,kind,stage:'未发出',code});
    return {ok:false,code,attempted:false,questionSent:false};
  };
  const close=()=>closing||(closing=Promise.resolve().then(()=>client?.destroy()).catch(e=>console.warn('[doubao-close]',e.message)));
  // Existing quit tasks are synchronous. Hold only an owned Doubao cleanup,
  // without changing how the live/voice/account features shut down.
  app?.on('before-quit',event=>{
    if(quitReady||!client?.runtime?.managedPath)return;
    event.preventDefault();close().finally(()=>{quitReady=true;app.quit();});
  });
  for(const action of ['status','open','ask','close','choose','conversations','select','acknowledge','configure','create','knowledge','editKnowledge']) {
    ipcMain.handle('doubao:'+action,async(event,input)=>{
      const wc=getWindow()?.webContents;
      if(!wc||event.sender!==wc||event.senderFrame!==wc.mainFrame)throw Error('INVALID_SENDER');
      if(action==='ask'&&input?.liveReply===true){
        const skip=beforeSwitch(input.liveCommentId,input.purchase?'买价':input.discount?'车况':input.comparison?'对比':'咨询');
        if(skip)return skip;
      }
      return owned()[action](input);
    });
  }
  // Opt in through the existing "直播自动回复" switch. The renderer never
  // supplies a replacement model, price or quote job.
  ipcMain.handle('doubao:live',async(event,enabled)=>{
    const wc=getWindow()?.webContents;
    if(!wc||event.sender!==wc||event.senderFrame!==wc.mainFrame)throw Error('INVALID_SENDER');
    const wasEnabled=!!live;
    if(enabled!==true||!client?.connected)live=null;
    else if(live?.frame!==wc.mainFrame)live={frame:wc.mainFrame,through:latestCommentId()};
    if(wasEnabled!==!!live)log?.('直播豆包状态',{状态:live?'已开启':'未开启'});
    return !!live;
  });
  function recognizer(){
    const session=live;
    const enabled=()=>!!session&&session===live&&!closing&&client?.connected&&
      session.frame===getWindow()?.webContents?.mainFrame;
    if(!enabled())return null;
    return async(text,current,id)=>{
      if(!enabled())return {ok:false,code:'LIVE_CANCELLED'};
      const skip=beforeSwitch(id,'识别车型');
      if(skip)return skip;
      const result=await client.identifyModel(text,()=>enabled()&&current(),id);
      return session===live&&!closing?result:{ok:false,code:'LIVE_CANCELLED'};
    };
  }
  return {close,recognizer,resetLive:()=>{live=null}};
}
module.exports={registerDoubao};
