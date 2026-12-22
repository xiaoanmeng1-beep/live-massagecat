// Optional --generate exercises the actually installed local model. No account or live connection.
'use strict';
const {app,BrowserWindow,ipcMain}=require('electron');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict');
const wav=require('../tests/voice-fixture.cjs');
const {QuoteBoard,boardVoiceLink}=require('../live-board');
const {VoiceLibrary,registerVoiceIpc}=require('../voice-library');
const root=path.resolve(__dirname,'..'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'voice-config-'));
app.setPath('userData',tmp);
app.whenReady().then(async()=>{
  const lib=new VoiceLibrary(tmp);lib.engine=path.join(root,'data/qwen3-tts');
  const manual=process.argv.includes('--base')||process.argv.includes('--generate');
  const requested=[];
  const fixture=wav(tmp,'独立测试录音'),source=process.env.TEST_REFERENCE_WAV||fixture;
  if(process.argv.includes('--base')&&!process.env.TEST_REFERENCE_WAV)throw Error('--base 请用 TEST_REFERENCE_WAV 指定本次测试的参考录音');
  if(!manual){
    lib.setReference(wav(tmp,'男声来源',4,135));
    lib.installed=()=>true;lib.warm=async()=>{};lib.ephemeral=async()=>fs.readFileSync(fixture);
  }
  lib.import(wav(tmp,'多车提醒'),'missing','MULTIPLE_CARS');
  lib.import(wav(tmp,'年份提醒'),'missing','DATE');
  if(!manual)lib.import(wav(tmp,'暖场介绍',6),'intro');
  const render=lib.ephemeral.bind(lib);
  lib.ephemeral=(req,...rest)=>{requested.push(req);return render(req,...rest)};
  const w=new BrowserWindow({show:false,width:1100,height:900,webPreferences:{preload:path.join(root,'preload.js'),backgroundThrottling:false}});
  w.webContents.setAudioMuted(true);
  const exported=path.join(tmp,'试听稿.wav');let cancelExport=true;const traces=[];
  registerVoiceIpc(ipcMain,lib,()=>w,{
    showOpenDialog:(_w,opts)=>({canceled:false,filePaths:[opts.title.includes('参考')?source:fixture]}),
    showSaveDialog:()=>({canceled:cancelExport,filePath:exported})
  },(message,detail)=>traces.push({message,detail}));
  const send=(scene,room,data)=>{w.webContents.send('voice:cue',{scene,room,...data});return true};
  const link=boardVoiceLink(()=>board,send);
  const board=new QuoteBoard({holdMs:750,prepareVoice:link.prepare,
    change:s=>w.webContents.send('live:board',s),completed:(card,_cards,held)=>link.feature(card,held),
    quote:async()=>({ok:true,prices:{good:{low:5.6079,high:7.2903}}})});
  ipcMain.on('live:board-voice',(e,p)=>{if(e.sender===w.webContents&&e.senderFrame===e.sender.mainFrame)link.receive(p)});
  for(const [,key] of fs.readFileSync(path.join(root,'preload.js'),'utf8').matchAll(/ipcRenderer\.invoke\('([^']+)'/g)){
    if(!key.startsWith('voice:'))ipcMain.handle(key,()=>key==='live:board'?board.snapshot():[]);
  }
  const wc=w.webContents,run=s=>wc.executeJavaScript(s,true);
  if(!manual)lib.commit({...lib.state,quoteTemplates:['{车系}，改稿参考价{价格}。'],quoteTemplatesRevision:'fixture-approved-v2'});
  await w.loadFile(path.join(root,'app/index.html'));
  if(!manual){
    await run(`localStorage.setItem('live-voice-rules-v2',JSON.stringify({templates:['{车系}，旧稿{价格}。'],quoteTemplatesRevision:'old'}));true`);
    await w.loadFile(path.join(root,'app/index.html'));
  }
  async function wait(expr,ms=10000){
    for(const end=Date.now()+ms;Date.now()<end;){if(await run(expr))return;await new Promise(r=>setTimeout(r,40))}
    throw Error('timeout: '+expr+' / '+await run('voiceNote.textContent'));
  }
  const rows=k=>"document.querySelector('[data-bank="+k+"] ol')";
  await wait('!voiceAuto.disabled && !voiceChannels.disabled');
  if(!manual){
    assert.deepEqual(await run(`JSON.parse(localStorage.getItem('live-voice-rules-v2')).templates`),lib.state.quoteTemplates);
    assert.equal(await run(`document.querySelector('[data-bank=quote] textarea').value`),lib.state.quoteTemplates[0]);
    await run(`localStorage.setItem('live-voice-rules-v2',JSON.stringify({templates:['{车系}，后续自己改的{价格}。'],quoteTemplatesRevision:'fixture-approved-v2'}));true`);
    await w.loadFile(path.join(root,'app/index.html'));await wait('!voiceAuto.disabled && !voiceChannels.disabled');
    assert.match(await run(`document.querySelector('[data-bank=quote] textarea').value`),/后续自己改/);
    // Playback preferences are local. Changing them must not touch auto voice,
    // the quote template or the TTS channel settings.
    assert.ok(await run("voiceContinuous.checked && !voiceGapControls.hidden && voiceGapValue.textContent==='自动' && voiceGapReset.disabled"));
    await run("voiceGap.value='0.8';voiceGap.dispatchEvent(new Event('input'));voiceContinuous.click();true");
    assert.ok(await run("!voiceContinuous.checked && voiceGapControls.hidden && !voiceAuto.checked"));
    await w.loadFile(path.join(root,'app/index.html'));await wait('!voiceAuto.disabled && !voiceChannels.disabled');
    assert.ok(await run("!voiceContinuous.checked && voiceGapControls.hidden && voiceGap.disabled"));
    await run("voiceContinuous.click();true");
    assert.ok(await run("!voiceGapControls.hidden && voiceGap.value==='0.8' && voiceGapValue.textContent==='0.8 秒' && !voiceGapReset.disabled"));
    await run(`{
      const set=Storage.prototype.setItem;
      try{Storage.prototype.setItem=()=>{throw Error('storage full')};voiceGapReset.click()}
      finally{Storage.prototype.setItem=set}
    }true`);
    assert.ok(await run("!voiceFlowHint.hidden && voiceGap.value==='0.8'"));
    await run("voiceGapReset.click();true");
    assert.ok(await run("voiceGapReset.disabled && voiceFlowHint.hidden && voiceGapValue.textContent==='自动' && !voiceAuto.checked"));
    assert.match(await run(`document.querySelector('[data-bank=quote] textarea').value`),/后续自己改/);
  }
  // Audition widgets load on visibility: enter the same category as a user would.
  await run("document.querySelector('[data-settings-tab=voice]')?.click();true");
  assert.ok(await run("voiceAuto.closest('.voice-master-row').contains(voiceChannels) && voiceChannels.value==='1'"));
  await run("voiceChannels.value='2';voiceChannels.dispatchEvent(new Event('change'));true");
  await wait("!voiceChannels.disabled && voiceChannels.value==='2' && !voiceChannelHint.hidden");
  assert.equal(lib.pool.channelStatus().max,2);
  assert.deepEqual(await run('Array.from(voiceBanks.children, el=>el.dataset.bank)'),
    ['welcome','intro','quote','reply','missing']);
  if(!manual)assert.ok(await run("document.querySelector('[data-bank=quote] textarea').closest('label').textContent.includes('自定义报价')"));
  assert.ok(await run("voiceAuto.matches('input[type=checkbox][role=switch]') && !document.querySelector('#voiceStop,#voicePolicy')"));
  await run("voicePanel.open=voiceStudio.open=true;window.confirm=()=>{throw Error('native confirmation forbidden')};window.__progress=[];desktop.onVoiceProgress(p=>__progress.push(p));true");
  await run("voiceText.value='欢迎来估车，车型和年份发在评论区。';voiceText.dispatchEvent(new Event('input'));true");
  assert.ok(await run('voiceExport.disabled && voiceImport.nextElementSibling===voiceExport'));
  if(process.argv.includes('--base')){
    await run("voiceModel.value='base';voiceModel.dispatchEvent(new Event('change'));true");
    assert.ok(await run('voiceGenerate.disabled && voiceDesignFields.hidden && !voiceBaseFields.hidden'));
    await run('voicePickReference.click();true');await wait("voiceRefSlot.querySelector('audio')!==null");
    assert.ok(await run("!voiceGenerate.disabled && voiceRefText.value===''"));
    const transcript=process.env.TEST_REFERENCE_TEXT; if(process.argv.includes('--transcript')&&!transcript)throw Error('请设置准确的 TEST_REFERENCE_TEXT');
    if(process.argv.includes('--transcript'))await run("voiceRefText.value="+JSON.stringify(transcript)+";voiceRefText.dispatchEvent(new Event('input'));true");
    assert.ok(await run('!voiceGenerate.disabled'));await run('voiceGenerate.click();true');
  }else if(process.argv.includes('--generate')){
    assert.ok(await run('!voiceGenerate.disabled'));await run('voiceGenerate.click();true');
  }else await run('voiceImport.click();true');
  await wait("!voiceDraft.hidden && !document.querySelector('[data-target=welcome]').disabled",360000);
  if(process.argv.includes('--base')){
    assert.equal(lib.state.draft.mode,process.argv.includes('--transcript')?'transcript':'audio-only');
    assert.ok(await run("__progress.some(p=>p.tokens>0)&&__progress.some(p=>p.stage==='complete')&&voiceJob.hidden"));
    const pid=lib.pool.child.pid,saved=lib.state.draft.clip,filesBefore=fs.readdirSync(lib.clips).sort();assert.deepEqual(filesBefore,[]);
    await run('voiceGenerate.click();true');await wait("!voiceJob.hidden && __progress.at(-1).stage==='generating'",120000);
    await run('voiceCancel.click();true');await wait("voiceJob.hidden&&!voiceGenerate.disabled&&voiceNote.textContent.includes('已取消')");
    assert.equal(lib.pool.child.pid,pid);assert.equal(lib.state.draft.clip,saved);assert.deepEqual(fs.readdirSync(lib.clips).sort(),filesBefore);
  }
  assert.equal(lib.state.scenes.welcome.rows.length,0);
  await run('voiceExport.click();true');await wait('!voiceExport.disabled');assert.ok(!fs.existsSync(exported));
  cancelExport=false;await run('voiceExport.click();true');await wait("voiceNote.textContent.includes('已导出')");
  assert.deepEqual(fs.readFileSync(exported),lib.audio(lib.state.draft.clip));
  await run("voiceDraftSlot.scrollIntoView();window.aud=voiceDraftSlot.querySelector('audio');true");
  await wait('aud.readyState>=2');await run('aud.play()');await wait('!aud.paused && aud.currentTime>.1');
  await run('aud.pause();window.pos=aud.currentTime;true');await wait('aud.paused');
  await run('aud.play()');await wait('!aud.paused && aud.currentTime>pos');
  await run("aud.currentTime=1;voiceDraftSlot.querySelector('button').click();true");await wait('!aud.paused && aud.currentTime<.7');
  await run("aud.pause();document.querySelector('[data-target=welcome]').click();true");
  await wait(rows('welcome')+".querySelector('audio')!==null");
  await run("window.b=document.querySelector('[data-bank=missing]');b.querySelector('details').open=true;window.filter=b.querySelector('select');window.select=k=>{filter.value=k;filter.dispatchEvent(new Event('change'))};true");
  const contents=()=>run("Array.from(b.querySelectorAll('li p'),x=>x.textContent)");
  assert.deepEqual(await contents(),['1. 多车提醒']);await run("select('DATE');true");assert.deepEqual(await contents(),['1. 年份提醒']);
  await run("window.rowAudio=b.querySelector('audio');rowAudio.scrollIntoView();true");await wait('rowAudio.readyState>=2');
  await run('rowAudio.play()');await wait('rowAudio.currentTime>.1');await run('rowAudio.pause();window.t=rowAudio.currentTime;true');
  await run('rowAudio.play()');await wait('!rowAudio.paused && rowAudio.currentTime>t');
  await run("select('NO_TRIM');true");assert.ok(await run("rowAudio.paused && !b.querySelector('audio') && b.querySelector('ol').textContent.includes('配置不匹配')"));
  const originalDraft=lib.state.draft.clip;
  await run("b.querySelector('[data-append]').click();true");await wait("b.querySelector('li audio')!==null");
  assert.equal(lib.state.scenes.missing.rows.at(-1).reason,'NO_TRIM');
  await run("b.querySelector('[data-import]').click();true");await wait("b.querySelectorAll('li audio').length===2");
  assert.equal(lib.state.scenes.missing.rows.at(-1).reason,'NO_TRIM');assert.equal(lib.state.draft.clip,originalDraft);
  await run("b.querySelector('li:last-child .voice-actions button').click();true");
  await wait("!rightFeedback.hidden && rightFeedbackMessage.textContent.includes('替换')");
  await run("rightFeedback.querySelector('[data-response=\"1\"]').click();true");
  await wait("voiceNote.textContent.includes('已替换')");assert.equal(lib.state.scenes.missing.rows.at(-1).clip,originalDraft);
  await run("b.querySelector('li:last-child .voice-actions button:last-child').click();true");
  await wait("!rightFeedback.hidden && rightFeedbackMessage.textContent.includes('删除')");
  assert.equal(lib.state.scenes.missing.rows.filter(r=>r.reason==='NO_TRIM').length,2);
  await run("rightFeedback.querySelector('[data-response=\"1\"]').click();true");await wait("b.querySelectorAll('li audio').length===1");
  assert.equal(lib.state.scenes.missing.rows.filter(r=>r.reason==='DATE').length,1);
  assert.ok(await run("voiceAuto.closest('.voice-master-row').contains(voiceQuoteTimeout) && voiceQuoteTimeout.value==='60'"));
  await run("voiceQuoteTimeout.value='0';voiceQuoteTimeout.dispatchEvent(new Event('change'));true");
  assert.ok(await run("voiceQuoteTimeout.value==='60' && !voiceTimeoutHint.hidden"));
  await run("voiceQuoteTimeout.value='22';voiceQuoteTimeout.dispatchEvent(new Event('change'));true");
  const ed="document.querySelector('[data-bank=quote] textarea')";
  if(!manual){
    const title=ed+".closest('label').querySelector('span').textContent";
    await run(ed+".value=LiveVoices.templates.join('\\n');"+ed+".dispatchEvent(new Event('change'));true");
    assert.match(await run(title),/^自动接话示例/);
    await run(ed+".value=LiveVoices.templates[0];"+ed+".dispatchEvent(new Event('change'));true");
    assert.match(await run(title),/^自定义报价/);
  }
  await run(ed+".value='{车系}，{价格}。';"+ed+".dispatchEvent(new Event('change'));true");
  await wc.reload();await wait("!voiceAuto.disabled && document.querySelector('[data-bank=missing] ol audio')!==null");
  assert.equal(await run(ed+".value"),'{车系}，{价格}。');
  assert.equal(await run('voiceQuoteTimeout.value'),'22');
  await wait("!voiceChannels.disabled && voiceChannels.value==='2'");
  await run("voiceChannels.value='1';voiceChannels.dispatchEvent(new Event('change'));true");
  await wait("!voiceChannels.disabled && voiceChannels.value==='1' && voiceChannelHint.hidden");
  assert.deepEqual(lib.pool.channelStatus(),{max:1,count:1,reason:''});
  // Leave the visible category on MULTIPLE_CARS; a DATE cue must still play the DATE recording.
  await run("voiceAuto.click();true");assert.ok(await run('voiceAuto.checked'));
  // Automatic voice playback must also continue while another settings category is visible.
  await run("document.querySelector('[data-settings-tab=live]')?.click();true");
  wc.send('live:status',{state:'connected',room:'test',process:{capture:{room:'test',phase:'listening'}}});
  const cue=(scene,data)=>wc.send('voice:cue',{scene,room:'test',...data});
  cue('missing',{viewer:'one',name:'春天里的小汽车',code:'DATE'});
  // A prefixed name and a recorded reminder share one playback slot. The
  // panel shows the recording's title; verify the actual name synthesis too.
  await wait("voicePlaying.textContent.includes('年份提醒')",30000);
  assert.match(requested.find(p=>p.scene==='missing')?.text||'',/^春天里的小(?:老板)?，$/);
  cue('admitted',{viewer:'one'});await wait("voicePlaying.textContent===''");
  let releaseSlow;const gate=new Promise(r=>{releaseSlow=r});
  if(!manual)lib.ephemeral=async p=>{assert.equal(p.quoteTimeoutSeconds,22);if(p.text.includes('朗逸'))await gate;return fs.readFileSync(fixture)};
  const add=(id,seriesName)=>board.add({id,room:'test',seriesName,car:seriesName+' 自动挡',name:'车主'+id,input:{registration:'2017-01',mileage:10}});
  const hero=name=>"boardCurrent.querySelector('.car-name').textContent.includes("+JSON.stringify(name)+")";
  add(123,'朗逸');
  if(!manual){
    add(124,'速腾');
    await wait("voicePlaying.textContent.includes('暖场介绍')");
    for(let n=0;n<80&&!traces.some(x=>x.message==='直播间介绍：开始播放');n++)await new Promise(r=>setTimeout(r,40));
    assert.ok(traces.some(x=>x.message==='直播间介绍：开始播放'));
    assert.ok(await run(hero('朗逸')));assert.deepEqual(board.staged.map(c=>c.id),[124]);
    assert.ok(traces.some(x=>x.detail?.id===124&&x.message==='直播报价语音：音频就绪'));
    releaseSlow();
    await wait("voicePlaying.textContent.includes('朗逸，五点六到七点三万。')");
    assert.ok(await run("voicePlaying.textContent.includes('车主123，')"),'当前报价读对应观众昵称');
    assert.ok(await run(hero('朗逸')));
    assert.ok(traces.some(x=>x.message==='直播间介绍：播完'));
    await wait(hero('速腾')+" && voicePlaying.textContent.includes('速腾')");
    assert.ok(await run("voicePlaying.textContent.includes('车主124，') && !voicePlaying.textContent.includes('车主123，')"),'下一笔报价不串昵称');
    assert.ok(await run("boardHistory.firstElementChild.querySelector('.car-name').textContent.includes('朗逸')"));
    for(let n=0;n<100&&!traces.some(x=>x.detail?.id===124&&x.message==='直播报价语音：播完');n++)await new Promise(r=>setTimeout(r,80));
    for(const id of [123,124])assert.deepEqual(traces.filter(x=>x.detail?.id===id).map(x=>x.message),['开始合成','音频就绪','开始播放','播完'].map(s=>'直播报价语音：'+s));
  }else{
    for(let n=0;n<600&&!traces.some(x=>x.detail?.id===123&&/播完|取消|合成失败/.test(x.message));n++)await new Promise(r=>setTimeout(r,50));
    assert.ok(traces.some(x=>x.detail?.id===123&&/播完|取消|合成失败/.test(x.message)));
  }
  await run("voiceAuto.click();true");await wait("!voiceAuto.checked && voicePlaying.textContent===''");
  assert.deepEqual(fs.readdirSync(lib.clips),[]);
  assert.deepEqual(new Set(lib.store.db.prepare('SELECT clip FROM voice_scene_audio').all().map(r=>r.clip)),
    new Set(Object.values(lib.state.scenes).flatMap(s=>s.rows.map(r=>r.clip))));
  console.log('PASS: switch, native row/draft pause-resume-seek-replay, filter/import/replace/delete, correct runtime reason independent of filter, nickname, quote, WAV export and database inventory.');
  lib.close();w.destroy();app.quit();
}).catch(err=>{console.error(err);app.exit(1)});
