'use strict';
// Isolated HTML and synthetic accounts only. No real account, SMS, model or live stream.
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'account-loading-ui-'));
app.setPath('userData',tmp);app.setPath('sessionData',tmp);
app.whenReady().then(async()=>{
  const source=fs.readFileSync(path.join(root,'app/index.html'),'utf8');
  const renderer=fs.readFileSync(path.join(root,'app/renderer.js'),'utf8');
  const renderAccounts=renderer.slice(renderer.indexOf('function renderAccounts('),renderer.indexOf('async function accountAction('));
  const connect=renderer.slice(renderer.indexOf('async function connectDouyinBridgeFromForm()'),renderer.indexOf('async function disconnectDouyinBridgeFromForm()'));
  const setup=`
    window.calls={};window.pending={};
    window.che=[{id:'c1',label:'账号 1',phone:'18800000001',phoneMask:'188****0001',status:'authenticated',hasSession:true}];
    window.guazi=[{id:'g1',label:'瓜子账号 1',phone:'18800000002',status:'authenticated'}];
    window.poolState={revision:1,current:'guazi:g1',used:2,roundSize:10,accounts:[{...che[0],provider:'che300',current:false},{...guazi[0],provider:'guazi',current:true}]};
    window.waitForCall=name=>{calls[name]=(calls[name]||0)+1;return new Promise((resolve,reject)=>pending[name]={resolve,reject})};
    window.desktop={
      getGuaziAccounts:async()=>guazi,onGuaziAccounts:fn=>window.pushGuazi=fn,
      getQuotePool:async()=>poolState,onQuotePool:fn=>window.pushPool=fn,
      onGuaziLoginState(){},onGuaziLoginFormState(){},setGuaziLoginBounds(){},closeGuaziLogin(){},
      refreshGuaziAccount:()=>waitForCall('guaziRefresh'),loginGuaziAccount:()=>waitForCall('guaziLogin'),
      addGuaziAccount:()=>waitForCall('guaziAdd'),selectGuaziAccount:()=>waitForCall('guaziSelect'),deleteGuaziAccount:()=>waitForCall('guaziDelete'),
      refreshAccount:()=>waitForCall('cheRefresh'),loginAccount:()=>waitForCall('cheLogin'),deleteAccount:()=>waitForCall('cheDelete'),selectAccount:()=>waitForCall('cheSelect'),
      exportQuoteModel:()=>waitForCall('export'),importQuoteModel:()=>waitForCall('import')};
    const $=s=>document.querySelector(s),cheQuotePool={key:'guazi:g1'};
    let estimateRunning=false,manualLoginRunning=false;
    function updateAccountButtons(){} function appendLocalLog(){} async function refreshLoginStatus(){renderAccounts(che)}
    async function accountAction(task){await task();renderAccounts(che)}
    ${renderAccounts}
    renderAccounts(che);
    accountSettings.open=true;
    window.generic=document.createElement('button');generic.id='loadingFixture';generic.textContent='异步动作';document.querySelector('.account-column').prepend(generic);
    window.generic2=document.createElement('button');generic2.id='loadingFixture2';generic2.textContent='同步动作';generic.after(generic2);
    generic.onclick=ButtonLoading.wrap(async()=>{try{await waitForCall('generic')}catch{window.rejected=true}finally{generic.disabled=true}});
    generic2.onclick=ButtonLoading.wrap(()=>{window.syncDone=true});
    let liveConnectAttempt=0;
    const connectDouyinBridgeButton=document.getElementById('connectDouyinBridge'),douyinRoomInput=document.getElementById('douyinRoomInput');
    function setDouyinBridgeMessage(message){document.getElementById('douyinBridgeMessage').textContent=message}
    function renderDouyinBridgeStatus(){calls.renderLive=(calls.renderLive||0)+1}
    window.RightFeedback={notice:async message=>{window.lastAlert=message;calls.alert=(calls.alert||0)+1}};
    desktop.checkLiveAccounts=async()=>AccountState.connectionAccess(poolState);
    desktop.setLiveRoom=async()=>{calls.connectLive=(calls.connectLive||0)+1;return {}};
    ${connect}
    connectDouyinBridgeButton.onclick=ButtonLoading.wrap(connectDouyinBridgeFromForm);
  `;
  const html=source.replace('<head>','<head><base href="'+pathToFileURL(path.join(root,'app')+path.sep).href+'">')
    .replace(/<script src="[^"]+"><\/script>/g,'')
    .replace('</body>','<script src="account-identity.js"></script><script src="account-state.js"></script><script src="button-loading.js"></script><script>'+setup+'</script><script src="guazi-view.js"></script><script src="quote-model-view.js"></script></body>');
  const file=path.join(tmp,'screen.html');fs.writeFileSync(file,html);
  const w=new BrowserWindow({show:false,width:1100,height:900,webPreferences:{sandbox:true,backgroundThrottling:false}});
  const js=s=>w.webContents.executeJavaScript(s),wait=async expr=>{
    for(let i=0;i<100;i++){if(await js(expr))return;await new Promise(r=>setTimeout(r,20))}throw Error('Timeout: '+expr);
  };
  const errors=[];w.webContents.on('console-message',(_e,details)=>{if(details?.level==='error')errors.push(details.message)});
  await w.loadFile(file);await wait("guaziAccountList.textContent.includes('18800000002')");
  assert.match(await js('accountList.textContent'),/18800000001/);assert.match(await js('quotePoolStatus.textContent'),/18800000002/);
  assert.equal(await js("!!document.querySelector('#voiceHealthPanel,#voiceHealthRun')"),false);
  await js('generic.click();generic.click();true');assert.equal(await js('calls.generic'),1);
  assert.equal(await js('generic.getAttribute("aria-busy")'),'true');assert.equal(await js('generic.textContent'),'异步动作');
  assert.equal(await js('getComputedStyle(generic,"::after").animationName'),'button-loading-spin');
  await js('pending.generic.reject(Error("fixture"));true');await wait('rejected===true');
  assert.equal(await js('generic.classList.contains("button-loading")'),false);assert.equal(await js('generic.disabled'),true);
  await js('generic2.click();true');assert.equal(await js('syncDone'),true);assert.equal(await js('generic2.classList.contains("button-loading")'),false);
  await js("window.gbutton=guaziAccountList.querySelector('[data-loading-key$=refreshGuaziAccount]');gbutton.click();true");
  await wait("guaziAccountList.querySelector('[data-loading-key$=refreshGuaziAccount]').classList.contains('button-loading')");
  assert.equal(await js('calls.guaziRefresh'),1);
  await js('pushGuazi(guazi);true');await wait("guaziAccountList.querySelector('[data-loading-key$=refreshGuaziAccount]').classList.contains('button-loading')");
  await js('pending.guaziRefresh.reject(Error("fixture"));true');await wait("!guaziAccountList.querySelector('.button-loading')");
  assert.equal(await js("guaziAccountList.querySelector('[data-loading-key$=selectGuaziAccount]').disabled"),true);
  assert.match(await js('guaziAccountMessage.textContent'),/失败/);
  await js("accountList.querySelector('[data-loading-key$=refresh]').click();true");
  await wait("accountList.querySelector('[data-loading-key$=refresh]').classList.contains('button-loading')");
  await js('renderAccounts(che);true');await wait("accountList.querySelector('[data-loading-key$=refresh]').classList.contains('button-loading')");
  await js('pending.cheRefresh.resolve(che);true');await wait("!accountList.querySelector('.button-loading')");
  await js('quoteModelExport.click();true');assert.equal(await js('quoteModelExport.getAttribute("aria-busy")'),'true');
  await js('pending.export.resolve({canceled:true});true');await wait('!quoteModelExport.disabled');
  assert.equal(await js('quoteModelExport.classList.contains("button-loading")'),false);assert.match(await js('quoteModelStatus.textContent'),/已取消/);
  await js('ButtonLoading.setBusy(generic2,true);generic2.click();true');assert.equal(await js('generic2.getAttribute("aria-busy")'),'true');
  await js('ButtonLoading.setBusy(generic2,false);true');assert.equal(await js('generic2.classList.contains("button-loading")'),false);
  await js("che=[{id:'c1',label:'账号 1',phoneMask:'188****0001',status:'signed-out'}];renderAccounts(che);true");
  assert.match(await js('accountList.textContent'),/188\*\*\*\*0001/);assert.match(await js('accountList.textContent'),/补全/);
  await js("che[0].phone='18800000001';renderAccounts(che);accountList.querySelector('[data-loading-key$=refresh]').click();true");
  await wait("accountList.querySelector('.button-loading')!==null");
  for(const width of [460,1100]){
    w.setContentSize(width,900);await new Promise(r=>setTimeout(r,120));
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
  }
  fs.mkdirSync(path.join(root,'dist'),{recursive:true});
  fs.writeFileSync(path.join(root,'dist/account-loading-preview.png'),(await w.webContents.capturePage()).toPNG());
  await js('pending.cheRefresh.resolve(che);true');
  await wait("!accountList.querySelector('.button-loading')");
  await js(`che=[{id:'c1',label:'账号 1',everAuthenticated:true,status:'expired'},
    {id:'new',label:'未完成的新账号',status:'signed-out'}];renderAccounts(che);
    guazi=[{id:'g1',label:'瓜子账号 1',everAuthenticated:true,status:'verification-required',errorMessage:'原始技术错误 PAGE_CHANGED'},
      {id:'new-g',label:'未登录瓜子',status:'error'}];pushGuazi(guazi);
    poolState={revision:2,current:'',accounts:[...che,...guazi],used:0,roundSize:10};pushPool(poolState);true`);
  assert.equal(await js('accountList.querySelectorAll(".account-item").length'),1);
  assert.equal(await js('guaziAccountList.querySelectorAll(".account-item").length'),1);
  assert.equal(await js('accountList.querySelector(".account-item-status").textContent'),'已失效');
  assert.equal(await js('guaziAccountList.querySelector(".account-item-status").textContent'),'限制中');
  assert.doesNotMatch(await js('guaziAccountList.textContent'),/PAGE_CHANGED|未登录瓜子/);
  await js("douyinRoomInput.value='12345';connectDouyinBridge.click();true");await wait('!connectDouyinBridge.disabled');
  assert.equal(await js('calls.connectLive||0'),0);assert.match(await js('douyinBridgeMessage.textContent'),/至少一个车300或瓜子账号/);assert.equal(await js('calls.alert||0'),0);
  await js("che=[];guazi=[];renderAccounts(che);pushGuazi(guazi);poolState.accounts=[];connectDouyinBridge.click();true");await wait('!connectDouyinBridge.disabled');assert.equal(await js('calls.alert||0'),0);
  assert.equal(await js('document.querySelectorAll(".account-item").length'),0);
  for(const provider of ['che300','guazi']){
    await js('poolState.accounts=[{provider:'+JSON.stringify(provider)+',status:"authenticated"}];connectDouyinBridge.click();true');
    await wait('!connectDouyinBridge.classList.contains("button-loading")');
  }
  assert.equal(await js('calls.connectLive'),2);
  console.log('Three account states, hidden unfinished logins, expired history retained, and inline-only no-account connection warning passed.');
  assert.deepEqual(errors,[]);console.log('Account UI and loading: full phones, legacy hint, duplicate prevention, replaced buttons, error/cancel cleanup, business disabled state and two widths passed.');app.quit();
}).catch(e=>{console.error(e);app.exit(1)});
app.on('quit',()=>fs.rmSync(tmp,{recursive:true,force:true}));
