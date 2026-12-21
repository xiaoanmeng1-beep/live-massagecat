'use strict';
const path=require('node:path');
const fs=require('node:fs');
const readline=require('node:readline');

function start() {
  const {app,BrowserWindow,session}=require('electron');
  const profileArg=process.argv.find(x=>x.startsWith('--doubao-profile='));
  if(!profileArg)throw Error('DOUBAO_PROFILE_REQUIRED');
  const profile=path.resolve(profileArg.slice('--doubao-profile='.length));
  fs.mkdirSync(profile,{recursive:true,mode:0o700});
  app.setPath('userData',profile);app.setPath('sessionData',profile);app.setName('2CatPrice Doubao Bridge');
  const send=msg=>process.stdout.write(JSON.stringify(msg)+'\n');
  if(!app.requestSingleInstanceLock()){
    send({event:'fatal',message:'DOUBAO_PROFILE_IN_USE'});app.exit(1);return;
  }
  let bridge;
  app.on('window-all-closed',()=>{});
  app.on('before-quit',()=>bridge?.close());
  app.whenReady().then(()=>{
    const {DoubaoBrowser}=require('./doubao-browser');
    bridge=new DoubaoBrowser({BrowserWindow,session,show:process.argv.includes('--show')});
    const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
    input.on('line',async line=>{
      let req;
      try {
        if(Buffer.byteLength(line)>128*1024)throw Error('REQUEST_TOO_LARGE');
        req=JSON.parse(line);
        if(!req||typeof req.id!=='number')throw Error('INVALID_REQUEST');
        let result;
        switch(req.action){
          case 'status':result=await bridge.status();break;
          case 'open':bridge.show();result=await bridge.open();break;
          case 'ask':result=await bridge.ask(req.input);break;
          case 'close':bridge.close();send({id:req.id,result:{closed:true}});app.quit();return;
          default:throw Error('UNKNOWN_ACTION');
        }
        send({id:req.id,result});
      }catch(error){send({id:req?.id??null,error:{code:'BRIDGE_ERROR',message:String(error.message||error).slice(0,500)}});}
    });
    input.on('close',()=>app.quit());
    send({event:'ready',pid:process.pid,dependency:'electron-only',codexRequired:false});
  }).catch(error=>{send({event:'fatal',message:error.message});app.exit(1);});
}
module.exports={start};
if(require.main===module)start();
