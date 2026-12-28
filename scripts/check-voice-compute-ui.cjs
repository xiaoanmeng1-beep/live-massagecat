// Isolated renderer with the real preload, CSS and button code. Only the
// backend is a fixture; this does not load the model, talk to Windows or
// alter the live app, clipboard, data store or selected GPU.
'use strict';
const {app,BrowserWindow,ipcMain}=require('electron'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]||path.join(__dirname,'..')),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'voice-compute-ui-'));
app.setPath('userData',tmp);app.setPath('sessionData',tmp);
app.whenReady().then(async()=>{
 const source=fs.readFileSync(path.join(root,'app/index.html'),'utf8');
 const fragment='<div id="voiceComputeRow"'+source.split('<div id="voiceComputeRow"')[1].split('</div>')[0]+'</div>';
 for(const name of ['styles.css','voice.css','button-loading.js','voice-compute-view.js'])
  fs.writeFileSync(path.join(tmp,name),fs.readFileSync(path.join(root,'app',name)));
 const preload=path.join(tmp,'preload.js');fs.writeFileSync(preload,fs.readFileSync(path.join(root,'preload.js')));
 const file=path.join(tmp,'index.html');
 fs.writeFileSync(file,'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="voice.css">'+
  '<body style="padding:14px;display:block;min-width:0"><section id="voicePanel"><div class="voice-body">'+fragment+'</div></section>'+
  '<script>Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>window.copied=text}});window.changes=0;window.addEventListener("voice-gpu-switched",()=>changes++)</script>'+
  '<script src="button-loading.js"></script><script src="voice-compute-view.js"></script></body>');
 const w=new BrowserWindow({show:false,width:364,height:420,webPreferences:{preload,sandbox:true,contextIsolation:true}});
 const js=s=>w.webContents.executeJavaScript(s);
 const wait=async s=>{for(let i=0;i<150;i++){if(await js(s))return;await new Promise(r=>setTimeout(r,15))}throw Error('timeout: '+s)};
 const select=engine=>js('voiceGpuEngine.value="'+engine+'";voiceGpuEngine.dispatchEvent(new Event("change"));void 0');
 const layout=()=>js('voiceComputeRow.scrollWidth<=voiceComputeRow.clientWidth+1 && voiceComputeRow.clientWidth>150');
 let state={supported:true,engine:'optimized',available:true,devices:[{description:'NVIDIA GeForce RTX 2070',totalMB:8192}],actual:null},count=0,stop,fail=false;
 ipcMain.handle('voice:compute',()=>state);
 ipcMain.handle('voice:gpu-engine',(_e,engine)=>{
  if(fail)throw Error('显卡加载失败');
  state={...state,engine};w.webContents.send('voice:compute-changed',state);return state;
 });
 ipcMain.handle('voice:speed-test',async()=>{
  if(++count===1){
   w.webContents.send('voice:speed-progress',{phase:'计算语音',attempt:1,seconds:3});
   await new Promise(r=>stop=r);return {code:'E_CANCEL',summary:'已取消'};
  }
  return {engine:state.engine,code:'G2',summary:'[G2] 主要在预测语音编码 · 12.50 秒',text:state.engine+' '+count+' '+('明细 '.repeat(20))};
 });
 ipcMain.handle('voice:speed-cancel',()=>{stop();return true});
 await w.loadFile(file);
 await wait('!voiceComputeRow.hidden && !voiceSpeedTest.disabled');
 assert.equal(await js('voiceGpuEngine.value'),'optimized');assert.ok(await layout());
 assert.match(await js('voiceComputeRow.textContent'),/NVIDIA 显卡（自动加速）/);
 assert.match(await js('voiceComputeHint.textContent'),/RTX 2070.*8.0 GB/);
 assert.doesNotMatch(await js('voiceComputeHint.textContent'),/已开启/);
 assert.deepEqual(await js('Array.from(voiceGpuEngine.options,o=>o.value)'),['optimized','legacy']);
 assert.equal(count,0);
 await js('voiceSpeedTest.click();voiceSpeedTest.click()');
 await wait('voiceSpeedStatus.textContent.includes("计算语音")');
 assert.equal(count,1);assert.ok(await js('voiceGpuEngine.disabled&&voiceSpeedTest.disabled&&!voiceSpeedCancel.hidden'));
 await js('voiceSpeedCancel.click()');await wait('!voiceSpeedTest.disabled&&voiceSpeedCancel.hidden');
 assert.ok(await js('voiceSpeedResults.hidden&&voiceSpeedStatus.textContent.includes("取消")'));
 await js('voiceSpeedTest.click()');await wait('!voiceSpeedResults.hidden&&!voiceSpeedTest.disabled');
 assert.match(await js('voiceSpeedReport.value'),/optimized 2/);
 await select('legacy');await wait('changes===1&&!voiceGpuEngine.disabled');
 assert.equal(await js('voiceGpuEngine.value'),'legacy');
 w.webContents.send('voice:compute-changed',{...state,actual:{device:'CUDA0',flashAttention:true}});
 await wait('voiceComputeHint.textContent.includes("Flash Attention")');
 await js('voiceSpeedTest.click()');await wait('voiceSpeedReport.value.includes("legacy 3")');
 await js('voiceSpeedCopy.click()');await wait('voiceSpeedStatus.textContent.includes("两份")');
 assert.match(await js('window.copied'),/optimized 2[\s\S]*legacy 3/);assert.ok(await layout());
 await js('voiceSpeedTest.click()');await wait('voiceSpeedReport.value.includes("legacy 4")');
 assert.doesNotMatch(await js('voiceSpeedReport.value'),/legacy 3/);
 fail=true;await select('optimized');await wait('!voiceGpuEngine.disabled&&voiceSpeedStatus.textContent==="显卡加载失败"');
 assert.equal(await js('voiceGpuEngine.value'),'legacy');assert.equal(await js('changes'),1);
 for(const size of [310,430]){
  w.setSize(size,520);await wait('innerWidth==='+size);
  await js('voiceSpeedReport.closest("details").open=true');
  assert.ok(await layout(),'layout: '+size);
 }
 w.webContents.send('voice:compute-changed',{...state,devices:[],actual:{device:'CUDA0',name:'GTX 1050 Ti',flashAttention:false}});
 await wait('voiceComputeHint.textContent.includes("显卡兼容模式")');
 assert.match(await js('voiceComputeHint.textContent'),/GTX 1050 Ti/);
 w.webContents.send('voice:compute-changed',{...state,devices:[],reason:'未检测到显卡'});
 await wait('voiceComputeHint.textContent==="未检测到显卡"');
 assert.equal(await js('voiceGpuEngine.disabled'),false);
 w.webContents.send('voice:compute-changed',{supported:false});await wait('voiceComputeRow.hidden');
 assert.equal(count,4);w.destroy();
 console.log('PASS: preload + renderer, speed/cancel/re-run/copy, GPU switch, failure rollback, narrow and wide layout, Mac hidden.');app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
