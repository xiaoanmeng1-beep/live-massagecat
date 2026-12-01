'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash,randomUUID}=require('node:crypto'),{execFile}=require('node:child_process');
const {verdict}=require('./voice-health-verdict');
const manifest=require('./app/tts/windows-model.json');
const stages={queued:'排队等待',starting:'启动引擎',loading:'加载模型',preparing:'准备参考音色',generating:'生成语音编码',decoding:'波形解码',
 'chunk-start':'解码分块开始','chunk-end':'解码分块完成','decode-allocate':'分配解码内存','decode-compute':'计算解码波形','decode-computed':'解码计算完成','decode-copy':'回传解码波形',finishing:'封装 WAV',waiting:'让出通道，等待报价',cancelling:'正在取消'};
const bounded=(n,max=1e15)=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=max?n:undefined;
const plainStage=p=>({queued:'等待生成开始',starting:'启动语音引擎',loading:'加载模型',preparing:'读取声音来源',generating:'生成语音',finishing:'整理音频',waiting:'等待生成通道'}[p]||(/decode|chunk/.test(p||'')?'生成音频':'语音生成'));
function shortReport(job,check,hardware,{limited=false,reason='',now=Date.now()}={}){
 const d=verdict(job||(!job&&check.exitCode!==undefined?{exitCode:check.exitCode}:null),hardware);
 const compact=(v,key)=>({state:v.state,title:v.state==='unknown'?'本次证据不足，尚未确定':v.title,
  evidence:v.state==='unknown'?'':(v.evidence||[]).slice(0,key==='memory'?2:1).join(' '),
  advice:['problem','suspected'].includes(v.state)?v.actions.slice(0,2).join(' '):''});
 const cpu=compact(d.cpu,'cpu'),memory=compact(d.memory,'memory'),m=d.metrics||{};
 if(cpu.state==='problem'){
  const incompatible=/指令/.test(cpu.title);cpu.title=incompatible?'指令兼容异常':'计算速度过慢';
  cpu.evidence=incompatible?'语音引擎执行了本机不支持的指令。':'计算阶段已观察 '+Math.round(m.observedComputeSeconds)+' 秒，计算线程持续高负载。';
  cpu.advice=incompatible?'重新安装匹配本机 CPU 的兼容版本。':'关闭其他高 CPU 占用程序后再检查；仍慢则检查引擎性能，再评估是否换机。';
 }else if(cpu.state==='not-observed')cpu.title='本次未发现计算过慢的证据';
 if(memory.state==='problem'){
  const allocation=/申请/.test(memory.title);memory.title=allocation?'申请内存失败':'内存余量不足';
  memory.evidence=allocation?'引擎或 Windows 已报告内存分配错误。':
   (Number.isFinite(m.minFreeMB)?'最低可用内存约 '+(m.minFreeMB/1024).toFixed(1)+' GB。':'')+
   (m.nearCommitLimitSeconds>=20?'系统可分配内存已接近上限。':'');
  memory.advice='关闭高内存占用程序，使用单条合成通道；检查 Windows 分页文件是否设为系统管理。';
 }else if(memory.state==='not-observed'){
  memory.title='本次未见内存不足';memory.evidence='最低可用内存约 '+(m.minFreeMB/1024).toFixed(1)+' GB。';
 }
 const cp=cpu.state==='problem',mp=memory.state==='problem';
 let title=cp&&mp?'CPU 和内存都有问题':cp?'发现 CPU 侧问题':mp?'发现内存问题':'本次尚未确定具体原因';
 let detail='',advice='';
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
   if(!cp&&!mp)title=cpu.state==='suspected'||memory.state==='suspected'?'语音生成成功，但有资源压力':'本次语音生成成功';
   detail='已生成测试音频'+(Number.isFinite(seconds)?'，用时 '+seconds.toFixed(1)+' 秒':'')+'；未播放、未保存到话术库。';
   if(job.kind!=='selftest')detail='已观察到语音生成完成'+(Number.isFinite(seconds)?'，用时 '+seconds.toFixed(1)+' 秒':'')+'。';
  }else if(limited||job.status==='timeout'){
   if(!cp&&!mp)title='语音生成停在「'+plainStage(job.phase)+'」';
   detail+=(limited?'检查已结束，语音尚未生成完成。':'语音生成已超时。');
   if(!cp&&!mp)advice='已记录停住的位置；本次证据尚不足以判定 CPU 或内存是原因，先不要据此更换硬件。';
  }else if(job.status==='reference-error'){
   title='声音来源未就绪';detail='当前声音来源缺失或读取失败。';advice='在语音配置里重新选择已有的声音来源，再点击检查。';
  }else if(job.status==='model-error'){
   title='模型加载失败';advice='重新运行完整安装包，选择原目录检查模型文件。';
  }else if(job.status==='audio-error'){
   title='引擎没有生成有效音频';advice='重新选择已有的声音来源后再检查；若重复出现，按已记录的生成阶段排查引擎。';
  }else if(job.status==='engine-error'){
   if(!cp&&!mp)title='语音引擎异常退出';advice='重启应用后再检查；本次已记录退出位置，不凭这一项就判断硬件损坏。';
  }else if(job.status==='cancelled'){
   title='语音生成已被取消';advice='本次未完成生成，不将取消当作硬件故障。';
  }
 }
 return {title,detail,cpu,memory,advice};
}
function errorKind(e){
 const s=String(e?.message||e||'');
 if(e?.cancelled||s==='已取消')return 'cancelled';
 if(/超时|timeout/i.test(s))return 'timeout';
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

   if(cores<.05&&duration>60000)out.push('疑似等待或停滞：进程 CPU 增量较小；还需线程栈确认，未直接判为死锁。');
  }

 }
 out.push('磁盘瓶颈：未测得磁盘延迟/队列证据，暂未定因。GPU：此 Windows 引擎使用 CPU，显卡未参与推理。');
 return out;
}
class VoiceHealth{
 constructor(lib,{platform=process.platform,now=Date.now,save=true,probe=execFile,pause=ms=>new Promise(r=>setTimeout(r,ms)),diagnosticMs=120000,observationMs=90000}={}){
  Object.assign(this,{lib,platform,now,save,probe,pause,diagnosticMs,observationMs});
  this.hardware={cpu:os.cpus()[0]?.model||'未知',logicalCores:os.cpus().length,totalMB:Math.round(os.totalmem()/1048576),os:os.release(),backend:'CPU'};
  this.tasks=[];this.check={state:'pending',files:[]};this.testing=false;this.closed=false;
  this.diagnostic={phase:'idle',message:'',result:null};
  this.file=path.join(path.dirname(lib.engine),'voice-health.json');
  this.timer=setInterval(()=>{if(this.tasks.some(j=>!j.ended))this.emit()},3000);this.timer.unref();
 }
 emit(){if(this.closed)return;try{this.onChange?.(this.snapshot())}catch{}this.scheduleSave()}
 scheduleSave(){
  if(!this.save||this.saveTimer)return;
  this.saveTimer=setTimeout(()=>{this.saveTimer=null;this.persist()},2000);this.saveTimer.unref();
 }
 persist(){
  if(!this.save)return;
  // Serialized snapshots only: no text, audio, reference name, account or arbitrary stderr.
  const data=JSON.stringify(this.snapshot(),null,2);
  try{fs.writeFileSync(this.file+'.tmp',data);fs.renameSync(this.file+'.tmp',this.file)}catch{this.saveError=true}
 }
 task(id){return this.tasks.find(j=>j.id===id)}
 queued(req){
  if(this.task(req.id))return;
  const at=this.now();
  this.tasks.push({id:req.id,kind:req.healthTest?'selftest':req.warm?'warm':Number.isFinite(req.deadline)?'quote':'preview',
   textChars:req.warm?3:typeof req.text==='string'?Array.from(req.text).length:null,phase:'queued',created:at,phaseAt:at,status:'running',timeline:[],samples:[],spans:{}});
  // Keep every active task; bound completed history and total by the existing queue size.
  while(this.tasks.length>24){const i=this.tasks.findIndex(j=>j.ended);if(i<0)break;this.tasks.splice(i,1)}
  this.emit();
 }
 phase(id,phase,extra={}){
  const j=this.task(id);if(!j||j.ended||!Object.hasOwn(stages,phase))return;
  const at=this.now();
  if(j.phase!==phase){j.spans[j.phase]=(j.spans[j.phase]||0)+at-j.phaseAt;j.phase=phase;j.phaseAt=at}
  if(phase==='starting'&&bounded(extra.pid)!==undefined)j.segment=(j.segment||0)+1;
  const entry={at,phase};
  for(const k of ['chunk','chunks','pid','tokens']){const v=bounded(extra[k]);if(v!==undefined){j[k]=v;entry[k]=v}}
  j.timeline.push(entry);if(j.timeline.length>300)j.timeline.shift();
  this.emit();
 }
 telemetry(id,h){
  const j=this.task(id);if(!j||j.ended||!h||typeof h!=='object')return;
  if(Object.hasOwn(stages,h.phase))this.phase(id,h.phase,h);
  j.lastHeartbeatAt=this.now();
  const sample={at:this.now(),pid:j.pid,phase:j.phase,segment:j.segment||0};
  for(const k of ['cpuMs','freeMB','rssMB','privateMB','pageFaults','ioReadBytes','systemTotalMs','systemBusyMs','threads','commitUsedMB','commitLimitMB']){const n=bounded(h[k]);if(n!==undefined)sample[k]=n}
  // Fast token/phase events don't inflate sample memory; keep up to 6 min at 2s.
  if(sample.cpuMs!==undefined&&(!j.samples.length||sample.at-j.samples.at(-1).at>=1500)){
   j.samples.push(sample);if(j.samples.length>180)j.samples.shift();
  }
  this.emit();
 }
 finish(id,err,meta={}){
  const j=this.task(id);if(!j||j.ended)return;
  const at=this.now();j.spans[j.phase]=(j.spans[j.phase]||0)+at-j.phaseAt;j.ended=at;
  j.status=err?errorKind(err):'complete';
  const b=meta.bytes;
  if(Buffer.isBuffer(b)&&b.length>=44&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WAVE'){
   let rate=0,size=0;
   for(let i=12;i+8<=b.length;){
    const n=b.readUInt32LE(i+4),tag=b.toString('ascii',i,i+4);if(n>b.length-i-8)break;
    if(tag==='fmt '&&n>=16)rate=b.readUInt32LE(i+16);
    if(tag==='data')size+=n;i+=8+n+(n%2);
   }
   if(rate>0&&size>0)j.outputSeconds=size/rate;
  }
  if(Number.isInteger(meta.exitCode))j.exitCode=meta.exitCode;
  if(meta.timedOut)j.status='timeout';
  this.emit();
 }
 snapshot(){
  return {version:require('./package.json').version,at:this.now(),supported:this.platform==='win32',hardware:this.hardware,
   reference:{present:!!this.lib.reference,seconds:bounded(this.lib.reference?.seconds),hasTranscript:!!this.lib.reference?.refText},check:this.check,testing:this.testing,verifying:!!this.verifying,testMessage:this.testMessage||'',saveError:!!this.saveError,
   diagnostic:this.diagnostic,tasks:this.tasks.map(j=>({...j,findings:findings(j,this.hardware),diagnosis:verdict(j,this.hardware)}))};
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
   catch{this.check.files.push({name:f.name,sizeOK:false,hash:'not-checked'})}
  }
  const run=args=>new Promise(resolve=>this.probe(this.lib.windowsWorker(),args,{windowsHide:true,timeout:10000,maxBuffer:8192},(err,out)=>resolve({err,out:String(out||'').trim()})));
  const p=await run(['--cpu-profile']);
  if(!p.err&&['compat-x64','fast-avx2'].includes(p.out))this.check.profile=p.out;
  const v=await run(['--version']);this.check.engine=v.err?'failed':'started';
  if(v.err&&Number.isInteger(v.err.code))this.check.exitCode=v.err.code;
  try{const d=await fs.promises.statfs(this.lib.engine);this.check.freeDiskMB=Math.round(d.bavail*d.bsize/1048576)}catch{this.check.freeDiskMB=null}
  this.check.state=this.check.files.every(f=>f.sizeOK)&&!v.err?'basic-ok':'error';this.emit();
 }
 async verify({yieldWhenBusy=false,deadline=Infinity}={}){
  if(this.verifying)return;
  if(this.lib.pool.active||this.lib.pool.queue.length){if(yieldWhenBusy)return 'busy';throw Error('当前有语音任务；先查看自动记录，空闲时再做完整文件校验。')}
  this.verifying=true;
  try{
   await this.scan(true);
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
      h.update(b);
     }
     f.hash=h.digest('hex')===manifest.files.find(x=>x.name===f.name).sha256?'ok':'mismatch';
    }catch(e){if(e.name==='AbortError'){f.hash='not-checked';return 'timed-out'}f.hash='read-error'}
    if(f.hash!=='ok')this.check.state='error';
    this.emit();
   }
  }finally{this.verifying=false;this.emit()}
  return 'complete';
 }
 diagnose(){
  if(this.diagnosing)return this.diagnosing;
  this.diagnostic={phase:'checking',message:'正在检查语音模型和生成过程…',result:null};this.emit();
  this.diagnosing=this.runDiagnosis().finally(()=>{this.diagnosing=null});return this.diagnosing;
 }
 async runDiagnosis(){
  const deadline=this.now()+this.diagnosticMs;let job=null,ownId=null,limited=false,reason='';
  const progress=message=>{this.diagnostic.message=message;this.emit()};
  const observe=async(id,done=()=>false)=>{
   const until=Math.min(deadline,this.now()+this.observationMs);
   while(!this.closed&&!done()){
    const j=this.task(id);if(j?.ended)break;
    if(this.now()>=until){limited=true;break}
    progress('正在检查：'+plainStage(j?.phase)+'，请稍候…');
    await this.pause(Math.min(1000,until-this.now()));
   }
   // Freeze before cancelling our probe; cancellation is not the cause of a slow decoder.
   return this.task(id)?structuredClone(this.task(id)):null;
  };
  try{
   if(this.platform!=='win32')throw Error('本版自检面向 Windows');
   await this.scan();
   while(this.check.state!=='error'&&!this.closed){
    const busy=this.lib.pool.active||this.lib.pool.queue[0];
    if(busy){
     // Startup preheat is real work even with no live connection. Observe it,
     // never cancel it, spawn a second model, or ask the user to select a task.
     job=await observe(busy.req.id);
     if(limited||job?.status!=='complete'||job.kind!=='warm')break;
     if(this.now()>=deadline){limited=true;break}
     continue;
    }
    progress('正在检查模型文件…');
    const verified=await this.verify({yieldWhenBusy:true,deadline});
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
     if(outcome.err){
      job=job||{created:this.now(),phase:'starting',samples:[]};job.status=errorKind(outcome.err);
      if(Number.isInteger(outcome.err.exitCode))job.exitCode=outcome.err.exitCode;
     }else if(!Buffer.isBuffer(outcome.bytes)||outcome.bytes.length<=44||outcome.bytes.toString('ascii',0,4)!=='RIFF'||outcome.bytes.toString('ascii',8,12)!=='WAVE'){
      job={...job,status:'audio-error'};
     }
    }else{
     limited=true;this.lib.pool.cancel(ownId);
     // Only the dedicated check is cancelled. Existing preheat/quotes keep running.
     await Promise.race([pending,this.pause(5000)]);
    }
    break;
   }
  }catch(e){job={...(job||{created:this.now(),phase:'starting',samples:[]}),status:errorKind(e)};if(Number.isInteger(e.exitCode))job.exitCode=e.exitCode}
  finally{
   if(ownId&&this.task(ownId)&&!this.task(ownId).ended)this.lib.pool.cancel(ownId);
   this.diagnostic={phase:'done',message:'检查完成',result:shortReport(job,this.check,this.hardware,{limited,reason,now:this.now()})};this.emit();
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
module.exports={VoiceHealth,findings,errorKind,stages,shortReport};
