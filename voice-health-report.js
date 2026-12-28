'use strict';
// Only diagnostic evidence: never serialize the request, audio or app settings.
const {verdict}=require('./voice-health-verdict');
const OPERATIONS=Object.freeze({idle:'步骤切换', 'model-load':'加载模型 / qt_init',reference:'提取参考音色 / qt_extract_voice_ref',
 prompt:'构造输入 / prompt_builder_build',prefill:'首轮计算 / talker_forward_prefill',talker:'逐帧主模型计算 / talker_forward_decode',
 'predictor-build':'构建预测图 / pipeline_tts_cp_graphs_ensure',predictor:'语音编码预测 / code_predictor_frame_step',codec:'声音波形解码 / pipeline_codec_decode',
 'decode-allocate':'分配解码内存 / ggml_backend_sched_alloc_graph','decode-compute':'计算解码图 / ggml_backend_sched_graph_compute','decode-copy':'回传解码波形 / pipeline_codec_decode'});
const NUMBERS=['gpuFreeMB','gpuTotalMB','cpuMs','freeMB','rssMB','privateMB','pageFaults','ioReadBytes','systemTotalMs','systemBusyMs','threads','commitUsedMB','commitLimitMB',
 'diagnosticVersion','operationMs','frames','frameAgeMs','generationMs','promptMs','prefillMs','talkerMs','predictorBuildMs','predictorMs','referenceMs','modelLoadMs',
 'gpuCC','flashAttention','graphReplays','referenceCacheHit','batchLimit','peakBatch','codecMs','referenceFrames','skippedFrames'];
