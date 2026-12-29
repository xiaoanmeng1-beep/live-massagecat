'use strict';
// Windows-only. Real preview timing never schedules an additional synthesis.
// No export of task objects, recordings, transcripts, logs or local paths.
const {execFile}=require('node:child_process');
const path=require('node:path'),fs=require('node:fs');
const {inspectWav}=require('./voice-health-audio');
const version=require('./package.json').version;
const TEST_LINE='食咪个，这次坚持挺久的，相比之前，现在效果好多了';
const labels=Object.freeze({
 OK:'本次合成不到 3 秒',Q:'主要在等生成通道',S:'主要在启动引擎',L:'主要在加载模型',R:'主要在准备声源',
 G:'主要在语音合成阶段',G0:'主要在处理输入和参考内容',G1:'主要在逐帧计算主模型',G2:'主要在预测语音编码',
 G3:'主要在构建预测计算图',W:'主要在把编码转成音频',C:'主要在检查音色',P:'主要在音频后处理',
 SAVE:'主要在保存试听稿',WARM:'主要在等预热',
 RETRY:'换种子重做过，已合成',OTHER:'耗时分散或阶段证据不足',
 E_BUSY:'有语音在处理，请稍后再测',E_LIVE:'请断开直播后再测',E_MODEL:'语音模型未就绪',
 E_SOURCE:'参考录音缺失或已更换',E_DLL:'显卡引擎或依赖加载失败',E_GPU:'显卡初始化或计算失败',
 E_TEXT:'请检查目标话术和参考原话',
 E_OOM:'内存或显存分配失败',E_DEVICE:'未确认实际使用 CUDA',E_LOOP:'检测到拖音或重复声码',
 E_TIMBRE:'音色检查未通过',E_SILENT:'未生成清晰人声',E_AUDIO:'音频异常',E_CHECK:'音色检查中断',
 E_TIMEOUT:'任务超时',E_CANCEL:'已取消',E_EXIT:'引擎异常退出',E_ENGINE:'语音生成失败',
 E_CHANGED:'测试期间声源或引擎发生变化',E_TRACE:'合成完成，但缺少计时数据'
});
function errorCode(err){
 const msg=String(err?.message||err||'');
 if(err?.cancelled)return 'E_CANCEL';
 if(/超时|time.?out/i.test(msg))return 'E_TIMEOUT';
 if(/out of memory|\bOOM\b|bad_alloc|内存不足|显存不足|分配失败|cudaErrorMemoryAllocation|CUBLAS_STATUS_ALLOC_FAILED/i.test(msg))return 'E_OOM';
 if(/loading CUDA engine|\.dll|tc_voice_main|显卡.*文件缺失|ENOENT/i.test(msg)||err?.exitCode===3||err?.exitCode===4)return 'E_DLL';
 if(/非 CUDA|未确认.*CUDA/i.test(msg))return 'E_DEVICE';
 if(/CUDA|cuBLAS|显卡|驱动/i.test(msg))return 'E_GPU';
 if(/拖长|哼鸣|重复声码/.test(msg))return 'E_LOOP';
 if(/静音|无声|人声|未生成声音/.test(msg))return 'E_SILENT';
 if(/音色检查意外/.test(msg))return 'E_CHECK';
 if(/音色偏离|起调|音高/.test(msg))return 'E_TIMBRE';
 if(/音频异常|录音格式|过载|有效音频/.test(msg))return 'E_AUDIO';
 if(/目标话术|可朗读|参考原话/.test(msg))return 'E_TEXT';
 if(/参考|音色|声源/.test(msg))return 'E_SOURCE';
 if(/未安装|模型.*缺失|gguf/i.test(msg))return 'E_MODEL';
 if(/退出/.test(msg)||Number.isInteger(err?.exitCode))return 'E_EXIT';
 return 'E_ENGINE';
}
const num=x=>Number.isFinite(x)&&x>=0?Math.round(x):0;
const val=x=>Number.isFinite(x)&&x>=0?Math.round(x):'未知';
const stage=s=>({queued:'排队',starting:'启动',loading:'加载模型',preparing:'准备声源',generating:'计算语音',
 waiting:'等待直播任务',finishing:'封装音频',checking:'检查音色',retrying:'换种子重试'}[s]||
 (/decode|decoding|chunk/.test(s)?'解码音频':'合成'));
