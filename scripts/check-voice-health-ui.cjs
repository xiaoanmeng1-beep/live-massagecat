// Synthetic UI states only. Does not open the live application/database or synthesize audio.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'voice-health-ui-'));
app.setPath('userData',tmp);app.setPath('sessionData',tmp);
app.whenReady().then(async()=>{
 const fragment=fs.readFileSync(path.join(root,'app/index.html'),'utf8').split('    <details class="settings-group" id="voiceHealthPanel"')[1].split('    <details class="settings-group" id="voicePanel">')[0];
 const state={hardware:{cpu:'Intel Pentium Gold G6400',logicalCores:4,totalMB:16229,os:'10.0.19045'},check:{state:'basic-ok',profile:'compat-x64',freeDiskMB:120000,files:[{name:'qwen-tokenizer-12hz-BF16.gguf',sizeOK:true,hash:'not-checked'}]},tasks:[{id:'a',created:Date.now(),kind:'warm',phase:'decode-compute',status:'running',findings:['第 1/3 块：计算解码波形','疑似计算耗时偏高；未证明硬件故障。'],timeline:[{at:Date.now(),phase:'decode-compute',chunk:1,chunks:3}]}]};
 const {verdict}=require('../voice-health-verdict');
 const sampleJob={kind:'selftest',phase:'decode-compute',status:'running',samples:Array.from({length:41},(_,i)=>({at:10000+i*2000,pid:4,phase:'decode-compute',threads:2,cpuMs:i*3600,freeMB:300,commitUsedMB:19600,commitLimitMB:20000}))};
 state.tasks[0].diagnosis=verdict(sampleJob,state.hardware);
 const html='<!doctype html><meta charset="utf-8"><base href="'+pathToFileURL(path.join(root,'app')+path.sep).href+'"><link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="frosted-theme.css"><body style="display:block;overflow:auto;padding:16px"><details class="settings-group" id="voiceHealthPanel"'+fragment+
 '<script>window.testState='+JSON.stringify(state)+';window.calls=[];window.desktop={voiceHealth:{state:async()=>testState,onState:fn=>window.updateHealth=fn,scan:async()=>{calls.push("scan")},verify:async()=>{calls.push("verify")},test:async()=>{calls.push("test")},cancel:async()=>{calls.push("cancel")},export:async()=>{calls.push("export");return "report.json"}}};</script><script src="voice-health-view.js"></script></body>';
 const file=path.join(tmp,'index.html');fs.writeFileSync(file,html);const w=new BrowserWindow({show:false,width:440,height:820,webPreferences:{sandbox:true}});
 const js=s=>w.webContents.executeJavaScript(s);await w.loadFile(file);
 await js("voiceHealthPanel.open=true");assert.equal(await js('voiceHealthPanel.hidden'),false);
 assert.match(await js('voiceHealthHardware.textContent'),/G6400/);assert.match(await js('voiceHealthResult.textContent'),/疑似/);
 assert.match(await js('voiceHealthVerdict.textContent'),/CPU 和内存均出现问题/);
 assert.equal(await js('voiceHealthCPU.dataset.state'),'problem');assert.equal(await js('voiceHealthMemory.dataset.state'),'problem');
 assert.match(await js('voiceHealthCPU.textContent'),/同一句/);assert.match(await js('voiceHealthMemory.textContent'),/分页文件/);
 for(const name of ['Scan','Verify','Test','Export'])await js('document.getElementById("voiceHealth'+name+'").click()');
 assert.deepEqual(await js('calls'),['scan','verify','test','export']);
 await js('updateHealth({...testState,testing:true,testMessage:"第1次合成"})');
 assert.equal(await js('voiceHealthTest.disabled'),true);assert.equal(await js('voiceHealthCancel.hidden'),false);
 await js('voiceHealthCancel.click()');assert.equal(await js('calls.at(-1)'),'cancel');
 await js('updateHealth({...testState,verifying:true})');assert.equal(await js('voiceHealthScan.disabled'),true);
 await js("document.getElementById('voiceHealthPanel').setAttribute('open','');true");
 await new Promise(r=>setTimeout(r,300));
 assert.equal(await js('voiceHealthPanel.open'),true);
 assert.ok(await js('voiceHealthResult.getBoundingClientRect().height>20'));
 assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
 fs.writeFileSync(path.join(root,'dist/voice-health-preview.png'),(await w.webContents.capturePage()).toPNG());
 console.log('Voice health UI: states, buttons, export, cancellation and narrow layout passed.');app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