const finite=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1e15;
function sanitize(value,secrets=[]){
 let s=String(value||'');if(s.length>65536)return '[超长日志已省略]';
 for(const secret of [...secrets].filter(x=>typeof x==='string'&&x.length).sort((a,b)=>b.length-a.length))s=s.split(secret).join('[内容已隐藏]');
 return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'')
  .replace(/https?:\/\/[^\s"'<>]+/gi,'[URL]')
  .replace(/(?:Bearer\s+\S+|(?:token|password|secret|api[_-]?key|cookie|authorization|webhook)\s*[:=]\s*[^\n]+)/gi,'[凭据已隐藏]')
  .replace(/(?:ref[_-]?text|prompt|transcript|text)\s*[:=][^\n]*/gi,'[文本已隐藏]')
  .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[邮箱]')
  .replace(/(["'])(?:[A-Z]:[\\/]|\/(?:Users|home|private|var|tmp)\/)[^\n]*?\1/gi,'[路径]')
  .replace(/(?:[A-Z]:[\\/]|\/(?:Users|home|private|var|tmp)\/)[^\s"'<>]+/gi,'[路径]')
  .replace(/\b(?:SECRET\w*|TOKEN\w*)\b/g,'[敏感字段]')
  .replace(/[A-Za-z0-9+/=_-]{64,}/g,'[长数据已隐藏]').slice(0,2000);
}
function errorRecord(error,secrets=[]){
 if(!error)return null;
 const out={message:sanitize(error.message||error,secrets)};
 if(typeof error.code==='string')out.code=sanitize(error.code,secrets).slice(0,80);
 if(Number.isInteger(error.exitCode))out.exitCode=error.exitCode;
 // Application call stack, not a native thread stack; label this distinction.
 if(typeof error.stack==='string')out.applicationStack=sanitize(error.stack,secrets);
 return out;
}
function safeSample(s){
 const out={};for(const k of ['at','pid','segment',...NUMBERS])if(finite(s?.[k]))out[k]=s[k];
 if(typeof s?.phase==='string'&&/^[a-z-]{1,40}$/.test(s.phase))out.phase=s.phase;
 if(Object.hasOwn(OPERATIONS,s?.operation))out.operation=s.operation;
 return out;
}
function execution(job,now=Date.now()){
 if(!job)return {code:'NO_TASK',title:'未取得生成任务',detail:'报告包含环境与检查错误，没有生成过程采样。'};
 const all=(job.samples||[]).filter(s=>!finite(job.segment)||(s.segment||0)===job.segment),last=job.native||all.at(-1),end=job.ended||now;
 const samples=all.filter(s=>s.pid===last?.pid&&(s.segment||0)===(last?.segment||0));
 const native=last?.diagnosticVersion===1,age=Number.isFinite(job.lastHeartbeatAt)?Math.max(0,end-job.lastHeartbeatAt):null;
 const op=last?.operation,opLabel=OPERATIONS[op]||job.phase,opMs=last?.operationMs;
 const gen=samples.filter(s=>s.diagnosticVersion===1&&finite(s.frames)&&finite(s.generationMs));
 const first=gen[0],frameSeconds=finite(last?.frames)?last.frames*.08:null;
 const dt=last?.generationMs-first?.generationMs,df=last?.frames-first?.frames;
 const validRate=dt>=10000&&df>=0;
 const fps=validRate?df/(dt/1000):null;
 const summary={operation:op,location:opLabel,operationSeconds:finite(opMs)?opMs/1000:null,
  frames:last?.frames,encodedAudioSeconds:frameSeconds,framesPerSecond:fps,
  computeSecondsPerAudioSecond:fps>0?12.5/fps:null,noFrameSeconds:finite(last?.frameAgeMs)?last.frameAgeMs/1000:null,heartbeatAgeSeconds:age===null?null:age/1000};
 let code='NEEDS_MORE_EVIDENCE',title='已保留失败现场，具体原因待分析',detail='';
 if(!native){code='MISSING_NATIVE_PROGRESS';title='此任务缺少原生步骤与真实帧进度记录';detail='旧版记录仅有资源占用。此版本开始的新任务才会记录具体计算点；旧错误仍保留。'}
 else if(age>10000){code='HEARTBEAT_LOST';title='引擎资源心跳中断';detail='最后收到心跳距结束 '+Math.round(age/1000)+' 秒；最后位置：'+opLabel+'。需区分进程退出、通信中断和引擎停滞。'}
 else if(op!=='idle'&&opMs>=30000&&(!finite(last.frameAgeMs)||last.frameAgeMs>=30000)){
  code='LONG_NATIVE_OPERATION';title='耗时集中在「'+opLabel+'」';
  detail='同一步骤已执行 '+Math.round(opMs/1000)+' 秒'+(job.phase==='generating'&&finite(last.frameAgeMs)?'，'+Math.round(last.frameAgeMs/1000)+' 秒没有新增语音帧':'')+'。这是执行位置证据，尚未证明死锁或硬件损坏。';
 }else if(validRate&&df>0){
  code=fps<12.5?'SLOW_FRAME_PROGRESS':'FRAME_PROGRESS';title=fps<12.5?'模型在推进，但语音编码速度低于实时':'语音帧持续推进';
  detail='实测 '+fps.toFixed(2)+' 帧/秒；生成 1 秒语音编码约需 '+(12.5/fps).toFixed(1)+' 秒计算，尚未计入波形解码。已生成 '+last.frames+' 帧（对应约 '+frameSeconds.toFixed(2)+' 秒编码，不代表已有可播放音频）。';
 }else if(finite(last?.frameAgeMs)&&last.frameAgeMs>=30000&&job.phase==='generating'){
  code='NO_FRAME_PROGRESS';title='连续 '+Math.round(last.frameAgeMs/1000)+' 秒没有新增语音帧';detail='最后位置：'+opLabel+'；资源心跳仍在。需结合计算耗时和错误分析，未直接判为 CPU 损坏或死锁。';
 }else {detail='最后位置：'+opLabel+'；尚无足够的连续进度数据，已附原始错误和资源记录。'}
 return {code,title,detail,...summary};
}
function diagnosticReport({version,hardware,reference,check,job,previousFailure,result,now=Date.now(),limited=false,reason=''}){
 const exec=execution(job,now),resources=verdict(job,hardware);
 const cleanJob=j=>j?{
  id:/^[\w-]{1,80}$/.test(j.id||'')?j.id:undefined,kind:j.kind,status:j.status,created:j.created,ended:j.ended,
  phase:j.phase,phaseAt:j.phaseAt,lastHeartbeatAt:j.lastHeartbeatAt,textChars:j.textChars,exitCode:j.exitCode,
  computeMode:j.computeMode,backend:j.backend,deviceName:sanitize(j.deviceName).slice(0,160),
  exitHex:Number.isInteger(j.exitCode)?'0x'+(j.exitCode>>>0).toString(16).padStart(8,'0'):undefined,
  termination:j.termination,error:j.error?errorRecord({message:j.error.message,code:j.error.code,stack:j.error.applicationStack,exitCode:j.error.exitCode}):null,
  spans:j.spans,audio:j.audio,native:j.native?safeSample(j.native):null,
  logs:(j.logs||[]).slice(-60).map(x=>({at:x.at,message:sanitize(x.message)})),
  timeline:(j.timeline||[]).slice(-100).map(x=>({at:x.at,phase:x.phase,chunk:x.chunk,chunks:x.chunks})),
  samples:(j.samples||[]).slice(-180).map(safeSample)
 }:null;
 const data={schema:'VOICE_DIAG_V1',appVersion:version,recordedAt:new Date(now).toISOString(),limited,reason,
  result:{title:result.title,detail:result.detail,cpu:result.cpu,memory:result.memory,advice:result.advice,outcome:result.outcome},
  execution:exec,hardware,reference:{present:!!reference,seconds:reference?.seconds,hasTranscript:!!reference?.refText},
  checks:check,resources,task:cleanJob(job),previousFailure:previousFailure?.id!==job?.id?cleanJob(previousFailure):null,
  limits:['帧数来自真实语音编码 append，不是取消回调次数；每帧 0.08 秒编码，不代表可播放 WAV。',
   '资源采样通常间隔 2 秒；CPU 指令兼容、容量压力、执行卡点分别判断。',
   '未采集 CPU 温度/频率、内存带宽、磁盘队列、原生线程栈；缺少这些证据时不武断指定硬件根因。',
   '未包含合成文本、参考录音、账号配置；错误消息已脱敏。']};
 return ['2CatPrice 语音诊断报告 '+version,'结论：'+result.title,'执行情况：'+exec.title,exec.detail,
  'CPU：'+result.cpu.title,'内存：'+result.memory.title,
  job?.error?.message?'原始错误（脱敏）：'+job.error.message:'原始错误：'+(limited?'检查观察到期时引擎尚未返回错误；没有编造异常码。':'未收到错误文本；见退出状态和音频校验。'),
  '将以下完整内容复制发送。BEGIN VOICE_DIAG_V1',JSON.stringify(data),'END VOICE_DIAG_V1'].join('\n');
}
module.exports={OPERATIONS,NUMBERS,sanitize,errorRecord,safeSample,execution,diagnosticReport};
