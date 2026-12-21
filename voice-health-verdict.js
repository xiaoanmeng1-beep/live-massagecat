'use strict';
const {isCudaMode}=require('./voice-compute');
// Advisory rules, not a hardware-failure test. All thresholds are explicit in exports.
const RULES=Object.freeze({computeSlowMs:60000,minObservationMs:20000,minSustainedMs:20000,
 maxSampleGapMs:6000,cpuBusyRatio:.8,systemBusyRatio:.9,physicalLowMB:1024,physicalLowRatio:.05,
 commitHighRatio:.95,commitLowMB:1024});
const compute=p=>/^(preparing|generating|decoding|decode-|chunk-)/.test(p||'');
const number=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const result=(state,title,evidence=[],actions=[])=>({state,title,evidence,actions});
function verdict(job,hardware={}){
 const unknown=()=>result('unknown','证据不足，尚未定位',['需要真实任务的连续资源采样；文件校验不代表性能验收。'],['保持应用运行，让当前任务继续采样；卡住时导出报告。']);
 if(!job)return {summary:'等待真实任务，尚未判断 CPU 或内存',cpu:unknown(),memory:unknown(),rules:RULES};
 const code=Number.isInteger(job.exitCode)?job.exitCode>>>0:null,all=(job.samples||[]).filter(s=>!number(job.segment)||(s.segment||0)===job.segment);
 // Separate process lifetimes/resumed runs, even if Windows reuses a PID.
 const last=all.at(-1),samples=all.filter(s=>s.pid===last?.pid&&(s.segment||0)===(last?.segment||0));
 let cpuObs=0,cpuTotal=0,computeObs=0,busyRun=0,busyMax=0,systemRun=0,systemMax=0;
 let memoryObs=0,lowRun=0,lowMax=0,commitRun=0,commitMax=0,anyLow=false,anyCommit=false;
 const minFree=[],commitRatios=[],threadsSeen=[];
 for(const s of samples){
  if(number(s.freeMB))minFree.push(s.freeMB);
  if(number(s.commitUsedMB)&&s.commitLimitMB>0)commitRatios.push(s.commitUsedMB/s.commitLimitMB);
  if(s.threads>0)threadsSeen.push(s.threads);
 }
 const lowBound=Math.max(RULES.physicalLowMB,number(hardware.totalMB)?hardware.totalMB*RULES.physicalLowRatio:0);
 const low=s=>number(s.freeMB)&&s.freeMB<lowBound;
 const tight=s=>number(s.commitUsedMB)&&s.commitLimitMB>0&&s.commitUsedMB/s.commitLimitMB>=RULES.commitHighRatio&&s.commitLimitMB-s.commitUsedMB<RULES.commitLowMB;
 anyLow=samples.some(low);anyCommit=samples.some(tight);
 let window=[];
 for(let i=1;i<samples.length;i++){
  const a=samples[i-1],b=samples[i],dt=b.at-a.at;
  if(!(dt>0&&dt<=RULES.maxSampleGapMs)){busyRun=systemRun=lowRun=commitRun=0;window=[];continue}
  const memValid=number(a.freeMB)&&number(b.freeMB)&&a.commitLimitMB>0&&b.commitLimitMB>0&&number(a.commitUsedMB)&&number(b.commitUsedMB);
  if(memValid)memoryObs+=dt;
  if(low(a)&&low(b)){lowRun+=dt;anyLow=true}else lowRun=0;
  if(tight(a)&&tight(b)){commitRun+=dt;anyCommit=true}else commitRun=0;
  lowMax=Math.max(lowMax,lowRun);commitMax=Math.max(commitMax,commitRun);
  const computing=compute(a.phase)&&compute(b.phase),cpuValid=number(a.cpuMs)&&number(b.cpuMs)&&b.cpuMs>=a.cpuMs;
  const threads=Math.min(b.threads||0,hardware.logicalCores||b.threads||0);
  if(cpuValid&&threads>0&&computing){
   const cores=(b.cpuMs-a.cpuMs)/dt;
   // A discontinuous/invalid counter is missing evidence, not saturation.
   if(cores>Math.max(threads,hardware.logicalCores||threads)*1.1){busyRun=0;continue}
   cpuObs+=dt;cpuTotal+=b.cpuMs-a.cpuMs;computeObs+=dt;
   window.push({dt,used:b.cpuMs-a.cpuMs,capacity:threads*dt});
   let span=window.reduce((v,x)=>v+x.dt,0);
   while(window.length>1&&span-window[0].dt>=RULES.minSustainedMs){span-=window.shift().dt}
   const used=window.reduce((v,x)=>v+x.used,0),capacity=window.reduce((v,x)=>v+x.capacity,0);
   busyRun=span>=RULES.minSustainedMs&&used/capacity>=RULES.cpuBusyRatio?span:0;
  }else {busyRun=0;window=[];}
  busyMax=Math.max(busyMax,busyRun);
  const total=b.systemTotalMs-a.systemTotalMs,busy=b.systemBusyMs-a.systemBusyMs;
  const saturated=number(total)&&total>0&&number(busy)&&busy<=total&&busy/total>=RULES.systemBusyRatio;
  systemRun=computing&&saturated?systemRun+dt:0;systemMax=Math.max(systemMax,systemRun);
 }
 const meanCores=cpuObs?cpuTotal/cpuObs:null;
 // Long scripts can legitimately keep a CPU busy. Require a short fixed/known
 // task, actual timeout, or slower-than-realtime measured output before calling it slow.
 const shortTask=['warm','selftest'].includes(job.kind)||(number(job.textChars)&&job.textChars>0&&job.textChars<=40);
 const measuredSlow=number(job.outputSeconds)&&job.outputSeconds>0&&computeObs>job.outputSeconds*1000;
 const slowTask=job.status==='timeout'||(job.outputSeconds>0?measuredSlow:shortTask);
 let cpu=unknown(),memory=unknown();
 const metrics={observedComputeSeconds:computeObs/1000,cpuBusySeconds:busyMax/1000,
  systemBusySeconds:systemMax/1000,meanCores,minFreeMB:minFree.length?Math.min(...minFree):null,
  peakCommitPercent:commitRatios.length?Math.max(...commitRatios)*100:null,
  lowMemorySeconds:lowMax/1000,nearCommitLimitSeconds:commitMax/1000,memoryObservedSeconds:memoryObs/1000};
 if(code===0xc000001d)cpu=result('problem','CPU 指令兼容异常（已确认）',['Windows 退出码 0xc000001d：执行了不支持的指令。'],['重新安装匹配当前 CPU 的兼容引擎；不要强制启用 AVX2 快速版。','先核对引擎选择与安装文件，再考虑硬件；此码不等于 CPU 已损坏。']);
 else if(slowTask&&computeObs>=RULES.computeSlowMs&&busyMax>=RULES.minSustainedMs){
  cpu=result('problem','CPU 计算阶段过慢，计算线程持续高负载（已观测）',
   ['计算阶段已观察 '+(computeObs/1000).toFixed(0)+' 秒；平均占用 '+meanCores.toFixed(2)+' 个逻辑核。',
    job.outputSeconds>0?'实际输出 '+job.outputSeconds.toFixed(1)+' 秒音频，计算采样耗时已超过音频时长。':job.status==='timeout'?'任务已触发执行/报价时限。':'短句或预热/自检任务计算超过 60 秒。',
    '存在连续 '+(busyMax/1000).toFixed(0)+' 秒窗口，平均达到引擎线程容量的 80% 以上。',
    '这确认了 CPU 执行阶段的性能问题；CPU 算力、内存带宽和引擎算法效率尚未分离，不等于 CPU 损坏。'],
   ['先关闭其他高 CPU 占用程序，用同一句报价复测；比较总耗时和解码耗时。',
    '若独立测试仍慢，优先优化兼容引擎；需要更换设备时先用同模型、同音色实测目标机器。',
    '单纯增加内存容量不保证改善这类计算耗时；不要仅凭此结果购买硬件。']);
 }else if(slowTask&&computeObs>=RULES.computeSlowMs&&systemMax>=RULES.minSustainedMs){
  cpu=result('suspected','整机 CPU 持续繁忙，疑似资源竞争',
   ['计算阶段持续较慢，整机 CPU 连续 '+(systemMax/1000).toFixed(0)+' 秒超过 90%。','尚未记录其他进程的占用明细，未确认是哪一个程序抢占。'],
   ['在任务管理器按 CPU 占用排序，关闭不需要的高占用程序，再运行同句自检。']);
 }else if(computeObs>=RULES.minObservationMs){
  cpu=result('not-observed','本次未满足 CPU 计算过慢判据',
   ['有效计算采样 '+(computeObs/1000).toFixed(0)+' 秒；平均占用 '+meanCores.toFixed(2)+' 个逻辑核。',
    '高占用的长话术不自动算故障；低占用也可能是等待、线程并行不足或引擎停滞。'],
   ['若仍卡住，查看最后解码阶段；由线程栈或进一步性能分析排查等待点。']);
 }
 if(job.status==='memory-error'||code===0xc0000017||code===0xc000012d){
  memory=result('problem','内存申请失败／提交容量不足（已确认）',
   ['引擎内存错误或 Windows 内存相关退出码已记录。','物理内存不足、提交上限、异常大分配或引擎缺陷需结合计数继续区分。'],
   ['关闭高内存占用程序；保留单条合成通道后复测。',
    '检查 Windows 分页文件是否启用系统管理、所在磁盘是否有可用空间。',
    '若常规负载下持续缺少物理内存，再评估扩容；若容量充足仍申请失败，检查引擎分配逻辑。']);
 }else if(lowMax>=RULES.minSustainedMs||commitMax>=RULES.minSustainedMs){
  const ev=[];
  if(lowMax>=RULES.minSustainedMs)ev.push('可用物理内存连续 '+(lowMax/1000).toFixed(0)+' 秒低于 '+Math.round(lowBound)+' MiB；最低 '+Math.round(metrics.minFreeMB)+' MiB。');
  if(commitMax>=RULES.minSustainedMs)ev.push('系统提交量连续 '+(commitMax/1000).toFixed(0)+' 秒接近上限（≥95%，剩余 <1 GiB）。');
  ev.push('容量压力已观测；尚未证明发生磁盘换页，也不等于内存条损坏。');
  memory=result('problem','内存容量余量不足（已观测）',ev,
   ['先关闭高内存占用程序、减少并行合成通道，再复测同一句报价。',
    '提交空间吃紧时检查系统管理分页文件及磁盘空间；物理容量长期紧张再考虑扩容。',
    '报告会保留 CPU 结论，避免解决内存后漏掉计算性能问题。']);
 }else if(memoryObs>=RULES.minObservationMs&&!anyLow&&!anyCommit){
  memory=result('not-observed','本次未见物理内存或提交容量不足',
   ['有效采样累计 '+(memoryObs/1000).toFixed(0)+' 秒；可用内存最低 '+Math.round(metrics.minFreeMB)+' MiB，提交量峰值 '+metrics.peakCommitPercent.toFixed(1)+'%。',
    '这里只排查容量压力，未检测内存带宽、延迟或内存条损坏。'],
   ['暂不建议仅为本次问题购买更大内存；优先按 CPU 和最后执行阶段的结论处理。']);
 }else if(anyLow||anyCommit)memory=result('suspected','采到短时内存压力，持续性待确认',
   ['短时低余量尚未达到连续 20 秒判据。'],['继续采样或同句复测，查看是否持续缺少内存。']);
 if(isCudaMode(job.computeMode)&&code!==0xc000001d)cpu=result('unknown','显卡模式：CPU 采样不足以定位生成瓶颈',
  ['实际后端：'+(job.backend||'尚未确认')+'；GPU 计算、CPU 辅助计算与等待需分别分析。'],
  ['查看显卡错误、显存采样和具体停顿步骤；不要仅凭 CPU 占用判断显卡性能。']);
 if(isCudaMode(job.computeMode)&&job.status==='memory-error'&&code!==0xc0000017&&code!==0xc000012d)
  memory=result('unknown','显卡模式分配异常，尚未区分显存与系统内存',['需结合 CUDA 错误与显存采样。'],['先保留单通道复测，不直接据此购买内存条。']);
 const cp=cpu.state==='problem',mp=memory.state==='problem';
 let summary=cp&&mp?'本次任务 CPU 和内存均出现问题，需分别处理':
  cp?'已定位 CPU 侧问题；'+(memory.state==='not-observed'?'本次未见内存容量不足':'内存结论见下方，不排除同时存在问题'):
  mp?'已定位内存侧问题；'+(cpu.state==='not-observed'?'本次未满足 CPU 计算过慢判据':'CPU 结论见下方，不排除同时存在问题'):
  cpu.state==='suspected'||memory.state==='suspected'?'存在疑似资源瓶颈，尚待对照验证':
  cpu.state==='not-observed'&&memory.state==='not-observed'?'本次未确认 CPU 计算过慢或内存容量不足':'采样不足，尚未定位到 CPU 或内存';
 if(job.status==='cancelled')summary='任务已取消，以下仅为取消前的资源观察，不代表生成失败原因';
 return {summary,cpu,memory,metrics,rules:RULES};
}
module.exports={verdict,RULES};