function readSmi(stdout,name){
 const rows=String(stdout).trim().split(/\r?\n/).map(s=>s.split(',').map(x=>x.trim())).filter(r=>r[0]===name);
 if(rows.length!==1||rows[0].length!==6)return null;
 const [,driver,clock,temp,util,power]=rows[0];
 if(!/^[0-9.]{3,18}$/.test(driver)||!/^P\d{1,2}$/.test(power)||
    ![clock,temp,util].every(v=>/^\d{1,5}$/.test(v))||+util>100||+temp>150)return null;
 return {driver,mhz:+clock,temp:+temp,util:+util,power};
}
// One optional snapshot only after a slow run is already in progress. Do
// not wait for this subprocess, start shells or guess the adapter by index.
function gpuSample(name,done){
 if(process.platform!=='win32'||!name)return;
 const exe=[process.env.SystemRoot&&path.join(process.env.SystemRoot,'System32','nvidia-smi.exe'),
  process.env.ProgramFiles&&path.join(process.env.ProgramFiles,'NVIDIA Corporation','NVSMI','nvidia-smi.exe')]
  .find(f=>f&&path.isAbsolute(f)&&fs.existsSync(f));
 if(!exe)return;
 try{execFile(exe,['--query-gpu=name,driver_version,clocks.sm,temperature.gpu,utilization.gpu,pstate','--format=csv,noheader,nounits'],
  {windowsHide:true,maxBuffer:16384,timeout:2000},(err,out)=>{if(!err)done(readSmi(out,name))})}catch{}
}
function breakdown(row){
 const j=row.task||{},s=j.spans||{},n=j.native||{};
 const queue=num(s.queued)+num(s.waiting),load=num(s.loading),ref=num(s.preparing);
 const wave=Object.keys(s).filter(p=>/^(decoding|decode-|chunk-)/.test(p)).reduce((a,k)=>a+num(s[k]),0);
 // In the original two-lane DLL generationMs covers BOTH phases; its
 // untagged operation events cannot be assigned to an individual request.
 const split=wave>0||Object.hasOwn(s,'decoding');
 const codec=split?wave:Number.isFinite(n.codecMs)?num(n.codecMs):null;
 const code=split?num(s.generating):Math.max(0,num(s.generating)-num(codec));
 const check=num(row.checkMs),post=num(row.postMs);
 const costs={Q:queue,S:num(s.starting),L:load,R:ref,W:num(codec),G:code,C:check,P:post+num(s.finishing)};
 const msPerFrame=n.frames>0&&codec!==null&&!(j.segment>1)?(code/n.frames).toFixed(1):'?';
 const ops={G0:num(n.prefillMs)+num(n.promptMs),G1:num(n.talkerMs),G2:num(n.predictorMs),G3:num(n.predictorBuildMs)};
 const single=n.batchLimit===1&&!(j.segment>1);
 const samples=[...(j.samples||[]),n];
 const gpuFree=samples.map(v=>v.gpuFreeMB).filter(Number.isFinite);
 const parts=['#'+row.seed+(row.reason?' '+row.reason:''),'排队'+queue,'启动'+num(s.starting),'加载'+load,'声源'+ref,
   codec===null?'合成合计'+code+' 解码未知':'编码'+code+' 解码'+codec,'封装'+num(s.finishing),'检查'+check,'后处理'+post,
   '帧'+val(n.frames),'ms/帧='+msPerFrame,'并发'+val(n.peakBatch)+'/'+val(n.batchLimit),
   '缓存'+val(n.referenceCacheHit),'FA'+val(n.flashAttention),'图回放'+val(n.graphReplays)];
 if(single)parts.push('G0/1/2/3='+Object.values(ops).join('/'));
 if(Number.isFinite(n.codecMs))parts.push('内核解码'+num(n.codecMs));
 if(Number.isFinite(row.elapsedMs))parts.push('本轮'+num(row.elapsedMs));
 if(Number.isFinite(row.db))parts.push('原始响度'+row.db+'dBFS');
 if(Number.isFinite(n.gpuCC))parts.push('CC'+val(n.gpuCC));
 if(Number.isFinite(n.referenceFrames))parts.push('跳过'+val(n.skippedFrames)+'/'+val(n.referenceFrames)+'帧');
 if(gpuFree.length)parts.push('最低空闲显存'+val(Math.min(...gpuFree))+'/'+val(n.gpuTotalMB)+'MiB');
 if(Number.isFinite(n.freeMB))parts.push('可用内存'+val(n.freeMB)+'MiB');
 // The counter belongs to the worker process. Don't infer a per-utterance
 // CPU load when a second lane could have contributed to it or a PID changed.
 const first=samples.find(v=>Number.isFinite(v.cpuMs)&&Number.isFinite(v.at));
 if(single&&first&&first.pid===n.pid&&n.at-first.at>=500&&n.cpuMs>=first.cpuMs)
  parts.push('进程CPU均值'+((n.cpuMs-first.cpuMs)/(n.at-first.at)).toFixed(2)+'核');
 if(j.segment>1)parts.push('重新调度'+(j.segment-1)+'次');
 if(Number.isInteger(j.exitCode))parts.push('退出码0x'+(j.exitCode>>>0).toString(16));
 if(j.phase&&j.status!=='complete')parts.push('停止于'+stage(j.phase));
 return {costs,ops,single,line:parts.join(' ')};
}
function report({engine,source,mode='baseline',chars,clean,totalMs=0,warmMs=0,seconds=0,rows=[],error,smi,warmTask,
  saveMs=0,overlap=0,aligned=false}){
 const results=rows.map(breakdown),j=rows.at(-1)?.task||warmTask;
 let code=error;
 if(!code){
  if(!seconds)code='E_AUDIO';
  else if(!j)code='E_TRACE';
  else if(j.backend!=='CUDA0'||rows.some(r=>r.task?.backend&&r.task.backend!=='CUDA0'))code='E_DEVICE';
  else if(j.status!=='complete')code='E_TRACE';
  else if(rows.length>1)code='RETRY';
  else if(!Number.isFinite(j.native?.frames)||!j.native?.frames)code='E_TRACE';
  else if(totalMs<3000)code='OK';
  else{
   const {costs,ops,single}=results[0];
   const [key,ms]=Object.entries({...costs,SAVE:saveMs}).sort((a,b)=>b[1]-a[1])[0];
   code=ms>=totalMs*.4?key:'OTHER';
   if(code==='Q'&&overlap>=ms*.75)code='WARM';
   if(code==='G'&&single){
    const [op,part]=Object.entries(ops).sort((a,b)=>b[1]-a[1])[0];
    if(part>=ms*.45&&part<=ms+100)code=op;
   }
  }
 }
 const ok=!code.startsWith('E_'),name=engine==='legacy'?'旧版 1.2.2':'新版';
 const summary='['+code+'] '+(code==='OK'?'合成':labels[code])+
  (rows.length?(code==='OK'?' ':' · ')+(totalMs/1000).toFixed(2)+' 秒':'')+
  (warmMs>=1000?' · 另等预热 '+(warmMs/1000).toFixed(1)+' 秒':'');
 const type=mode==='preview'?'生成试听稿':mode==='editor'?'当前稿测速':'基准句 T24';
 const input=source+(chars?' · '+chars+'字':'');
 const description=type+' · '+input;
 const retries=rows.slice(0,-1),waste=retries.reduce((n,r)=>n+num(r.elapsedMs),0);
 const cause={E_LOOP:'拖音',E_SILENT:'无声或人声过轻',E_TIMBRE:'音色异常',E_AUDIO:'音频异常'};
 const reasons=Array.from(new Set(retries.map(r=>cause[r.reason]||'语音异常'))).join('、');
 const retried=retries.length?reasons+'重做 '+retries.length+' 次'+(waste?'，前面用了 '+(waste/1000).toFixed(2)+' 秒':''):'';
 const lines=['2CatPrice '+version+' / '+name+' / '+description+(clean===undefined?'':clean?' / 降噪开':' / 降噪关'),summary,
  '耗时单位 ms · '+(mode==='preview'?'本次总耗时（含排队、重试）':'预热等待'+num(warmMs)+'ms（另计） 合成')+
  num(totalMs)+'ms 音频'+seconds.toFixed(2)+'秒 尝试'+rows.length+'次'];
 if(aligned)lines.push('女声 A · 已对齐参考片段');
 if(mode==='preview')lines.push('排队中等预热'+num(overlap)+'ms（已计入） 保存试听稿'+num(saveMs)+'ms');
 if(retried)lines.push(retried);
 // Only a graphics product name, not commands, paths or raw driver errors.
 const gpu=String(j?.deviceName||'');
 if(j?.backend==='CUDA0')lines.push('CUDA0 '+(/^NVIDIA [a-z0-9 ()_.-]{1,70}$/i.test(gpu)?gpu:'型号未确认'));
 if(j?.backend==='CPU')lines.push('本次引擎报告 CPU');
 if(warmTask&&warmTask.status!=='complete')lines.push('预热 '+breakdown({task:warmTask,seed:'W'}).line);
 for(const r of results)lines.push(r.line);
 if(smi)lines.push('显卡瞬时采样 驱动'+smi.driver+' '+smi.power+' '+smi.mhz+'MHz '+smi.temp+'℃ 使用率'+smi.util+'%');
 const diagnosis=code==='OK'?'':code==='RETRY'?retried:labels[code];
 return {code,ok,summary,input,diagnosis,description,engine,seconds,totalMs,warmMs,attempts:rows.length,text:lines.join('\n')};
}
function describe(lib,req){
 const src=lib.sourceFor(req.refId);
 const source=!src?'未识别声源':src===lib.female?(lib.isFemaleA(src)?'女声A':'自选女声'):
  lib.isMaleB(src)?'男声B':'自选男声';
 return {source,aligned:src===lib.female&&!!req.refWindow,
  chars:Array.from(req.text).filter(c=>/[\p{L}\p{N}]/u.test(c)).length,clean:req.clean};
}
class VoiceSpeed{
 constructor(lib,{notify=()=>{},gpuSample:sample=gpuSample,timeout=90000}={}){
  this.lib=lib;this.notify=notify;this.sample=sample;this.timeout=timeout;
 }
 cancel(code='E_CANCEL'){
  const ctx=this.current;
  if(!ctx||ctx.stop)return false;
  ctx.stop=code;
  if(ctx.jobId)this.lib.cancelSpeech(ctx.jobId);
  else if(ctx.warmId)this.lib.pool.cancel(ctx.warmId);
  ctx.stopWaiting?.();
  return true;
 }
 watchPreview(rows){
  // Same optional, non-blocking GPU snapshot as the isolated benchmark.
  // Do not start another voice job or wait for the probe.
  const watch={};
  const timer=setTimeout(()=>{
   const task=this.lib.health?.task(rows.at(-1)?.id);
   if(!task||task.ended||task.backend!=='CUDA0'||!task.deviceName)return;
   try{this.sample(task.deviceName,value=>{watch.smi=value})}catch{}
  },3000);
  watch.close=()=>clearTimeout(timer);
  return watch;
 }
 previewReport(req,rows,totalMs,err,pendingWarm,saveMs,smi){
  const lib=this.lib;
  for(const row of rows)row.task=lib.health?.task(row.id);
  const seconds=err?0:rows.at(-1)?.task?.outputSeconds||0;
  const warm=pendingWarm&&lib.health?.task(pendingWarm),first=rows[0]?.task;
  const overlap=warm?.ended&&first?Math.min(num(first.spans?.queued),num(warm.ended-first.created)):0;
  return report({engine:lib.compute.engine,...describe(lib,req),mode:'preview',rows,totalMs,seconds,overlap,saveMs,smi,
   error:err?errorCode(err):!seconds?'E_TRACE':undefined});
 }
 async run(input){
  const lib=this.lib,engine=lib.compute.engine,editor=input?.engine==='base'?input:null;
  const custom=!!(typeof editor?.text==='string'&&editor.text.trim());
  const base={engine,source:'未选声源',mode:custom?'editor':'baseline',rows:[]};
  const fail=error=>report({...base,error});
  if(lib.isLive?.())return fail('E_LIVE');
  if(this.current||lib.busy||lib.compute.switching||lib.replyEditor?.session?.active||
     lib.pool.active&&!lib.pool.active.req?.warm||lib.pool.queue.some(j=>!j.req?.warm)||lib.splitJobs.size)return fail('E_BUSY');
  const source=editor?lib.sourceFor(editor.reference):lib.reference;
  if(!source)return fail('E_SOURCE');
  const ctx=this.current={stage:'预热',start:Date.now()};ctx.begin=ctx.start;
  lib.busy=true;
  const rows=base.rows;
  const tick=()=>{
   if(lib.isLive?.())this.cancel('E_LIVE');
   const task=lib.health?.task(rows.at(-1)?.id||ctx.warmId||ctx.joinId);
   const phase=task&&!task.ended?(ctx.jobId?'':'预热 · ')+stage(task.phase):ctx.stage;
   const seconds=Math.floor((Date.now()-ctx.start)/1000),key=[phase,rows.length,seconds].join('/');
   if(ctx.stop||ctx.last===key)return;
   ctx.last=key;
   try{this.notify({phase,attempt:rows.length,seconds})}catch{} // a closed renderer must not fail the worker
  };
  const update=setInterval(tick,500);
  const watchdog=setTimeout(()=>this.cancel('E_TIMEOUT'),this.timeout);
  let sampleTimer,started,error,seconds=0;
  try{
   if(!lib.installed('base'))
    return fail(lib.compute.platform==='win32'&&!lib.compute.exists(lib.windowsWorker())?'E_DLL':'E_MODEL');
   const profile={engine:'base',reference:source.id,refText:editor?.refText??source.refText};
   // Pass only validated fields through the same normalisation as the editor.
   // IDs, paths, device, seed and priority are always chosen by the main process.
   const {req,conversational}=lib.preparePreview({...profile,text:custom?editor.text:TEST_LINE,
     cleanAudio:editor?.cleanAudio!==false});
   const changed=()=>lib.compute.engine!==engine||lib.sourceFor(source.id)?.refText!==source.refText;
   Object.assign(base,describe(lib,req));
   tick();
   const stopped=new Promise(resolve=>{ctx.stopWaiting=resolve});
   // Join an already scheduled startup warm-up. Never cancel it on behalf
   // of this button, even if the operator changes their mind.
   if(lib.warming){
    ctx.joinId=lib.warming.id;
    await Promise.race([lib.warming.promise,stopped]);
   }
   if(ctx.stop)throw Error(ctx.stop);
   if(lib.warming&&lib.warming.id!==ctx.joinId)throw Object.assign(Error('外部预热已改变'),{cancelled:true});
   const warm=lib.warm(profile);
   ctx.warmId=lib.warming?.id;
   await Promise.race([warm,stopped]);
   if(ctx.stop)throw Error(ctx.stop);
   if(lib.isLive?.()){ctx.stop='E_LIVE';throw Error(ctx.stop)}
   if(changed()){ctx.stop='E_CHANGED';throw Error(ctx.stop)}
   ctx.jobId=req.id;
   req.healthTest=true;
   started=Date.now();ctx.start=started;ctx.stage='排队';
   sampleTimer=setTimeout(()=>{
    const name=lib.health.task(rows.at(-1)?.id)?.deviceName;
    if(name)this.sample(name,data=>{if(this.current===ctx)base.smi=data});
   },3000);
   const audio=await lib.runSpeech(req,1,{conversational,timings:rows,progress:s=>{ctx.stage=stage(s);tick()}});
   const finished=Date.now();
   if(ctx.stop)error=ctx.stop;
   else if(changed())error='E_CHANGED';
   else{
    const info=inspectWav(audio);
    if(!info.valid)error=info.reason==='silent'?'E_SILENT':'E_AUDIO';else seconds=info.seconds;
   }
   base.totalMs=finished-started;
  }catch(e){error=ctx.stop||errorCode(e)}
  finally{
   clearInterval(update);clearTimeout(watchdog);clearTimeout(sampleTimer);
   this.current=null;lib.busy=false;
  }
  if(ctx.warmId||ctx.joinId)base.warmTask=lib.health?.task(ctx.warmId)||lib.health?.task(ctx.joinId);
  base.warmMs=(started??Date.now())-ctx.begin;
  if(started)base.totalMs??=Date.now()-started;
  for(const row of rows)row.task=lib.health?.task(row.id);
  return report({...base,error,seconds});
 }
}
module.exports={TEST_LINE,VoiceSpeed,report,errorCode,readSmi};
