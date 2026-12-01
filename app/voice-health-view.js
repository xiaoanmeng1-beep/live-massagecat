'use strict';
(()=>{
 const api=window.desktop?.voiceHealth,panel=document.getElementById('voiceHealthPanel');
 if(!api||!panel)return;
 const el=k=>document.getElementById('voiceHealth'+k);
 let revision=0,pending=false;
 panel.hidden=false;
 function render(s){
  const d=s.diagnostic||{phase:'idle'},busy=d.phase==='checking',r=d.result;
  el('Run').disabled=busy||pending;el('Run').textContent=busy?'正在检查…':'检查语音问题';
  el('Notice').textContent=d.message||'点一下，检查结束后直接显示原因和处理建议。不需要连接直播。';
  el('Report').hidden=!r;
  if(!r)return;
  el('Verdict').textContent=r.title;el('Detail').textContent=r.detail;
  for(const [id,key,label] of [['CPU','cpu','CPU'],['Memory','memory','内存']]){
   const v=r[key];el(id).dataset.state=v.state;
   el(id).textContent=label+'：'+v.title+(v.evidence?'\n'+v.evidence:'')+(v.advice?'\n建议：'+v.advice:'');
  }
  el('Advice').textContent=r.advice?'处理建议：'+r.advice:'';el('Advice').hidden=!r.advice;
 }
 el('Run').onclick=async()=>{
  if(pending)return;pending=true;revision++;
  render({diagnostic:{phase:'checking',message:'正在检查语音生成…'}});
  try{const d=await api.check();pending=false;render({diagnostic:d})}
  catch{pending=false;el('Run').disabled=false;el('Run').textContent='检查语音问题';el('Notice').textContent='检查服务未响应，请重启应用后再点一次检查。'}
 };
 api.onState(s=>{revision++;render(s)});
 const r=revision;api.state().then(s=>{if(revision===r)render(s)}).catch(()=>{el('Notice').textContent='检查服务未连接，请重启应用后重试。'});
})();
