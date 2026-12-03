'use strict';
// Real preload + confirmation IPC. Synthetic account actions only; no deletion,
// provider login, real stream, OS prompts or filesystem picker is exercised.
const {app,BrowserWindow,ipcMain}=require('electron'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const {createRightDialog}=require('../right-dialog');
const root=path.resolve(__dirname,'..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'right-feedback-ui-'));
app.setPath('userData',temp);
app.whenReady().then(async()=>{
  const source=fs.readFileSync(path.join(root,'app/index.html'),'utf8');
  const html=source.replace('<head>','<head><base href="'+pathToFileURL(path.join(root,'app')+path.sep).href+'">')
    .replace(/<script src="[^"]+"><\/script>/g,'')
    .replace('</head>','<style>*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}</style></head>')
    .replace('</body>','<script src="right-feedback.js"></script><script>window.alert=window.confirm=()=>{throw Error("native prompt forbidden")};boardCurrent.textContent="公屏保持干净";</script></body>');
  fs.writeFileSync(path.join(temp,'screen.html'),html);
  const w=new BrowserWindow({show:false,width:1000,height:820,webPreferences:{preload:path.join(root,'preload.js'),backgroundThrottling:false}});
  const dialog=createRightDialog({ipcMain,nativeDialog:{},getWindow:()=>w});
  ipcMain.handle('che300:delete-account',()=>dialog.showMessageBox(w,{title:'删除测试账号',message:'确认删除这条测试账号？',detail:'隔离测试，不删除任何真实数据。',buttons:['取消','删除'],defaultId:0,cancelId:0}));
  const js=s=>w.webContents.executeJavaScript(s),wait=async expr=>{for(let i=0;i<100;i++){if(await js(expr))return;await new Promise(r=>setTimeout(r,20))}throw Error('Timeout '+expr)};
  await w.loadFile(path.join(temp,'screen.html'));
  await js('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))');
  const assertRight=async()=>assert.ok(await js(`(()=>{
    const a=document.querySelector('.account-column').getBoundingClientRect(),p=rightFeedback.getBoundingClientRect(),l=document.querySelector('.valuation-column').getBoundingClientRect();
    return p.left>=a.left&&p.right<=a.right&&p.top>=a.top&&p.bottom<=a.bottom&&!document.querySelector(':modal')
      &&!document.querySelector('.valuation-column').inert&&document.elementFromPoint(l.left+5,l.top+5)?.closest('.valuation-column');})()`),'prompt remains in right panel; left has no backdrop or inert state');
  const left=await js('(()=>{const r=document.querySelector(".valuation-column").getBoundingClientRect();return {x:Math.ceil(r.x),y:Math.ceil(r.y),width:Math.floor(r.width),height:Math.floor(r.height)}})()');
  const before=(await w.webContents.capturePage(left)).toPNG();
  await js('window.answer=null;RightFeedback.notice("连接直播间前，请先添加并登录至少一个车300或瓜子账号。").then(r=>answer=r);true');await assertRight();
  const after=(await w.webContents.capturePage(left)).toPNG();
  if(!before.equals(after)){fs.writeFileSync(path.join(root,'dist/right-feedback-left-before.png'),before);fs.writeFileSync(path.join(root,'dist/right-feedback-left-after.png'),after);}
  assert.ok(before.equals(after),'left pixels unchanged while notice is open');
  for(const [width,height] of [[400,350],[1100,800]]){w.setContentSize(width,height);await new Promise(r=>setTimeout(r,120));await assertRight();}
  await js('document.querySelector("#rightFeedback button").click();true');await wait('answer!==null');
  assert.equal(await js('rightOverlay.hidden'),true);assert.equal(await js('accountSettings.inert'),false);
  await js('window.answer=null;desktop.deleteAccount("fixture").then(r=>answer=r);true');await wait('!rightFeedback.hidden');await assertRight();
  assert.equal(await js('document.activeElement.textContent'),'取消');
  await js('rightFeedback.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));true');await wait('answer!==null');assert.equal(await js('answer.response'),0);
  await js('window.answer=null;desktop.deleteAccount("fixture").then(r=>answer=r);true');await wait('!rightFeedback.hidden');
  await js('rightFeedback.querySelector("[data-response=\\"1\\"]").click();true');await wait('answer!==null');assert.equal(await js('answer.response'),1);
  await js('window.results=[];RightFeedback.confirm("替换录音？").then(r=>results.push(r));RightFeedback.notice("第二条提示").then(()=>results.push("done"));true');
  await js('rightFeedback.querySelector("button").click();true');await wait('rightFeedbackMessage.textContent==="第二条提示"');
  await js('rightFeedback.querySelector("button").click();true');await wait('results.length===2');assert.deepEqual(await js('results'),[false,'done']);
  await js('RightFeedback.notice("连接直播间前，请先添加并登录至少一个车300或瓜子账号。");true');
  fs.writeFileSync(path.join(root,'dist/right-feedback-preview.png'),(await w.webContents.capturePage()).toPNG());
  console.log('PASS: right-only notices/confirmations, unchanged left pixels, IPC cancel/confirm, Escape, queue and narrow/large layouts.');w.destroy();app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
app.on('quit',()=>fs.rmSync(temp,{recursive:true,force:true}));
