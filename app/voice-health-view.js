'use strict';
(()=>{
 const api=window.desktop?.voiceHealth,panel=document.getElementById('voiceHealthPanel');
 if(!api||!panel)return;
 const el=k=>document.getElementById('voiceHealth'+k);
 let revision=0,pending=false,timer=null,current=null,reportIdentity=null;
 panel.hidden=false;
 function elapsed(){
  const p=current?.progress;if(!p)return;
  const seconds=t=>Math.max(0,Math.floor((Date.now()-t)/1000));
  el('Elapsed').textContent='检查已用 '+seconds(p.startedAt)+' 秒 · 当前阶段 '+seconds(p.stepAt)+' 秒';
 }
 function render(s){
  const d=s.diagnostic||{phase:'idle'},busy=d.phase==='checking',r=d.result;
  current=d;
  el('Run').disabled=busy||pending;el('Run').textContent=busy?'正在检查…':'检查语音问题';
  el('Notice').textContent=busy?'正在排查语音生成故障…':d.message||'点一下，检查结束后直接显示原因和处理建议。不需要连接直播。';
  el('Progress').hidden=!busy;
  clearInterval(timer);timer=null;
  if(busy){
   const p=d.progress||{step:1,totalSteps:4,label:'准备检查',startedAt:Date.now(),stepAt:Date.now()};current={...d,progress:p};
   let suffix='';
   if(p.total>0&&Number.isFinite(p.completed)){
    const percent=Math.min(100,Math.max(0,Math.floor(p.completed/p.total*100)));el('Bar').value=percent;
    suffix=p.unit?' · '+p.completed+'/'+p.total+' '+p.unit:' · 本步骤 '+percent+'%';
   }else el('Bar').removeAttribute('value');
   el('Step').textContent='步骤 '+p.step+'/'+p.totalSteps+' · '+p.label+suffix+(p.note?'\n'+p.note:'');
   elapsed();timer=setInterval(elapsed,1000);
  }
  el('Report').hidden=!r;
  el('Copy').hidden=!d.reportText||busy;
  if(reportIdentity!==d.reportText){reportIdentity=d.reportText;el('CopyFallback').hidden=true;
   el('CopyStatus').textContent=d.reportText&&!busy?'结论不明确时，复制完整诊断信息发来继续排查。':'';}
  if(!r)return;
  el('Report').dataset.outcome=r.outcome||'inconclusive';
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
  catch{pending=false;clearInterval(timer);el('Progress').hidden=true;el('Run').disabled=false;el('Run').textContent='检查语音问题';el('Notice').textContent='检查服务未响应，本次未完成排查。请重启应用后重试。'}
 };
 el('Copy').onclick=async()=>{
  const report=current?.reportText;if(!report)return;
  try{await api.copyReport();el('CopyStatus').textContent='已复制完整诊断信息，直接粘贴发送即可。'}
  catch{el('CopyFallback').value=report;el('CopyFallback').hidden=false;el('CopyFallback').focus();el('CopyFallback').select();el('CopyStatus').textContent='自动复制未完成，报告已选中，按 Ctrl+C 复制。'}
 };
 api.onState(s=>{revision++;render(s)});
 const r=revision;api.state().then(s=>{if(revision===r)render(s)}).catch(()=>{el('Notice').textContent='检查服务未连接，请重启应用后重试。'});
})();
