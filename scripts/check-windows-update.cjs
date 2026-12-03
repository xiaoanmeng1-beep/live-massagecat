// UI smoke test with synthetic release states. No GitHub calls or installer execution.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'2cat-updater-preview-'));
app.setPath('userData',temp);app.setPath('sessionData',temp);
app.whenReady().then(async()=>{
  const html=fs.readFileSync(path.join(root,'app/index.html'),'utf8').replace('<head>','<head><base href="'+pathToFileURL(path.join(root,'app')+path.sep).href+'">')
    .replace(/<script src="[^"]+"><\/script>/g,'').replace('</body>',`<script>
    let s={current:'0.2.2',version:'0.2.3',phase:'available',progress:0,notes:'新增\\n• 支持在 Windows 直播机内检查正式版本、下载并校验更新包。\\n\\n改进\\n• 安装前由你决定何时重启，不打断正在进行的直播。\\n• 保留账号、语音模型与飞书配置。',skipped:false};
    window.desktop={winUpdate:{state:async()=>s,check:async()=>s,onState:()=>{},skip:async()=>({...s,skipped:true}),
    download:async()=>(s={...s,phase:'ready',progress:100}),install:async()=>(s={...s,phase:'installing'})}};
    </script><script src="button-loading.js"></script><script src="right-feedback.js"></script><script src="windows-update-view.js"></script></body>`);
  const page=path.join(temp,'screen.html');fs.writeFileSync(page,html);
  const w=new BrowserWindow({width:920,height:760,show:false,webPreferences:{sandbox:true}}),js=x=>w.webContents.executeJavaScript(x);
  await w.loadFile(page);
  await js("document.getElementById('winUpdateEntry').click()");
  assert.equal(await js("document.getElementById('winUpdateDialog').open"),true);
  for(const [width,height] of [[400,350],[920,760]]){
    w.setContentSize(width,height);await new Promise(r=>setTimeout(r,180));
    assert.ok(await js("(()=>{const r=document.getElementById('wuAction').getBoundingClientRect();return r.right<=innerWidth&&r.bottom<=innerHeight&&r.width>60})()"));
    assert.ok(await js("(()=>{const r=winUpdateDialog.getBoundingClientRect(),side=document.querySelector('.account-column').getBoundingClientRect();return r.left>=side.left&&r.right<=side.right&&r.bottom<=side.bottom&&!document.querySelector(':modal')})()"),'updates stay entirely inside the right panel without a global backdrop');
  }
  const dest=path.join(root,'dist/windows-update-dialog-preview.png');fs.writeFileSync(dest,(await w.webContents.capturePage()).toPNG());
  await js("document.getElementById('wuCancel').click()");assert.equal(await js("document.querySelector('#winUpdateDialog').open"),false);
  await js("document.getElementById('winUpdateEntry').click();document.getElementById('wuAction').click()");
  assert.equal(await js("document.getElementById('wuAction').textContent"),'重启并安装');
  await js("document.getElementById('wuAction').click()");assert.equal(await js("document.getElementById('wuAction').disabled"),true);
  console.log('Windows update UI: two viewport sizes, open/close/download/confirm paths OK;',dest);app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
app.on('quit',()=>fs.rmSync(temp,{recursive:true,force:true}));
