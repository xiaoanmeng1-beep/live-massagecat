'use strict';
(()=>{
 const api=window.desktop,row=document.getElementById('voiceComputeRow'),hint=document.getElementById('voiceComputeHint');
 if(!row||!hint||!api?.getVoiceCompute)return;
 function draw(state){
  row.hidden=!state?.supported;
  if(row.hidden)return;
  const gpu=state.devices?.[0],actual=state.actual;
  if(state.reason){hint.textContent=state.reason;return}
  if(actual&&actual.device!=='CUDA0'){hint.textContent='显卡引擎未生效';return}
  if(!gpu&&!actual){hint.textContent='正在检测显卡…';return}
  const name=gpu?.description||actual.name;
  const memory=gpu?' · '+(gpu.totalMB/1024).toFixed(1)+' GB':'';
  const fa=actual?.flashAttention;
  const status=fa===true?' · Flash Attention 已开启':fa===false?' · 显卡兼容模式':'';
  hint.textContent=name+memory+status;
 }
 let updated=false;
 api.onVoiceCompute?.(s=>{updated=true;draw(s)});
 api.getVoiceCompute().then(s=>{if(!updated)draw(s)}).catch(()=>{
  if(!updated)hint.textContent='显卡状态读取失败';
 });
})();
