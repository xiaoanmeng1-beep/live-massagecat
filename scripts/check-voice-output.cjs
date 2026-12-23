'use strict';
// Isolated, muted Electron test. The audio setup IPC is stubbed; the route
// uses silent PCM and real Electron sinks when the host provides one.
const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'voice-output-'));
const {VoiceLibrary,registerVoiceIpc}=require('../voice-library');
const wav=require('../tests/voice-fixture.cjs');
app.setPath('userData',tmp);app.dock?.hide();
app.on('window-all-closed',()=>{}); // The second platform uses a fresh window/session.
app.whenReady().then(async()=>{
  const source=fs.readFileSync(path.join(root,'preload.js'),'utf8');
  let win,setupCalls=0,releaseSetup=null,platformNow='darwin',virtualDrivers=[];
  const lib=new VoiceLibrary(tmp);lib.warm=async()=>{};
  lib.import(wav(tmp,'静音路由测试',1.1),'intro');
  registerVoiceIpc(ipcMain,lib,()=>win,{});
  ipcMain.handle('audio-driver:status',()=>({platform:platformNow,virtual:virtualDrivers,present:virtualDrivers.length>0}));
  ipcMain.handle('audio-driver:setup',()=>{setupCalls++;return new Promise(resolve=>{releaseSetup=resolve})});
  for(const [,key] of source.matchAll(/ipcRenderer\.invoke\('([^']+)'/g))
    if(!/^(?:voice|audio-driver):/.test(key))ipcMain.handle(key,()=>[]);
  const errors=[];
  for(const platform of ['darwin','win32']){
    platformNow=platform;setupCalls=0;releaseSetup=null;
    const virtualLabel=platform==='darwin'?'BlackHole 2ch':'VB-CABLE';
    virtualDrivers=[virtualLabel];
    const preload=path.join(tmp,platform+'.js');
    fs.writeFileSync(preload,source.replace('platform:process.platform,',"platform:'"+platform+"',"));
    win=new BrowserWindow({show:false,width:920,height:760,webPreferences:{preload,partition:'test-'+platform,backgroundThrottling:false}});
    const wc=win.webContents;wc.setAudioMuted(true);
    wc.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_r,cb)=>cb({cancel:true}));
    const run=s=>wc.executeJavaScript(s,true);
    const wait=async expr=>{
      for(let count=0;count<120;count++){
        if(await run(expr))return;
        await new Promise(r=>setTimeout(r,45));
      }
      throw Error('timeout: '+expr+'; '+await run('voiceOutputHint.textContent'));
    };
    async function load(){
      await win.loadFile(path.join(root,'app/index.html'));
      await run(`document.querySelector('[data-settings-tab=voice]').click();
        window.route=VoicePlayer.outputRoute;
        window.routeErrors=[];
        window.addEventListener('unhandledrejection',e=>routeErrors.push(String(e.reason)));
        true`);
      await wait('!voiceOutput.disabled&&!voiceAuto.disabled');
      assert.equal(await run('desktop.audioDriver.platform'),platform);
      await run(`(async()=>{
        const real=await navigator.mediaDevices.enumerateDevices();
        const primary=real.find(d=>d.kind==='audiooutput'&&d.deviceId==='default');
        const sink=real.find(d=>d.kind==='audiooutput'&&d.groupId===primary?.groupId&&
          !['default','communications',''].includes(d.deviceId));
        window.outputId=sink?.deviceId||'simulated';
        window.simulate=async function(connected){
          const list=[{deviceId:'default',label:'Default - Speakers',groupId:'hardware'}];
          if(connected)list.push({deviceId:outputId,label:'USB Audio Device',groupId:'usb-audio'});
          route.media={enumerateDevices:async()=>list.map(d=>({...d,kind:'audiooutput'}))};
          await voiceOutputRefresh.onclick();
        }
        await simulate(false);
      })()`);
    }
    async function capture(tag){
      const rect=await run(`(()=>{
        const r=voiceOutputRow.getBoundingClientRect();
        return {x:Math.floor(r.x-5),y:Math.floor(r.y-4),width:Math.ceil(r.width+10),
          height:Math.ceil(r.height+8),fits:voiceOutputRow.scrollWidth<=voiceOutputRow.clientWidth+1}
      })()`);
      assert.ok(rect.fits,tag+' overflow');
      delete rect.fits;
      if(process.env.VOICE_OUTPUT_PREVIEW){
        await new Promise(r=>setTimeout(r,120));
        const image=await wc.capturePage(rect);
        fs.writeFileSync(path.join(process.env.VOICE_OUTPUT_PREVIEW,platform+'-'+tag+'.png'),image.toPNG());
      }
    }
    await load();
    // Old virtual driver is reported by status, so one-click setup is offered.
    await wait('!voicePhysicalSetup.hidden');
    assert.ok(await run("!voiceOutput.value && voiceMonitorControl.hidden && !voiceAuto.checked"));
    assert.match(await run('voiceOutputHint.textContent'),/检测到虚拟声卡/);
    assert.ok(await run("document.querySelector('#voiceOutputRow .voice-help[aria-label=\"直播输出操作说明\"]').title.includes('直播伴侣')"));
    await capture('setup');
    await run("voicePhysicalSetup.click();voicePhysicalSetup.click();true");
    await wait('voicePhysicalSetup.disabled');
    assert.equal(setupCalls,1);
    virtualDrivers=[];releaseSetup({status:'done',removed:[virtualLabel],restartRequired:platform==='win32'});
    await wait("!voicePhysicalSetup.disabled&&voiceOutputHint.textContent.includes('已卸载')");
    assert.ok(await run('!voiceRealismControl.hidden&&voiceRealism.checked'));
    // A physical output appears after the virtual cable is gone.
    await run('simulate(true)');
    await run("voiceOutput.value=outputId;voiceOutput.dispatchEvent(new Event('change'));route.pending");
    await wait('!voiceMonitorControl.hidden&&voiceOutputHint.textContent.includes("直播伴侣")');
    assert.ok(await run('voicePhysicalSetup.hidden'));
    await run("voicePlan.value='b';voicePlan.dispatchEvent(new Event('change'));route.pending");
    await wait('voiceOutputHint.textContent.includes("声卡 B")');
    await run("voicePlan.value='a';voicePlan.dispatchEvent(new Event('change'));route.pending");
    await wait('voiceOutputHint.textContent.includes("采集扬声器")');
    await run('voiceMonitor.click();route.pending');await capture('chosen');
    if(await run("outputId!=='simulated'")){
      await run(`(async()=>{
        const row=(await desktop.getVoices()).scenes.intro.rows[0];
        const b=await desktop.voiceAudio(row.clip);
        window.receipts=0;window.stopClip=VoicePlayer.playWav(b,e=>{if(e)routeErrors.push(e);receipts++},null,'quote',{clock:{},enabled:true});
      })()`);
      await wait('[...VoicePlayer.broadcasts()].some(b=>b.ctx?.sinkId===outputId)');
      await wait('[...route.targets.values()].some(r=>r.live&&r.tap&&!r.tap.audio.paused)');
      assert.ok(await run('[...route.targets.values()].every(r=>r.live||!r.node.sinkId)'));
      await run('simulate(false)');
      await wait("voiceOutputHint.textContent.includes('暂用系统默认') && [...route.targets.values()].every(r=>!r.tap&&!r.node.sinkId)");
      await wait('receipts===1');await run('stopClip();true');
      console.log(platform,'silent PCM: real sink, monitor and fallback OK');
    }else await run('simulate(false)');
    await capture('lost');
    await run('simulate(true)');
    await wait('voiceOutput.value===outputId && voiceMonitor.checked');
    errors.push(...await run('routeErrors'));
    await load();await run('simulate(true)');
    await wait('voiceOutput.value===outputId && voiceMonitor.checked');
    await run("voiceOutput.value='';voiceOutput.dispatchEvent(new Event('change'));route.pending");
    assert.ok(await run("voiceMonitorControl.hidden&&!voiceAuto.checked&&voiceGapValue.textContent==='自动'"));
    errors.push(...await run('routeErrors'));
    win.destroy();
    console.log(platform,'PASS: one-click physical setup, manual selection, unplug/replug, persistence');
  }
  assert.deepEqual(errors,[]);
  app.exit(0);
}).catch(e=>{console.error(e.stack);app.exit(1)});
