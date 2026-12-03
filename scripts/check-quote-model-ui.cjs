'use strict';
// Isolated Electron: actual preload, settings markup, renderer buttons and IPC; deterministic native dialog answers.
const {app,BrowserWindow,ipcMain}=require('electron'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {DataStore}=require('../data-store'),{QuoteLearning}=require('../quote-learning'),{registerQuoteModelIpc}=require('../quote-model-ipc');
const {pathToFileURL}=require('node:url'),root=fs.mkdtempSync(path.join(os.tmpdir(),'quote-model-ui-'));
app.setPath('userData',root);
app.whenReady().then(async()=>{
  const dir=path.resolve(__dirname,'../app'),input=fs.readFileSync(path.join(dir,'index.html'),'utf8');
  const html=input.replace('<head>','<head><base href="'+pathToFileURL(dir+'/').href+'">').replace(/<script src="(?!\.\/(?:button-loading|quote-model-view)\.js")[^"]+"><\/script>/g,'');
  const screen=path.join(root,'screen.html'),file=path.join(root,'carry.qmodel');fs.writeFileSync(screen,html);
  const s=new DataStore(':memory:'),m=new QuoteLearning(s);
  const learn=id=>m.observe({name:'测试车',catalogPrice:'20万'},{mileage:8,registration:'2018-06'},{ok:true,prices:{good:{low:4,high:6}}},id);
  learn('checkpoint');
  const w=new BrowserWindow({show:false,webPreferences:{preload:path.resolve(dir,'../preload.js'),contextIsolation:true,backgroundThrottling:false}});
  registerQuoteModelIpc(ipcMain,{showSaveDialog:async()=>({filePath:file}),showOpenDialog:async()=>({filePaths:[file]}),showMessageBox:async()=>({response:1})},()=>w,m,root);
  await w.loadFile(screen);
  const click=id=>w.webContents.executeJavaScript(`(async()=>{
    const b=document.getElementById(${JSON.stringify(id)});b.closest('details').open=true;b.click();
    for(let i=0;i<400&&b.disabled;i++)await new Promise(r=>setTimeout(r,15));
    return document.getElementById('quoteModelStatus').textContent;
  })()`);
  assert.match(await click('quoteModelExport'),/已导出/);learn('local');
  assert.match(await click('quoteModelImport'),/已切换.*原模型备份/);assert.equal(m.refs.rows.size,1);
  w.destroy();s.db.close();console.log('PASS: both settings buttons operated a real model file via the real preload and IPC.');app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
app.on('quit',()=>{try{fs.rmSync(root,{recursive:true,force:true});}catch{}});
