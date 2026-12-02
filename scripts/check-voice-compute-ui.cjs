// Isolated renderer fixture; no live database, reference audio or real inference.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'voice-compute-ui-'));
app.setPath('userData',tmp);app.setPath('sessionData',tmp);
app.whenReady().then(async()=>{
 const source=fs.readFileSync(path.join(root,'app/index.html'),'utf8');
 const fragment='<div id="voiceComputeRow"'+source.split('<div id="voiceComputeRow"')[1].split('</div>')[0]+'</div>';
 const html='<!doctype html><meta charset="utf-8"><base href="'+pathToFileURL(path.join(root,'app')+path.sep).href+'"><link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="voice.css"><body style="padding:16px;display:block"><section id="voicePanel">'+fragment+'</section>'+
 `<script>window.state={supported:true,mode:'cpu',available:true,devices:[{name:'CUDA0',description:'GTX 1050 Ti fixture',totalMB:4096}],actual:null};window.changes=0;window.desktop={getVoiceCompute:async()=>state,onVoiceCompute:fn=>window.update=fn,setVoiceCompute:async mode=>{if(window.fail)throw Error('显卡加载失败');return state={...state,mode}}};window.addEventListener('voice-compute-changed',()=>changes++);</script><script src="voice-compute-view.js"></script></body>`;
 const file=path.join(tmp,'index.html');fs.writeFileSync(file,html);
 const w=new BrowserWindow({show:false,width:440,height:280,webPreferences:{sandbox:true}}),js=s=>w.webContents.executeJavaScript(s);
 await w.loadFile(file);assert.equal(await js('voiceComputeRow.hidden'),false);assert.equal(await js('voiceCompute.value'),'cpu');
 await js(`voiceCompute.value='cuda';voiceCompute.dispatchEvent(new Event('change'));`);await js('Promise.resolve()');
 assert.equal(await js('voiceCompute.value'),'cuda');assert.equal(await js('changes'),1);assert.match(await js('voiceComputeHint.textContent'),/新任务使用显卡/);
 assert.doesNotMatch(await js('voiceComputeHint.textContent'),/最近实际使用/);
 await js(`update({...state,actual:{device:'CUDA0',name:'GTX 1050 Ti fixture'}})`);assert.match(await js('voiceComputeHint.textContent'),/最近实际使用.*CUDA0/);
 await js(`voiceCompute.value='cpu';voiceCompute.dispatchEvent(new Event('change'));`);await js('Promise.resolve()');
 await js(`window.fail=true;voiceCompute.value='cuda';voiceCompute.dispatchEvent(new Event('change'));`);await js('Promise.resolve()');
 assert.equal(await js('voiceCompute.value'),'cpu');assert.match(await js('voiceComputeHint.textContent'),/显卡加载失败/);assert.equal(await js('voiceCompute.disabled'),false);
 assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
 fs.writeFileSync(path.join(root,'dist/voice-compute-ui.png'),(await w.webContents.capturePage()).toPNG());
 await js(`update({supported:false,mode:'cpu'})`);assert.equal(await js('voiceComputeRow.hidden'),true);
 console.log('GPU mode UI passed: persisted selection, error rollback, actual-backend distinction, narrow layout, Mac hidden.');app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
