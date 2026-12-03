'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),fs=require('node:fs'),path=require('node:path');
const {createRightDialog}=require('../right-dialog');
function fixture(){
  const ipcMain=new EventEmitter(),window=new EventEmitter(),sent=[],native=[];
  window.isDestroyed=()=>false;window.webContents=new EventEmitter();window.webContents.mainFrame={};window.webContents.isDestroyed=()=>false;
  window.webContents.send=(channel,data)=>sent.push({channel,data});
  const dialog=createRightDialog({ipcMain,getWindow:()=>window,nativeDialog:{showMessageBox:()=>assert.fail('native message box'),
    showOpenDialog:(...args)=>native.push(['open',...args]),showSaveDialog:(...args)=>native.push(['save',...args])}});
  const reply=response=>ipcMain.emit('right-dialog:reply',{sender:window.webContents,senderFrame:window.webContents.mainFrame},{id:sent.at(-1).data.id,response});
  return {ipcMain,window,dialog,sent,native,reply};
}
test('主进程确认走右栏IPC，保留按钮及默认取消，不调用系统提示框',async()=>{
  const f=fixture(),options={title:'删除账号',message:'确认？',detail:'仅删除本地账号',buttons:['取消','删除'],cancelId:0,defaultId:0};
  const result=f.dialog.showMessageBox(f.window,options);assert.equal(f.sent[0].channel,'right-dialog:show');
  assert.deepEqual(f.sent[0].data.options.buttons,options.buttons);assert.equal(f.sent[0].data.options.detail,options.detail);
  f.reply(1);assert.deepEqual(await result,{response:1});assert.equal(f.window.listenerCount('closed'),0);
  f.dialog.showOpenDialog(f.window,{title:'选文件'});f.dialog.showSaveDialog(f.window,{title:'保存文件'});assert.deepEqual(f.native.map(x=>x[0]),['open','save']);
});
test('非主窗口、子框架、过期ID、越界选择均不确认操作',async()=>{
  const f=fixture();let done=false;const p=f.dialog.showMessageBox(f.window,{buttons:['取消','确定']}).then(r=>{done=true;return r});
  const id=f.sent[0].data.id,event={sender:f.window.webContents,senderFrame:f.window.webContents.mainFrame};
  for(const [e,payload] of [[{...event,sender:{}},{id,response:1}],[{...event,senderFrame:{}},{id,response:1}],[event,{id:'stale',response:1}],[event,{id,response:99}]])f.ipcMain.emit('right-dialog:reply',e,payload);
  await Promise.resolve();assert.equal(done,false);f.reply(0);assert.deepEqual(await p,{response:0});
});
test('关闭、刷新、崩溃都按取消处理，绝不默认为同意',async()=>{
  for(const kind of ['closed','destroyed','render-process-gone','did-start-navigation']){
    const f=fixture(),p=f.dialog.showMessageBox(f.window,{buttons:['取消','清空'],cancelId:0});
    if(kind==='closed')f.window.emit(kind);else f.window.webContents.emit(kind,{},'file:///reload',false,true);
    assert.deepEqual(await p,{response:0});assert.equal(f.window.webContents.listenerCount('did-start-navigation'),0);
  }
});
test('应用常规提示无原生 alert/confirm 和全窗口模态更新；所有主进程确认使用右栏适配器',()=>{
  const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
  for(const file of ['app/renderer.js','app/voice-view.js','app/windows-update-view.js'])assert.doesNotMatch(read(file),/window\.(?:alert|confirm|prompt)\(|\.showModal\(/);
  const main=read('main.js');assert.doesNotMatch(main,/\bdialog\.showMessageBox\(/);
  assert.match(main,/registerFailureIpc\(ipcMain,panelDialog/);assert.match(main,/registerQuoteModelIpc\(ipcMain, panelDialog/);
  assert.match(main,/dialog:panelDialog,EmbeddedLogin/);
});
