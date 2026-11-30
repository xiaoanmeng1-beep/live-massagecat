'use strict';
// Real Electron windows + three inert local child processes. No production DB,
// network, browser profile, microphone, live room or running application used.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn,spawnSync}=require('node:child_process'),assert=require('node:assert/strict');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
if(!process.versions.electron){
 (async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'board-exit-'));const result=path.join(tmp,'pids.json');
  const alive=pid=>{try{process.kill(pid,0);return true}catch(e){if(e.code==='ESRCH')return false;throw e}};
  try{
   fs.writeFileSync(path.join(tmp,'dummy.cjs'),"process.stdout.write('ready\\n');setInterval(()=>{},60000);");
   const run=spawnSync(require('electron'),[__filename,tmp],{stdio:'inherit',timeout:25000,killSignal:'SIGKILL'});
   if(run.error)throw run.error;assert.equal(run.status,0);const pids=JSON.parse(fs.readFileSync(result));
   assert.equal(pids.length,3);
   for(let i=0;i<40&&pids.some(alive);i++)await sleep(100);
   assert(!pids.some(alive),'left owned processes: '+pids.filter(alive));assert(fs.existsSync(path.join(tmp,'retired')));
   console.log('PASS: board closed with hidden vetoing window; Electron exited; all three owned fixture subprocesses exited.');
  }finally{
   // Only clean our own fixture PIDs on failure.
   if(fs.existsSync(result))for(const pid of JSON.parse(fs.readFileSync(result)))if(alive(pid))try{process.kill(pid,'SIGKILL')}catch{}
   fs.rmSync(tmp,{recursive:true,force:true});
  }
 })().catch(e=>{console.error(e);process.exitCode=1});
}else{
 const {app,BrowserWindow}=require('electron'),{windowQuitPolicy}=require('../windows-quit'),
  {Lane}=require('../resident-voice'),{DouyinBridgeProcess,DouyinBridgeSession}=require('../douyin-bridge-process'),{CaptureBrowserOwner}=require('../bridge-browser.cjs');
 const tmp=process.argv.at(-1),dummy=path.join(tmp,'dummy.cjs'),pids=[];
 app.setPath('userData',tmp);app.setPath('sessionData',tmp);app.commandLine.appendSwitch('disable-background-networking');
 const spawnDummy=()=>spawn(process.execPath,[dummy],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
 class Bridge extends DouyinBridgeProcess{get scriptPath(){return dummy}}
 app.whenReady().then(async()=>{
  const main=new BrowserWindow({show:false}),hidden=new BrowserWindow({show:false});
  await Promise.all([main,hidden].map(w=>w.loadURL('data:text/html,test')));
  await hidden.webContents.executeJavaScript('window.onbeforeunload=()=>false;undefined');
  const bridge=new Bridge({dataDirectory:tmp}),session=new DouyinBridgeSession(bridge,{close(){},snapshot(){return {}}});
  const lane=new Lane({engine:tmp,python:()=>process.execPath},()=>{},spawnDummy);
  bridge.privateBrowser=new CaptureBrowserOwner(tmp,spawnDummy);
  const policy=windowQuitPolicy({app,platform:'win32',windows:()=>BrowserWindow.getAllWindows(),tasks:[
   ['tts',()=>lane.close()],['capture',()=>session.disconnect()],['private',()=>bridge.closeOwnedBrowser()]],onError:(_k,e)=>{throw e}});
  policy.bindMain(main);hidden.once('closed',()=>fs.writeFileSync(path.join(tmp,'retired'),'yes'));
  bridge.start('12345');lane.start();bridge.privateBrowser.open('12345',assert.fail);
  const children=[bridge.child,lane.child,bridge.privateBrowser.child];pids.push(...children.map(c=>c.pid));
  fs.writeFileSync(path.join(tmp,'pids.json'),JSON.stringify(pids));
  await Promise.all(children.map(c=>new Promise((res,rej)=>{c.stdout.once('data',res);c.once('error',rej)})));
  main.close();
 }).catch(e=>{console.error(e);app.exit(1)});
}
