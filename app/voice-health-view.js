'use strict';
(()=>{
 const api=window.desktop?.voiceHealth,panel=document.getElementById('voiceHealthPanel');
 if(!api||!panel)return;
 const el=k=>document.getElementById('voiceHealth'+k);
 const stages={queued:'排队',starting:'启动引擎',loading:'加载模型',preparing:'准备音色',generating:'生成语音编码',decoding:'波形解码','chunk-start':'分块开始','chunk-end':'分块完成','decode-allocate':'分配解码内存','decode-compute':'计算解码波形','decode-computed':'解码计算完成','decode-copy':'回传波形',finishing:'封装音频',waiting:'让出通道'};
 const kinds={warm:'自动预热',quote:'实时报价',preview:'试听',selftest:'合成自检'};
 const status={complete:'完成',running:'执行中',cancelled:'已取消',timeout:'超时','engine-error':'引擎异常','memory-error':'内存错误','audio-error':'音频异常','reference-error':'音色异常','model-error':'模型错误'};
 let state=null,revision=0;
 panel.hidden=false;
 function render(s){
  state=s;
  const h=s.hardware,c=s.check;
  el('Hardware').textContent='CPU：'+h.cpu+' · '+h.logicalCores+' 逻辑核\n内存：'+(h.totalMB/1024).toFixed(1)+' GiB\nWindows：'+h.os+'\n推理后端：CPU（不使用 GPU）\n引擎模式：'+({'compat-x64':'兼容版（本机未满足快速版所需全部指令/系统条件）','fast-avx2':'快速版 AVX2 / FMA / F16C'}[c.profile]||'待检测')+'\n声音来源：'+(s.reference?.present?'已配置 · '+(s.reference.seconds??'?')+' 秒':'未配置（生成前需选择声音来源）')+'\n温度、降频、磁盘延迟：未采集';
  el('Files').textContent='基础检查：'+({'pending':'等待检查',checking:'检查中','basic-ok':'文件大小及引擎启动检查通过',error:'发现缺失、大小异常或引擎启动失败'}[c.state]||c.state)+'\n'+c.files.map(f=>f.name+'\n  大小：'+(f.sizeOK?'符合清单':'缺失或不符')+'；SHA-256：'+({'not-checked':'尚未校验',checking:'校验中',ok:'通过',mismatch:'不一致','read-error':'读取失败'}[f.hash]||f.hash)).join('\n')+'\n模型所在磁盘可用：'+(Number.isFinite(c.freeDiskMB)?(c.freeDiskMB/1024).toFixed(1)+' GiB':'未知');
  const select=el('Task'),selected=select.value;
  select.replaceChildren(new Option('跟随正在执行的任务',''));
  for(const j of [...s.tasks].reverse())select.add(new Option(new Date(j.created).toLocaleTimeString()+' · '+kinds[j.kind]+' · '+status[j.status],j.id));
  if(s.tasks.some(j=>j.id===selected))select.value=selected;
  const active=s.tasks.filter(j=>!j.ended),j=s.tasks.find(j=>j.id===select.value)||active.find(j=>j.phase!=='queued')||active[0]||s.tasks.at(-1);
  const diagnosis=j?.diagnosis;
  el('Verdict').textContent=diagnosis?.summary||'等待真实任务，尚未判断 CPU 或内存';
  for(const [id,key,label] of [['CPU','cpu','CPU'],['Memory','memory','内存']]){
   const d=diagnosis?.[key];
   el(id).textContent=d?label+'：'+d.title+'\n\n证据：\n'+d.evidence.map(x=>'• '+x).join('\n')+'\n\n建议处理：\n'+d.actions.map((x,i)=>(i+1)+'. '+x).join('\n'):label+'：采样不足';
   el(id).dataset.state=d?.state||'unknown';
  }
  el('Badge').textContent=active.length?'· '+active.length+' 项进行中':j?'· '+status[j.status]:'· 等待任务';
  el('Result').textContent=j?[kinds[j.kind]+' · '+status[j.status],...j.findings].join('\n'):'基础检查与真实生成验收分开记录。正常预热或生成时，会自动显示阶段及资源数据。';
  el('Timeline').textContent=j?j.timeline.map(e=>'+'+((e.at-j.created)/1000).toFixed(1)+'s '+(stages[e.phase]||e.phase)+(e.chunks?' '+e.chunk+'/'+e.chunks:'')).join('\n'):'暂无记录';
  el('Scan').disabled=el('Verify').disabled=!!s.verifying;
  el('Test').disabled=s.testing||s.verifying;el('Cancel').hidden=!s.testing;
  if(s.testing||s.testMessage)el('Notice').textContent=s.testMessage;
 }
 async function call(fn,label){
  el('Notice').textContent=label;
  try{const result=await fn();if(typeof result==='string')el('Notice').textContent='已导出：'+result;else if(label==='正在校验模型文件…')el('Notice').textContent='文件校验结束，请查看 SHA-256 结果。'}
  catch(e){el('Notice').textContent=e.message}
 }
 el('Task').onchange=()=>render(state);
 el('Scan').onclick=()=>call(api.scan,'正在刷新基础检查…');
 el('Verify').onclick=()=>call(api.verify,'正在校验模型文件…');
 el('Test').onclick=()=>call(api.test,'准备合成自检…');
 el('Cancel').onclick=()=>call(api.cancel,'正在取消自检…');
 el('Export').onclick=()=>call(api.export,'请选择报告保存位置…');
 api.onState(s=>{revision++;render(s)});
 const r=revision;api.state().then(s=>{if(revision===r)render(s)}).catch(e=>{el('Notice').textContent='健康检查启动失败：'+e.message});
})();
