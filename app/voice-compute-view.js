'use strict';
(()=>{
 const api=window.desktop,byId=id=>document.getElementById(id);
 const row=byId('voiceComputeRow'),hint=byId('voiceComputeHint'),engine=byId('voiceGpuEngine');
 const test=byId('voiceSpeedTest'),cancel=byId('voiceSpeedCancel'),status=byId('voiceSpeedStatus');
 const results=byId('voiceSpeedResults'),summary=byId('voiceSpeedSummary'),copy=byId('voiceSpeedCopy'),report=byId('voiceSpeedReport');
 if(!row||!hint||!engine||!api?.getVoiceCompute)return;
 const last=new Map();
 let current,testing=false,switching=false,cancelling=false;
 function message(text=''){status.textContent=text;status.hidden=!text}
 function controls(){
  const busy=switching||testing||!current?.supported;
  engine.disabled=busy;test.disabled=busy;cancel.hidden=!testing;
  cancel.disabled=cancelling;copy.disabled=busy;
 }
 function draw(state){
  current=state;
  row.hidden=!state?.supported;
  controls();
  if(row.hidden)return;
  if(!switching)engine.value=state.engine==='legacy'?'legacy':'optimized';
  const gpu=state.devices?.[0],actual=state.actual;
  if(state.reason){hint.textContent=state.reason;return}
  if(actual&&actual.device!=='CUDA0'){hint.textContent='显卡引擎未生效';return}
  if(!gpu&&!actual){hint.textContent='正在检测显卡…';return}
  const name=gpu?.description||actual.name;
  const memory=gpu?' · '+(gpu.totalMB/1024).toFixed(1)+' GB':'';
  const fa=actual?.flashAttention;
  const label=fa===true?' · Flash Attention 已开启':fa===false?' · 显卡兼容模式':'';
  hint.textContent=name+memory+label;
 }
 function show(result){
  if(['E_BUSY','E_CANCEL','E_LIVE'].includes(result.code)){message(result.summary);return}
  message();
  last.set(result.engine,result);
  const values=Array.from(last.values());
  summary.textContent=values.map(r=>(r.engine==='legacy'?'旧版':'新版')+' '+r.summary).join('\n');
  report.value=values.map(r=>r.text).join('\n\n');
  results.hidden=false;
 }
 engine.onchange=async()=>{
  if(switching||testing)return;
  switching=true;controls();message('正在切换显卡引擎…');
  let changed=false;
  try{
   const state=await api.selectVoiceGpuEngine(engine.value);
   changed=state.supported;current=state;message();
  }catch(e){message(String(e.message||'切换失败').replace(/^Error invoking remote method .*?: Error: /,'').slice(0,120))}
  finally{switching=false;draw(current)}
  if(changed)window.dispatchEvent(new Event('voice-gpu-switched'));
 };
 api.onVoiceSpeedProgress?.(s=>{
  if(testing&&!cancelling)message((s.attempt>1?'第 '+s.attempt+' 次 · ':'')+s.phase+' · '+s.seconds+' 秒');
 });
 test.onclick=window.ButtonLoading.wrap(async()=>{
  if(testing||switching)return;
  testing=true;cancelling=false;controls();message('正在准备男声测速…');
  try{show(await api.testVoiceSpeed())}
  catch{message('[E_IPC] 测速服务连接失败，请重启应用后再试')}
  finally{testing=false;cancelling=false;controls()}
 });
 cancel.onclick=window.ButtonLoading.wrap(async()=>{
  if(!testing||cancelling)return;
  cancelling=true;controls();message('正在取消…');
  try{await api.cancelVoiceSpeed()}
  catch{if(testing){cancelling=false;controls();message('取消失败，请重试')}}
 });
 copy.onclick=window.ButtonLoading.wrap(async()=>{
  try{await navigator.clipboard.writeText(report.value)}
  catch{
   report.closest('details').open=true;report.focus();report.select();
   try{if(!document.execCommand('copy'))throw Error()}
   catch{message('明细已选中，按 Ctrl+C 复制');return}
  }
  message(last.size>1?'已复制两份诊断':'已复制诊断');
 });
 api.onVoiceCompute?.(s=>draw(s));
 api.getVoiceCompute().then(s=>{if(!current)draw(s)}).catch(()=>{
  if(!current)hint.textContent='显卡状态读取失败';
 });
})();
