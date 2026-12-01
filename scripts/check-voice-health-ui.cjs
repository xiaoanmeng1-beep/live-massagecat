// Synthetic UI states only: never opens the production database or generates audio.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'voice-health-ui-'));
app.setPath('userData',tmp);app.setPath('sessionData',tmp);
app.whenReady().then(async()=>{
 const source=fs.readFileSync(path.join(root,'app/index.html'),'utf8');
 const fragment='<section class="settings-group" id="voiceHealthPanel"'+source.split('<section class="settings-group" id="voiceHealthPanel"')[1].split('<details class="settings-group" id="voicePanel">')[0];
 const {shortReport}=require('../voice-health');
 const hw={logicalCores:4,totalMB:16384},check={state:'basic-ok',engine:'started',files:[{sizeOK:true,hash:'ok'}]};
 const job={kind:'selftest',created:10000,phase:'decode-compute',status:'running',samples:Array.from({length:41},(_,i)=>({at:10000+i*2000,pid:4,phase:'decode-compute',threads:2,cpuMs:i*3600,freeMB:300,commitUsedMB:19600,commitLimitMB:20000}))};
 const result=shortReport(job,check,hw,{limited:true,now:90000});
 const html='<!doctype html><meta charset="utf-8"><base href="'+pathToFileURL(path.join(root,'app')+path.sep).href+'"><link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="frosted-theme.css"><body style="display:block;overflow:auto;padding:16px"><main class="account-column">'+fragment+'</main>'+
 '<script>window.result='+JSON.stringify(result)+';window.calls=0;window.desktop={voiceHealth:{state:async()=>({diagnostic:{phase:"idle"}}),onState:fn=>window.updateHealth=fn,check:()=>{calls++;return new Promise((r,j)=>{window.finishCheck=r;window.failCheck=j})}}};</script><script src="voice-health-view.js"></script></body>';
 const file=path.join(tmp,'index.html');fs.writeFileSync(file,html);const w=new BrowserWindow({show:false,width:440,height:820,webPreferences:{sandbox:true,backgroundThrottling:false}});
 const js=s=>w.webContents.executeJavaScript(s);await w.loadFile(file);
 assert.equal(await js('voiceHealthPanel.hidden'),false);
 assert.equal(await js('voiceHealthPanel.querySelectorAll("button").length'),1);
 assert.equal(await js('voiceHealthPanel.querySelectorAll("select,details").length'),0);
 assert.equal(await js('voiceHealthReport.hidden'),true);
 assert.ok(await js('voiceHealthRun.getBoundingClientRect().height>20'));
 await new Promise(r=>setTimeout(r,300));
 fs.writeFileSync(path.join(root,'dist/voice-health-one-click-idle.png'),(await w.webContents.capturePage()).toPNG());
 await js('voiceHealthRun.click();voiceHealthRun.click()');assert.equal(await js('calls'),1);assert.equal(await js('voiceHealthRun.disabled'),true);
 await js('updateHealth({diagnostic:{phase:"checking",message:"正在检查：生成音频，请稍候…"}})');assert.match(await js('voiceHealthNotice.textContent'),/生成音频/);
 await js('finishCheck({phase:"done",message:"检查完成",result})');await js('Promise.resolve()');
 assert.equal(await js('voiceHealthRun.disabled'),false);assert.equal(await js('voiceHealthReport.hidden'),false);
 assert.equal(await js('voiceHealthVerdict.textContent'),'CPU 和内存都有问题');
 assert.equal(await js('voiceHealthCPU.dataset.state'),'problem');assert.equal(await js('voiceHealthMemory.dataset.state'),'problem');
 assert.match(await js('voiceHealthCPU.textContent'),/建议/);assert.match(await js('voiceHealthMemory.textContent'),/建议/);
 assert.doesNotMatch(await js('voiceHealthPanel.innerText'),/刷新基础检查|完整校验模型|导出报告|任务记录|SHA-256|Error invoking/);
 assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
 await new Promise(r=>setTimeout(r,300));
 fs.writeFileSync(path.join(root,'dist/voice-health-one-click-result.png'),(await w.webContents.capturePage()).toPNG());
 await js('voiceHealthRun.click();failCheck(new Error("Error invoking remote method SECRET"))');await js('Promise.resolve()');
 assert.equal(await js('voiceHealthRun.disabled'),false);assert.doesNotMatch(await js('voiceHealthNotice.textContent'),/SECRET|Error invoking/);
 assert.match(await js('voiceHealthNotice.textContent'),/未响应/);
 console.log('Voice health one-click UI: single visible button, busy/progress/result/retry, plain error, narrow layout passed.');app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
