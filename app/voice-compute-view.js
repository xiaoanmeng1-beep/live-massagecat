'use strict';
(()=>{
 const api=window.desktop,row=document.getElementById('voiceComputeRow'),select=document.getElementById('voiceCompute'),hint=document.getElementById('voiceComputeHint');
 if(!row||!api?.getVoiceCompute)return;
 let state=null,saving=false,events=0;
 function draw(s,error=''){
  if(s)state=s;row.hidden=!state?.supported;
  select.value=state?.mode||'cpu';select.disabled=!state||saving;
  const gpu=state?.devices?.[0],actual=state?.actual;
  hint.textContent=error||(state?.mode==='cuda'?
   (gpu?'已选择 '+gpu.description+'（'+(gpu.totalMB/1024).toFixed(1)+'GB），新任务使用显卡。':'已选择显卡模式：'+(state?.reason||'等待检测。')):
   '使用 CPU 生成；切换方式只影响新任务，不中断正在生成的语音。');
  if(!error&&actual)hint.textContent+=' 最近实际使用：'+actual.name+'（'+actual.device+'）。';
  if(!error&&state?.mode==='cpu'&&state?.reason)hint.textContent+=' '+state.reason;
 }
 api.onVoiceCompute?.(s=>{events++;draw(s)});
 const initial=events;
 api.getVoiceCompute().then(s=>{if(events===initial)draw(s)}).catch(()=>{hint.textContent='读取生成方式失败，请重启应用重试。'});
 select.onchange=async()=>{
  const mode=select.value;saving=true;select.disabled=true;hint.textContent='正在检查并保存生成方式…';
  try{const s=await api.setVoiceCompute(mode);saving=false;draw(s);window.dispatchEvent(new Event('voice-compute-changed'))}
  catch(e){saving=false;draw(state,e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''))}
 };
})();
