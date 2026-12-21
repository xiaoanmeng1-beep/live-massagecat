'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash,randomUUID}=require('node:crypto'),{execFile}=require('node:child_process');
const {verdict}=require('./voice-health-verdict');
const {validMode,isCudaMode}=require('./voice-compute');
const {inspectWav}=require('./voice-health-audio');
const {OPERATIONS,NUMBERS,sanitize,errorRecord,safeSample,execution,diagnosticReport}=require('./voice-health-report');
const manifest=require('./app/tts/windows-model.json');
const stages={queued:'排队等待',starting:'启动引擎',loading:'加载模型',preparing:'准备参考音色',generating:'生成语音编码',decoding:'波形解码',
 'chunk-start':'解码分块开始','chunk-end':'解码分块完成','decode-allocate':'分配解码内存','decode-compute':'计算解码波形','decode-computed':'解码计算完成','decode-copy':'回传解码波形',finishing:'封装 WAV',waiting:'让出通道，等待报价',cancelling:'正在取消'};
const bounded=(n,max=1e15)=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=max?n:undefined;
const plainStage=p=>({queued:'等待生成开始',starting:'启动语音引擎',loading:'加载模型',preparing:'读取声音来源',generating:'生成语音内容',decoding:'将语音转成声音','decode-allocate':'为音频分配内存','decode-compute':'计算声音波形','decode-computed':'完成波形计算','decode-copy':'回传声音数据',finishing:'整理音频',waiting:'等待生成通道'}[p]||(/decode|chunk/.test(p||'')?'生成音频':'语音生成'));
const failureStatuses=new Set(['timeout','engine-error','memory-error','gpu-error','audio-error','reference-error','model-error']);
function retainedFailure(j){
 if(!j||!failureStatuses.has(j.status)||!['warm','quote','preview'].includes(j.kind)||!Object.hasOwn(stages,j.phase)||!Number.isFinite(j.created)||!Number.isFinite(j.ended))return null;
 const out={id:typeof j.id==='string'&&/^[\w-]{1,80}$/.test(j.id)?j.id:'previous',kind:j.kind,status:j.status,phase:j.phase,created:j.created,ended:j.ended,samples:[],spans:{}};
 if(validMode(j.computeMode))out.computeMode=j.computeMode;
 if(['CPU','CUDA0'].includes(j.backend))out.backend=j.backend;
 if(typeof j.deviceName==='string')out.deviceName=sanitize(j.deviceName).slice(0,160);
 for(const k of ['phaseAt','lastHeartbeatAt','textChars','outputSeconds','chunk','chunks','pid','segment'])if(bounded(j[k])!==undefined)out[k]=j[k];
 if(Number.isInteger(j.exitCode))out.exitCode=j.exitCode;
 for(const [k,v] of Object.entries(j.spans||{}))if(Object.hasOwn(stages,k)&&bounded(v)!==undefined)out.spans[k]=v;
 for(const s of (Array.isArray(j.samples)?j.samples:[]).slice(-180)){
  if(!s||!Object.hasOwn(stages,s.phase))continue;
  const v={phase:s.phase};
  Object.assign(v,safeSample(s));
  if(v.at!==undefined)out.samples.push(v);
 }
 if(j.audio&&['missing','truncated','format','invalid-samples','empty','silent'].includes(j.audio.reason))out.audio={valid:false,reason:j.audio.reason};
 if(j.native)out.native=safeSample(j.native);
 if(j.error)out.error=errorRecord({message:j.error.message,code:j.error.code,stack:j.error.applicationStack,exitCode:j.error.exitCode});
 if(j.termination&&['execution-timeout','process-exit','spawn-error','native-error','cancelled','queue-deadline'].includes(j.termination.reason)){
  out.termination={reason:j.termination.reason,at:bounded(j.termination.at)};
  if(/^SIG[A-Z]{2,10}$/.test(j.termination.signal||''))out.termination.signal=j.termination.signal;
 }
 out.logs=(Array.isArray(j.logs)?j.logs:[]).slice(-60).filter(x=>bounded(x?.at)!==undefined).map(x=>({at:x.at,message:sanitize(x.message)}));
 out.timeline=(Array.isArray(j.timeline)?j.timeline:[]).slice(-100).filter(x=>Object.hasOwn(stages,x?.phase)&&bounded(x.at)!==undefined).map(x=>({at:x.at,phase:x.phase}));
 return out;
}
function shortReport(job,check,hardware,{limited=false,reason='',now=Date.now(),previousFailure=null}={}){
 if(previousFailure&&previousFailure.id!==job?.id&&job?.status==='complete'&&job.kind!=='warm'&&job.audio?.valid&&check.state!=='error'){
  const prior=shortReport(previousFailure,{files:[]},hardware,{now});
  return {...prior,source:'recorded-failure',title:'实际生成失败记录仍保留：'+prior.title,
   detail:'最近一次实际生成失败：'+prior.detail+' CPU／内存结论来自该次记录。本次只生成了测试音频，未复现原先故障。'};
 }
 const d=verdict(job||(!job&&check.exitCode!==undefined?{exitCode:check.exitCode}:null),hardware);
 const compact=(v,key)=>({state:v.state,title:v.state==='unknown'?'本次证据不足，尚未确定':v.title,
  evidence:v.state==='unknown'?'':(v.evidence||[]).slice(0,key==='memory'?2:1).join(' '),
  advice:['problem','suspected'].includes(v.state)?v.actions.slice(0,2).join(' '):''});
 const cpu=compact(d.cpu,'cpu'),memory=compact(d.memory,'memory'),m=d.metrics||{};
 if(cpu.state==='problem'){
  const incompatible=/指令/.test(cpu.title);cpu.title=incompatible?'指令兼容异常':'计算速度过慢';
  cpu.evidence=incompatible?'语音引擎执行了本机不支持的指令。':'计算阶段已观察 '+Math.round(m.observedComputeSeconds)+' 秒，计算线程持续高负载。';
  cpu.advice=incompatible?'重新安装匹配本机 CPU 的兼容版本。':'关闭其他高 CPU 占用程序后再检查；仍慢则检查引擎性能，再评估是否换机。';
 }else if(cpu.state==='not-observed')cpu.title='未定位到 CPU 原因，不等于生成正常';
 if(memory.state==='problem'){
  const allocation=/申请/.test(memory.title);memory.title=allocation?'申请内存失败':'内存余量不足';
  memory.evidence=allocation?'引擎或 Windows 已报告内存分配错误。':
   (Number.isFinite(m.minFreeMB)?'最低可用内存约 '+(m.minFreeMB/1024).toFixed(1)+' GB。':'')+
   (m.nearCommitLimitSeconds>=20?'系统可分配内存已接近上限。':'');
  memory.advice='关闭高内存占用程序，使用单条合成通道；检查 Windows 分页文件是否设为系统管理。';
 }else if(memory.state==='not-observed'){
  memory.title='未见容量不足，不等于生成正常';memory.evidence='最低可用内存约 '+(m.minFreeMB/1024).toFixed(1)+' GB。';
 }
 const cp=cpu.state==='problem',mp=memory.state==='problem';
 let title=cp&&mp?'CPU 和内存都有问题':cp?'发现 CPU 侧问题':mp?'发现内存问题':'本次尚未确定具体原因';
 let detail='',advice='',outcome='inconclusive';
 const files=check.files||[];
 if(files.some(f=>!f.sizeOK||['mismatch','read-error'].includes(f.hash))){
  title='模型文件缺失、损坏或读取失败';detail='语音模型文件检查未通过。';advice='重新运行完整安装包，选择原安装目录，让安装器补齐并校验模型。';
 }else if(check.engine==='failed'){
  if(!cp&&!mp)title='语音引擎启动失败';
  detail='语音引擎未通过启动检查。';advice='重新安装匹配本机 CPU 的程序版本；模型和声音来源先保留。';
 }else if(reason==='file-timeout'){
  title='模型文件读取检查耗时过长';detail='文件校验尚未完成，本次没有启动新的语音生成。';advice='检查模型所在磁盘是否繁忙、有足够空间，再点击检查。';
 }else if(job){
  const seconds=Math.max(0,((job.ended||now)-job.created)/1000);
  detail='检查位置：'+plainStage(job.phase)+'。'+(Number.isFinite(seconds)?'本次生成已用 '+seconds.toFixed(0)+' 秒。':'');
  if(job.status==='complete'){
   if(job.kind==='warm'){
    title='只完成预热，语音输出尚未验证';detail='模型预热结束不代表实际语音已生成。';
   }else if(!job.audio?.valid){
    title='没有取得有效声音，生成检查未通过';detail='仅有结束标记或文件头，尚无完整、非静音的音频证据。';outcome='failed';
   }else{
    outcome=cp||mp?'failed':'probe-only';
    if(!cp&&!mp)title='本次有音频输出，原先故障尚未复现';
    detail='本次产出 '+job.audio.seconds.toFixed(1)+' 秒非静音音频'+(Number.isFinite(seconds)?'，用时 '+seconds.toFixed(1)+' 秒':'')+'。这不代表原先故障已解决，也未验证扬声器播放。';
   }
  }else if(limited||job.status==='timeout'){
   outcome='failed';
   if(!cp&&!mp)title='未生成完成，停在「'+plainStage(job.phase)+'」';
   detail+=(limited?'检查已结束，语音尚未生成完成。':'语音生成已超时。');
   if(!cp&&!mp)advice='已记录停住的位置；本次证据尚不足以判定 CPU 或内存是原因，先不要据此更换硬件。';
  }else if(job.status==='reference-error'){
   title='声音来源未就绪';detail='当前声音来源缺失或读取失败。';advice='在语音配置里重新选择已有的声音来源，再点击检查。';
  }else if(job.status==='model-error'){
   title='模型加载失败';advice='重新运行完整安装包，选择原目录检查模型文件。';
  }else if(job.status==='audio-error'){
   title=job.audio?.reason==='silent'?'只生成了静音，生成检查未通过':'引擎没有生成有效音频';
   detail+='未取得完整、非静音的声音数据。';advice='按记录的生成阶段检查引擎和声音来源；文件检查通过不代表声音生成通过。';
  }else if(job.status==='engine-error'){
   if(!cp&&!mp)title='语音引擎异常退出';advice='重启应用后再检查；本次已记录退出位置，不凭这一项就判断硬件损坏。';
  }else if(job.status==='cancelled'){
   title='语音生成已被取消';advice='本次未完成生成，不将取消当作硬件故障。';
  }
 }
 if(check.state==='error'||cp||mp||failureStatuses.has(job?.status))outcome='failed';
 if(!job&&!reason&&check.state!=='error'){
  title='未取得语音生成结果，原因尚未定位';detail='基础检查不代表实际生成通过。';
 }
 const exec=execution(job,now);
 if(job&&job.status!=='complete'){
  if(['SLOW_FRAME_PROGRESS','LONG_NATIVE_OPERATION','NO_FRAME_PROGRESS','HEARTBEAT_LOST'].includes(exec.code)){
   if(!cp&&!mp&&['running','timeout'].includes(job.status))title=exec.title;
   detail+=' '+exec.detail;
   if(!cp&&!mp)advice='点击「复制诊断信息」发来，报告已记录具体函数、进度与资源数据，按该执行点继续排查。';
  }
  if(job.error?.message)detail+=' 错误：'+job.error.message.slice(0,260);
 }
 if(reason==='recorded-failure'){
  title=(job?.kind==='warm'?'已确认上次预热失败：':'已确认上次生成失败：')+title;
  detail='以下阶段和资源数据来自上次失败，未重新启动合成。'+detail;
 }
 if(job?.status==='gpu-error'){
  title='显卡模式生成失败';detail=job.error?.message||'显卡引擎返回异常，详见诊断信息。';
  advice='先关闭占显存程序、使用单条通道复测，并检查兼容的 NVIDIA 驱动；本次未自动切回 CPU。';outcome='failed';
 }
 if(check.requestedBackend==='CUDA0'&&check.engine==='failed'&&!job){
  title='显卡引擎检查失败';detail=check.error?.message||'显卡检测未通过。';
  advice='检查 NVIDIA 显卡、兼容驱动和完整更新包。需要继续使用 CPU 时，请手动切换生成方式。';outcome='failed';
 }
 return {title,detail,cpu,memory,advice,outcome,execution:exec,...(reason==='recorded-failure'?{source:'recorded-failure',failureAt:job?.ended}:{})};
}
function errorKind(e){
 const s=String(e?.message||e||'');
 if(e?.cancelled||s==='已取消')return 'cancelled';
 if(/超时|timeout/i.test(s))return 'timeout';
 if(/CUDA|cuBLAS|显卡|显存/i.test(s))return 'gpu-error';
 if(/内存|alloc|out of memory|bad_alloc|OOM/i.test(s))return 'memory-error';
 if(/未安装|model.*(load|open)|gguf/i.test(s))return 'model-error';
 if(/参考|WAV|音色/.test(s))return 'reference-error';
 if(/静音|音频异常|未生成声音|未返回有效|拖长/.test(s))return 'audio-error';
 return 'engine-error';
}
function findings(job,hardware={}){
 if(!job)return ['尚未采到真实生成任务；文件检查通过不等于已生成声音。'];
 const out=[],duration=(job.ended||Date.now())-job.created;
 const current=stages[job.phase]||job.phase;
 if(!job.ended&&job.phase!=='queued'&&Date.now()-(job.lastHeartbeatAt||job.phaseAt)>10000)out.push('超过 10 秒未收到引擎资源心跳；进程是否等待、停滞需结合退出码和线程栈，暂未定因。');
 if(!job.ended)out.push('正在'+current+'；本阶段已用 '+Math.round((Date.now()-job.phaseAt)/1000)+' 秒。');
 if(job.chunks)out.push('波形解码分块：'+job.chunk+'/'+job.chunks+'；最近事件：'+current+'。');
 if(job.status==='complete')out.push(job.kind==='warm'?'预热任务已完成（不是试听/报价播放验收）。':'引擎已返回 WAV；总耗时 '+(duration/1000).toFixed(1)+' 秒（不代表扬声器已播放）。');
 if(job.status==='timeout')out.push('已确认：任务被时限终止；终止前阶段为「'+current+'」，不是模型文件下载失败。');
 if(job.status==='cancelled')out.push('任务已取消，未记为模型故障。');
 if(job.status==='memory-error')out.push('已确认：引擎报告内存分配相关错误；需结合可用内存判断。');
 if(job.status==='audio-error')out.push('已确认：生成结果未通过音频检查（静音、异常或缺少有效音频）。');
 if(job.status==='model-error')out.push('模型读取失败或当前模型未安装；请运行文件检查。');
 if(job.status==='reference-error')out.push('已确认：参考音频处理失败，请检查当前声音来源。');
 if(job.status==='engine-error')out.push('引擎异常结束；此记录尚未确定根因。');
 if(job.exitCode!==undefined){
  const code=job.exitCode>>>0;
  out.push('进程退出码：0x'+code.toString(16).padStart(8,'0'));
  if(code===0xc000001d)out.push('已确认：CPU 指令执行异常；检查引擎选择与指令集兼容性。');
  if(code===0xc0000017)out.push('已确认：Windows 返回内存不足。');
 }
 const spans=job.spans||{},slow=Object.entries(spans).sort((a,b)=>b[1]-a[1])[0];
 if(slow)out.push('已记录的主要耗时阶段：'+(stages[slow[0]]||slow[0])+' '+(slow[1]/1000).toFixed(1)+' 秒。');
 const all=job.samples||[],last=all.at(-1),samples=all.filter(x=>x.pid===last?.pid&&(x.segment||0)===(last?.segment||0)),first=samples[0];
 if(last){
  out.push('最近资源：引擎占用 '+(last.rssMB??'?')+' MiB；系统可用 '+(last.freeMB??'?')+' MiB。');
  if(last.threads)out.push('引擎计算线程数：'+last.threads+'；逻辑核数不等于全部可用算力。');
  if(first&&last.systemTotalMs>first.systemTotalMs){
   const pct=100*(last.systemBusyMs-first.systemBusyMs)/(last.systemTotalMs-first.systemTotalMs);
   out.push('观察段整机 CPU 约 '+pct.toFixed(0)+'%。');

  }
  if(first&&last.at>first.at&&last.cpuMs>=first.cpuMs){
   const cores=(last.cpuMs-first.cpuMs)/(last.at-first.at);
   out.push('观察段引擎平均使用约 '+cores.toFixed(2)+' 个逻辑核；本机 '+(hardware.logicalCores||'?')+' 逻辑核。');

   if(!isCudaMode(job.computeMode)&&cores<.05&&duration>60000)out.push('疑似等待或停滞：进程 CPU 增量较小；还需线程栈确认，未直接判为死锁。');
  }

 }
 out.push('磁盘瓶颈：未测得磁盘延迟/队列证据，暂未定因。'+(isCudaMode(job.computeMode)?
  'GPU：请求显卡模式；实际设备 '+(job.backend||'尚未确认')+'。低 CPU 占用不等于显卡卡住。':'GPU：此任务使用 CPU 模式，显卡未参与推理。'));
 return out;
}
class VoiceHealth{
 constructor(lib,{platform=process.platform,now=Date.now,save=true,probe=execFile,pause=ms=>new Promise(r=>setTimeout(r,ms)),diagnosticMs=120000,observationMs=90000}={}){
  Object.assign(this,{lib,platform,now,save,probe,pause,diagnosticMs,observationMs});
  this.hardware={cpu:os.cpus()[0]?.model||'未知',logicalCores:os.cpus().length,totalMB:Math.round(os.totalmem()/1048576),os:os.release(),backend:'CPU'};
  this.tasks=[];this.secrets=new Map();this.check={state:'pending',files:[]};this.testing=false;this.closed=false;
  this.diagnostic={phase:'idle',message:'',result:null};
  this.file=path.join(path.dirname(lib.engine),'voice-health.json');
  this.lastFailure=null;
  if(save)try{
   if(fs.statSync(this.file).size<=16*1024*1024){
    const old=JSON.parse(fs.readFileSync(this.file,'utf8'));
    this.lastFailure=retainedFailure(old.lastFailure)||(Array.isArray(old.tasks)?old.tasks.slice(-24).reverse().map(retainedFailure).find(Boolean):null)||null;
   }
  }catch{}
  this.timer=setInterval(()=>{if(this.diagnostic.phase==='checking'||this.tasks.some(j=>!j.ended))this.emit()},1000);this.timer.unref();
 }
 progress(step,label,extra={}){
  if(this.diagnostic.phase!=='checking')return;
  const old=this.diagnostic.progress;
  this.diagnostic.progress={step,totalSteps:4,label,startedAt:this.diagnostic.startedAt,stepAt:old?.label===label?old.stepAt:this.now(),...extra};
  this.diagnostic.message=step+'/4 · '+label;this.emit();
 }
 emit(){if(this.closed)return;try{this.onChange?.(this.snapshot())}catch{}this.scheduleSave()}
 scheduleSave(){
  if(!this.save||this.saveTimer)return;
  this.saveTimer=setTimeout(()=>{this.saveTimer=null;this.persist()},2000);this.saveTimer.unref();
 }
 persist(){
  if(!this.save)return;
  // Requests and audio are excluded; bounded error evidence is sanitized first.
  const data=JSON.stringify(this.snapshot(),null,2);
  try{fs.writeFileSync(this.file+'.tmp',data);fs.renameSync(this.file+'.tmp',this.file)}catch{this.saveError=true}
 }
 task(id){return this.tasks.find(j=>j.id===id)}
 queued(req){
  if(this.task(req.id))return;
  const at=this.now();
  this.secrets.set(req.id,[req.text,req.refText,this.lib.reference?.refText,req.refId,req.refDb,this.lib.engine].filter(x=>typeof x==='string'&&x));
  this.tasks.push({id:req.id,kind:req.healthTest?'selftest':req.warm?'warm':Number.isFinite(req.deadline)?'quote':'preview',
   computeMode:validMode(req.computeMode)?req.computeMode:'cpu',
   textChars:req.warm?3:typeof req.text==='string'?Array.from(req.text).length:null,phase:'queued',created:at,phaseAt:at,status:'running',timeline:[],samples:[],logs:[],spans:{}});
  // Keep every active task; bound completed history and total by the existing queue size.
  while(this.tasks.length>24){const i=this.tasks.findIndex(j=>j.ended);if(i<0)break;this.tasks.splice(i,1)}
  this.emit();
 }
 phase(id,phase,extra={}){
  const j=this.task(id);if(!j||j.ended||!Object.hasOwn(stages,phase))return;
  const at=this.now();
  if(j.phase!==phase){j.spans[j.phase]=(j.spans[j.phase]||0)+at-j.phaseAt;j.phase=phase;j.phaseAt=at}
  if(phase==='starting'&&bounded(extra.pid)!==undefined){j.segment=(j.segment||0)+1;delete j.native;}
  const entry={at,phase};
  for(const k of ['chunk','chunks','pid','tokens']){const v=bounded(extra[k]);if(v!==undefined){j[k]=v;entry[k]=v}}
  j.timeline.push(entry);if(j.timeline.length>300)j.timeline.shift();
  this.emit();
 }
 backend(id,info){
  const j=this.task(id);if(!j||j.ended||!['CPU','CUDA0'].includes(info?.device))return;
  j.backend=info.device;j.deviceName=sanitize(info.name).slice(0,160);this.hardware.backend=info.device;this.emit();
 }
 telemetry(id,h){
  const j=this.task(id);if(!j||j.ended||!h||typeof h!=='object')return;
  if(Object.hasOwn(stages,h.phase))this.phase(id,h.phase,h);
  j.lastHeartbeatAt=this.now();
  const sample={at:this.now(),pid:j.pid,phase:j.phase,segment:j.segment||0};
  for(const k of NUMBERS){const n=bounded(h[k]);if(n!==undefined)sample[k]=n}
  if(Object.hasOwn(OPERATIONS,h.operation))sample.operation=h.operation;
  if(sample.diagnosticVersion===1)j.native=sample;
  // Fast token/phase events don't inflate sample memory; keep up to 6 min at 2s.
  if(sample.cpuMs!==undefined&&(!j.samples.length||sample.at-j.samples.at(-1).at>=1500)){
   j.samples.push(sample);if(j.samples.length>180)j.samples.shift();
  }
  this.emit();
 }
 nativeLog(id,line){
  const j=this.task(id);if(!j||j.ended)return;
  // Per-frame instrumentation already has structured counters; keep errors and
  // upstream load/performance context rather than filling the ring with frames.
  if(/^\[VoiceHealth\] (op|frame) /.test(line))return;
  const message=sanitize(line,this.secrets.get(id));if(!message.trim())return;
  j.logs.push({at:this.now(),message});if(j.logs.length>60)j.logs.shift();
 }
 terminating(id,reason,signal){
  const j=this.task(id);if(!j||j.ended)return;
  j.termination={reason,at:this.now(),...(signal?{signal}:{})};
  // Preserve the last received native sample before the watchdog terminates it.
  this.emit();this.persist();
 }
 finish(id,err,meta={}){
  const j=this.task(id);if(!j||j.ended)return;
  const at=this.now();j.spans[j.phase]=(j.spans[j.phase]||0)+at-j.phaseAt;j.ended=at;
  j.status=err?errorKind(err):'complete';
  if(isCudaMode(j.computeMode)&&j.status==='memory-error')j.status='gpu-error';
  if(err)j.error=errorRecord(err,this.secrets.get(id));
  this.secrets.delete(id);
  if(j.kind!=='warm'&&!err){
   j.audio=inspectWav(meta.bytes);
   if(j.audio.seconds>0)j.outputSeconds=j.audio.seconds;
   if(!j.audio.valid)j.status='audio-error';
  }
  if(Number.isInteger(meta.exitCode))j.exitCode=meta.exitCode;
  if(meta.timedOut)j.status='timeout';
  const failed=retainedFailure(j);
  if(failed&&(failed.kind!=='warm'||!this.lastFailure||this.lastFailure.kind==='warm'))this.lastFailure=failed;
  this.emit();
 }
 snapshot(){
  return {version:require('./package.json').version,at:this.now(),supported:this.platform==='win32',hardware:this.hardware,
   reference:{present:!!this.lib.reference,seconds:bounded(this.lib.reference?.seconds),hasTranscript:!!this.lib.reference?.refText},check:this.check,testing:this.testing,verifying:!!this.verifying,testMessage:this.testMessage||'',saveError:!!this.saveError,
   diagnostic:this.diagnostic,lastFailure:this.lastFailure,tasks:this.tasks.map(j=>({...j,findings:findings(j,this.hardware),diagnosis:verdict(j,this.hardware)}))};
 }
 async scan(internal=false){
  if(this.verifying&&!internal)return;
  if(this.scanning)return this.scanning;
  if(this.platform!=='win32'){this.check={state:'unsupported',files:[]};this.emit();return}
  this.scanning=this.inspect().finally(()=>{this.scanning=null});return this.scanning;
 }
 async inspect(){
  this.check={state:'checking',files:[],profile:'unknown',engine:'pending'};this.emit();
  for(const f of manifest.files){
   try{const s=await fs.promises.stat(path.join(this.lib.engine,f.name));this.check.files.push({name:f.name,size:s.size,expected:f.size,sizeOK:s.size===f.size,hash:'not-checked'})}
   catch(e){this.check.files.push({name:f.name,sizeOK:false,hash:'not-checked',error:errorRecord(e,[this.lib.engine])})}
  }
  const run=args=>new Promise(resolve=>this.probe(this.lib.windowsWorker(),args,{windowsHide:true,timeout:10000,maxBuffer:8192},(err,out,stderr)=>resolve({err,out:String(out||'').trim(),stderr:sanitize(stderr,[this.lib.engine])})));
  const mode=this.lib.compute?.mode||'cpu',args=this.lib.compute?.args(mode)||[];
  this.check.requestedBackend=isCudaMode(mode)?'CUDA0':'CPU';
  const p=await run(['--cpu-profile']);
  if(!p.err&&['compat-x64','fast-avx2'].includes(p.out))this.check.profile=p.out;
  const v=await run([...args,'--version']);this.check.engine=v.err?'failed':'started';
  if(!v.err)this.check.engineVersion=sanitize(v.out).slice(0,100);
  if(v.err)this.check.error=errorRecord(v.err,[this.lib.engine]);
  if(v.stderr)this.check.stderr=v.stderr;
  if(v.err&&Number.isInteger(v.err.code))this.check.exitCode=v.err.code;
  try{const d=await fs.promises.statfs(this.lib.engine);this.check.freeDiskMB=Math.round(d.bavail*d.bsize/1048576)}catch{this.check.freeDiskMB=null}
  let gpuOK=true;
  if(isCudaMode(mode)){
   const gpu=await this.lib.compute.inspect();gpuOK=gpu.available;
   if(!gpuOK){this.check.engine='failed';this.check.error=errorRecord(Error(gpu.reason));}
   this.check.gpu=gpu.devices;
  }
  this.check.state=this.check.files.every(f=>f.sizeOK)&&!v.err&&gpuOK?'basic-ok':'error';this.emit();
 }
 async verify({yieldWhenBusy=false,deadline=Infinity}={}){
  if(this.verifying)return;
  if(this.lib.pool.active||this.lib.pool.queue.length){if(yieldWhenBusy)return 'busy';throw Error('当前有语音任务；先查看自动记录，空闲时再做完整文件校验。')}
  this.verifying=true;
  try{
   await this.scan(true);
   const total=this.check.files.reduce((n,f)=>n+(f.sizeOK?f.size||f.expected||0:0),0);let completed=0,lastProgress=0;
   for(const f of this.check.files){
    if(!f.sizeOK)continue;
    f.hash='checking';this.emit();
    const h=createHash('sha256');
    if(this.now()>=deadline){f.hash='not-checked';return 'timed-out'}
    const signal=Number.isFinite(deadline)?AbortSignal.timeout(Math.max(1,deadline-this.now())):undefined;
    try{for await(const b of fs.createReadStream(path.join(this.lib.engine,f.name),{signal})){
      if(this.closed)return;
      if(yieldWhenBusy&&(this.lib.pool.active||this.lib.pool.queue.length)){f.hash='not-checked';return 'busy'}
      if(this.now()>=deadline){f.hash='not-checked';return 'timed-out'}
      h.update(b);completed+=b.length;
      if(this.now()-lastProgress>=200||completed===total){lastProgress=this.now();this.progress(2,'校验模型文件',{completed,total})}
     }
     f.hash=h.digest('hex')===manifest.files.find(x=>x.name===f.name).sha256?'ok':'mismatch';
    }catch(e){if(e.name==='AbortError'){f.hash='not-checked';return 'timed-out'}f.hash='read-error';f.error=errorRecord(e,[this.lib.engine])}
    if(f.hash!=='ok')this.check.state='error';
    this.emit();
   }
  }finally{this.verifying=false;this.emit()}
  return 'complete';
 }
 diagnose(){
  if(this.diagnosing)return this.diagnosing;
  this.diagnostic={phase:'checking',message:'正在检查语音模型和生成过程…',result:null,startedAt:this.now()};this.progress(1,'检查环境与失败记录');
  this.diagnosing=this.runDiagnosis().finally(()=>{this.diagnosing=null});return this.diagnosing;
 }
 async runDiagnosis(){
  const deadline=this.now()+this.diagnosticMs;let job=null,ownId=null,limited=false,reason='',modelVerified=false;
  const observe=async(id,done=()=>false)=>{
   const until=Math.min(deadline,this.now()+this.observationMs);
   while(!this.closed&&!done()){
    const j=this.task(id);if(j?.ended)break;
    if(this.now()>=until){limited=true;break}
    const chunks=j?.chunks||0,complete=j?.phase==='chunk-end'?j.chunk:Math.max(0,(j?.chunk||1)-1),n=j?.native;
    const progressNote=n?.diagnosticVersion===1?('执行：'+(OPERATIONS[n.operation]||plainStage(j.phase))+(Number.isFinite(n.frames)?' · 已生成 '+n.frames+' 帧 · '+Math.round((n.frameAgeMs||0)/1000)+' 秒未新增帧':'')):'';
    this.progress(3,'检查生成：'+plainStage(j?.phase),{stepAt:j?.phaseAt||this.now(),note:progressNote,...(chunks?{completed:complete,total:chunks,unit:'段'}:{})});
    await this.pause(Math.min(1000,until-this.now()));
   }
   // Freeze before cancelling our probe; cancellation is not the cause of a slow decoder.
   return this.task(id)?structuredClone(this.task(id)):null;
  };
  try{
   if(this.platform!=='win32')throw Error('本版自检面向 Windows');
   await this.scan();
   // Analyse the six-minute failure already captured, instead of starting another
   // short task and using its unrelated success/failure to overwrite that evidence.
   if(this.lastFailure&&(this.lastFailure.computeMode||'cpu')===(this.lib.compute?.mode||'cpu')&&!this.lib.pool.active&&!this.lib.pool.queue.length){
    job=structuredClone(this.lastFailure);
    this.progress(2,'核对模型与上次失败记录');
    const verified=await this.verify({yieldWhenBusy:true,deadline});
    modelVerified=verified==='complete';
    if(verified==='timed-out')reason='file-timeout';
    else if(verified!=='busy'&&(job.native?.diagnosticVersion===1||['memory-error','model-error','reference-error'].includes(job.status)||(job.exitCode>>>0)===0xc000001d)){reason='recorded-failure';this.progress(3,'分析上次失败：'+plainStage(job.phase))}
    // Upgraded apps retain the original failure, but an old resource-only report
    // must not permanently prevent collecting new native evidence with one probe.
    else if(verified!=='busy')this.progress(3,'保留旧失败，补采具体执行步骤');
   }
   while(!reason&&this.check.state!=='error'&&!this.closed){
    const busy=this.lib.pool.active||this.lib.pool.queue[0];
    if(busy){
     // Startup preheat is real work even with no live connection. Observe it,
     // never cancel it, spawn a second model, or ask the user to select a task.
     job=await observe(busy.req.id);
     if(limited||job?.status!=='complete'||job.kind!=='warm')break;
     if(this.now()>=deadline){limited=true;break}
     continue;
    }
    this.progress(2,'校验模型文件');
    const verified=modelVerified?'complete':await this.verify({yieldWhenBusy:true,deadline});
    modelVerified=verified==='complete';
    if(verified==='busy')continue;
    if(verified==='timed-out'){reason='file-timeout';break}
    if(this.check.state==='error'||this.closed)break;
    if(this.now()>=deadline){reason='file-timeout';break}
    // Recheck after file I/O; a real quote may have arrived while hashing.
    if(this.lib.pool.active||this.lib.pool.queue.length)continue;
    const opts=this.lib.options({engine:'base'});ownId=randomUUID();
    let outcome;
    const pending=Promise.resolve(this.lib.pool.run({...opts,id:ownId,healthTest:true,text:'这台车，四万八。',seed:42,clean:true},3))
     .then(bytes=>{outcome={bytes}},err=>{outcome={err}});
    job=await observe(ownId,()=>!!outcome);await Promise.resolve();
    if(outcome){
     this.progress(4,'验证声音数据与分析失败原因');
     if(outcome.err){
      job=job||{created:this.now(),phase:'starting',samples:[]};job.status=errorKind(outcome.err);job.error=job.error||errorRecord(outcome.err,[this.lib.engine,this.lib.reference?.refText]);
      if(Number.isInteger(outcome.err.exitCode))job.exitCode=outcome.err.exitCode;
     }else{
      const audio=inspectWav(outcome.bytes);
      job={...(job||{kind:'selftest',created:this.now(),ended:this.now(),phase:'finishing',samples:[]}),audio,status:audio.valid?'complete':'audio-error'};
      if(audio.seconds>0)job.outputSeconds=audio.seconds;
     }
    }else{
     limited=true;this.lib.pool.cancel(ownId);
     // Only the dedicated check is cancelled. Existing preheat/quotes keep running.
     await Promise.race([pending,this.pause(5000)]);
    }
    break;
   }
  }catch(e){job={...(job||{created:this.now(),phase:'starting',samples:[]}),status:errorKind(e),error:errorRecord(e,[this.lib.engine,this.lib.reference?.refText])};if(Number.isInteger(e.exitCode))job.exitCode=e.exitCode}
  finally{
   if(ownId&&this.task(ownId)&&!this.task(ownId).ended)this.lib.pool.cancel(ownId);
   this.progress(4,'汇总检查结果');
   const result=shortReport(job,this.check,this.hardware,{limited,reason,now:this.now(),previousFailure:this.lastFailure});
   const reportText=diagnosticReport({version:require('./package.json').version,hardware:this.hardware,reference:this.lib.reference,check:this.check,job,previousFailure:this.lastFailure,result,now:this.now(),limited,reason});
   this.diagnostic={...this.diagnostic,phase:'done',message:'检查结束，诊断信息已整理，可直接复制发送',result,reportText,endedAt:this.now()};this.emit();this.persist();
  }
  return this.diagnostic;
 }
 async test(){
  if(this.testing)return;
  if(this.verifying)throw Error('正在校验模型文件，请等待校验结束。');
  if(this.platform!=='win32')throw Error('本版深度自检面向 Windows 语音引擎。');
  if(this.lib.pool.active||this.lib.pool.queue.length)throw Error('现有语音任务正在运行，已自动采集它的卡点；空闲后可做独立自检。');
  this.testing=true;this.testMessage='开始两次同句合成；沿用现有通道，不播放、不入库。';this.emit();
  try{
   const opts=this.lib.options({engine:'base'});
   for(let n=1;n<=2;n++){
    if(this.stopTest)break;
    this.testId=randomUUID();this.testMessage='第 '+n+'/2 次合成（可能复用已预热模型；沿用 6 分钟执行上限）';this.emit();
    const b=await this.lib.pool.run({...opts,id:this.testId,healthTest:true,text:'这台车，四万八。',seed:42,clean:true},3);
    if(!b||b.length<=44||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE')throw Error('引擎未返回有效音频');
   }
   this.testMessage=this.stopTest?'已取消自检':'两次合成均返回 WAV；请结合任务耗时判断是否适合直播。';
  }catch(e){this.testMessage=this.stopTest?'已取消自检':'自检未完成：'+({'timeout':'执行超时','cancelled':'任务已取消','model-error':'模型未就绪或读取失败','reference-error':'参考音频问题','audio-error':'音频校验失败','memory-error':'内存分配错误'}[errorKind(e)]||'引擎异常，请查看任务记录。')}
  finally{this.testId=null;this.stopTest=false;this.testing=false;this.emit()}
 }
 cancelTest(){if(!this.testing)return;this.stopTest=true;if(this.testId)this.lib.pool.cancel(this.testId)}
 close(){this.closed=true;clearInterval(this.timer);clearTimeout(this.saveTimer);this.persist()}
}
module.exports={VoiceHealth,findings,errorKind,stages,shortReport,retainedFailure};
