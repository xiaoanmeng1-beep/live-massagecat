'use strict';
const {spawn}=require('node:child_process'),path=require('node:path'),readline=require('node:readline');
const {VoiceCapacity}=require('./voice-capacity');
const {sanitize}=require('./voice-health-report');
const {randomUUID}=require('node:crypto');
const expired=job=>Number.isFinite(job.req.deadline)&&Date.now()>=job.req.deadline;
const interrupted=()=>Object.assign(Error('已取消'),{cancelled:true});
const profileKey=req=>req.engine==='base'?JSON.stringify(['base',req.refDb,req.refId,req.refText||'',req.computeMode||'cpu']):req.engine;
class Lane{
  constructor(lib,notify,spawnChild=spawn){this.spawnChild=spawnChild;this.lib=lib;this.notify=notify;this.child=null;this.job=null;this.loaded=null}
  start(){
    if(this.child)return;
    const script=path.join(__dirname,'app','tts','resident.py').replace(/\.asar([/\\])/i,'.asar.unpacked$1');
    this.nativeWin=process.platform==='win32'&&typeof this.lib.windowsWorker==='function';
    this.winRef=null;
    const c=this.nativeWin?this.spawnChild(this.lib.windowsWorker(),this.lib.compute?.args(this.computeMode)||[],{cwd:this.lib.engine,stdio:['pipe','pipe','pipe'],windowsHide:true}):
      this.spawnChild(this.lib.python(),['-B','-u',script,this.lib.engine],{stdio:['pipe','pipe','pipe'],windowsHide:true});
    this.child=c;
    c.stderr.on('data',d=>{if(this.child!==c||!this.job)return;
      this.stderrPending+=d.toString();
      let n;while((n=this.stderrPending.indexOf('\n'))>=0){const line=this.stderrPending.slice(0,n);this.stderrPending=this.stderrPending.slice(n+1);this.captureLog(line)}
      if(this.stderrPending.length>65536)this.stderrPending='[超长日志已省略]';
    });c.stdin.on('error',()=>{});
    const lost=(code,signal)=>{if(this.child!==c)return;this.flushLogs();this.child=null;this.loaded=null;this.profile=null;
      if(!this.timeoutKilled)this.lib.health?.terminating(this.job?.req.id,code instanceof Error?'spawn-error':'process-exit',signal);
      const err=code instanceof Error?code:Error(this.timeoutKilled?'语音任务执行超时（6分钟）':this.lastStderr||'本地语音进程已退出');if(Number.isInteger(code))err.exitCode=code;this.finish(err)};
    c.on('error',lost);c.on('exit',lost);
    readline.createInterface({input:c.stdout}).on('line',line=>{
      if(this.child!==c)return;let m;try{m=JSON.parse(line)}catch{return}
      const job=this.job;if(!job||job.req.id!==m.id)return;
      if(m.backend){
        this.lib.compute?.observed(m.backend);this.lib.health?.backend(job.req.id,m.backend);
        if(job.req.computeMode==='cuda'&&m.backend.device!=='CUDA0'){
          this.child=null;this.loaded=null;this.profile=null;c.kill('SIGTERM');
          this.finish(Error('显卡模式实际返回了非 CUDA 后端，已停止本次任务，请重新安装显卡引擎。'));
        }
        return;
      }
      if(m.health){this.lib.health?.telemetry(job.req.id,m.health);return}
      if(m.stage){this.lib.health?.phase(job.req.id,m.stage,{tokens:m.tokens});if(!job.cancelled&&!job.yielded)job.progress?.(m.stage,m.tokens);return}
      if(m.cancelled||job.cancelled)this.finish(interrupted());
      else if(m.error){this.winRef=null;this.lib.health?.terminating(job.req.id,'native-error');this.finish(Error(m.error))}
      else if(m.done===true||typeof m.wav==='string'){this.winRef=job.req.refId;this.loaded=job.req.engine;this.profile=profileKey(job.req);this.finish(null,m.wav?Buffer.from(m.wav,'base64'):null)}
    });
  }
  begin(job){
    const mode=job.req.computeMode||'cpu';
    if(this.child&&this.computeMode!==mode)this.close();
    this.computeMode=mode;
    this.job=job;this.timeoutKilled=false;this.stderrPending='';this.lastStderr='';
    this.lib.health?.queued(job.req);this.lib.health?.phase(job.req.id,'starting');
    try{this.start();this.lib.health?.phase(job.req.id,'starting',{pid:this.child?.pid});if(this.loaded!==job.req.engine)this.loaded=null;
      if(this.profile!==profileKey(job.req))this.profile=null;
      this.timer=setTimeout(()=>{this.timeoutKilled=true;this.flushLogs();this.lib.health?.terminating(job.req.id,'execution-timeout','SIGKILL');this.child?.kill('SIGKILL')},360000);this.timer.unref();
      const payload=this.nativeWin&&this.winRef!==job.req.refId?{...job.req,refWav:this.lib.referenceAudio(job.req.refId).toString('base64')}:job.req;
      this.child.stdin.write(JSON.stringify(payload)+'\n');
    }catch(e){this.finish(e)}
  }
  captureLog(line){if(!this.job)return;this.lib.health?.nativeLog(this.job.req.id,line);
    if(line.trim())this.lastStderr=sanitize(line,[this.job.req.text,this.job.req.refText,this.lib.reference?.refText,this.lib.engine]);}
  flushLogs(){if(this.stderrPending)this.captureLog(this.stderrPending);this.stderrPending=''}
  finish(err,bytes){const job=this.job;if(!job)return;this.flushLogs();this.job=null;clearTimeout(this.timer);clearTimeout(this.abortTimer);this.notify(job,err,bytes)}
  abort(){
    const job=this.job,c=this.child;if(!job||!c)return;
    c.stdin.write(JSON.stringify({cancel:job.req.id})+'\n');
    // A wedged decoder may never reach its cooperative cancellation check.
    clearTimeout(this.abortTimer);this.abortTimer=setTimeout(()=>{if(this.child===c&&this.job===job)c.kill('SIGKILL')},4000);this.abortTimer.unref();
  }
  close(){clearTimeout(this.timer);clearTimeout(this.abortTimer);this.job=null;const c=this.child;this.child=null;this.loaded=null;this.profile=null;c?.stdin.end();c?.kill('SIGTERM')}
}
class ResidentVoice{
  constructor(lib,{makeLane=notify=>new Lane(lib,notify),idleMs=30000,capacity=new VoiceCapacity(),maxChannels=1,cooldownMs=120000,log=()=>{}}={}){
    this.lib=lib;
    this.makeLane=()=>makeLane((j,e,b)=>this.done(j,e,b));this.lanes=[this.makeLane()];this.queue=[];this.idleMs=idleMs;this.closed=false;
    Object.assign(this,{capacity,cooldownMs,log,blockedUntil:0,misses:0,needsSuccess:false,attemptedProfile:null});
    this.maxChannels=1;
    if(maxChannels===2)this.setMaxChannels(2);
  }
  channelStatus(){
    const max=this.maxChannels,count=this.lanes.length;
    let reason='';
    if(max===2&&count===1){
      const cap=this.capacity.read();
      if(Date.now()<this.blockedUntil||this.needsSuccess)reason=this.faultReason+'，等待恢复';
      else if(!cap.open)reason=cap.reason;
      else reason='按需启用第二条';
    }
    return {max,count,reason};
  }
  publishChannels(){
    if(!this.onChannels)return;
    const status=this.channelStatus(),key=JSON.stringify(status);
    if(key!==this.lastStatus){this.lastStatus=key;this.onChannels(status)}
  }
  setMaxChannels(n){
    if(n!==1&&n!==2)throw Error('合成通道数只能选 1 或 2');
    if(this.closed)throw Error('语音引擎已关闭');
    if(n!==this.maxChannels){
      this.maxChannels=n;
      if(n===1){this.capacity.close();this.retire('手动切换为单通道')}
      else{this.attemptedProfile=null;this.capacity.start(()=>this.pump())}
      this.pump();
    }
    return this.channelStatus();
  }
  canOpen(){return this.maxChannels===2&&!this.needsSuccess&&Date.now()>=this.blockedUntil&&this.capacity.read().open}
  openHelper(){
    const helper=this.makeLane();this.lanes.push(helper);this.misses=0;
    this.log('语音辅助通道已启动');return helper;
  }
  retire(reason,fault=false){
    if(this.lanes.length!==2)return;
    clearTimeout(this.idleTimer);this.idleTimer=null;
    const helper=this.lanes.pop(),j=helper.job;helper.close();this.misses=0;
    if(fault){this.faultReason=reason;this.blockedUntil=Date.now()+this.cooldownMs;this.needsSuccess=true}
    if(j&&!j.internal){
      if(j.cancelled||expired(j))j.reject(interrupted());
      else{j.ran+=Date.now()-j.started;j.started=null;j.yielded=false;this.queue.unshift(j)}
    }
    this.log('语音辅助通道已回收',{原因:reason});
  }
  record(job,stage){
    if(!Number.isFinite(job.req.deadline))return;
    const now=Date.now(),running=job.ran+(job.started!=null?now-job.started:0);
    this.log('报价合成引擎：'+stage,{报价ID:job.req.quoteId,通道:job.primary==null?'未执行':job.primary?'主':'辅助',
      等待毫秒:Math.max(0,now-job.queued-running),执行毫秒:running});
  }
  deadlineMiss(job){
    if(job.counted||!expired(job))return;
    job.counted=true;this.record(job,'超时');
    if(this.lanes.length===2&&++this.misses>=2)this.retire('连续两笔报价超过合成时限',true);
  }
  get child(){return this.lanes[0]?.child}
  get active(){return this.lanes.find(l=>l.job)?.job}
  run(req,priority,progress){
    if(this.closed)return Promise.reject(interrupted());
    if(req.warm&&this.lanes[0].profile===profileKey(req)&&!this.lanes[0].job)return Promise.resolve(null);
    this.lib?.health?.queued(req);
    return new Promise((resolve,reject)=>{this.queue.push({req,priority,progress,resolve,reject,queued:Date.now(),ran:0});this.pump()});
  }
  pump(){
    if(this.closed)return;
    const cap=this.capacity.read();
    if(this.lanes.length===2&&!cap.keep)this.retire(cap.reason,true);
    this.queue.sort((a,b)=>a.priority-b.priority);
    while(this.queue.length){
      const first=this.queue[0];
      if(expired(first)){this.queue.shift();this.lib?.health?.finish(first.req.id,interrupted(),{timedOut:true});first.reject(interrupted());this.deadlineMiss(first);continue}
      // A queued request may outlive a source replacement. A cached waveform
      // must not make a reference ID valid again after it left the database.
      if(first.req.engine==='base'&&first.req.refId&&this.lib&&first.req.refId!==this.lib.reference?.id){
        this.queue.shift();this.lib?.health?.finish(first.req.id,Error('参考录音已更换'));first.reject(Error('参考录音已更换，请使用当前声音来源'));continue;
      }
      const warming=this.lanes.some(l=>l.job?.req.warm&&l.job.req.engine===first.req.engine);
      let lane=this.lanes.find(l=>!l.job&&l.profile===profileKey(first.req))||
        this.lanes.find(l=>!l.job&&l.loaded===first.req.engine)||this.lanes.find(l=>!l.job);
      if(first.req.warm){
        // Explicit preheat belongs to the permanent worker, not a helper that
        // is about to be retired. Higher-priority jobs still outrank it.
        if(this.lanes[0].job)break;
        lane=this.lanes[0];
      }
      // A warm-up followed by a single task isn't a backlog of independent clips.
      if(!lane&&this.lanes.length===1&&!first.req.warm&&!warming&&!this.lanes[0].job.cancelled&&this.canOpen()){
        lane=this.openHelper();
      }
      if(!lane){
        if(first.priority===0&&!this.lanes.some(l=>l.job?.yielded||l.job?.cancelled)){
          const busy=this.lanes.filter(l=>l.job&&!l.job.req.warm&&l.job.priority>0).sort((a,b)=>b.job.priority-a.job.priority)[0];
          if(busy){busy.job.yielded=true;this.lib?.health?.phase(busy.job.req.id,'waiting');busy.job.progress?.('waiting',0);busy.abort()}
        }
        break;
      }
      if(lane===this.lanes[1]){clearTimeout(this.idleTimer);this.idleTimer=null}
      const job=this.queue.shift();job.started=Date.now();job.primary=lane===this.lanes[0];lane.begin(job);
    }
    // Prepare the optional worker separately after the primary's explicit
    // startup warm-up, only once per profile and only with real headroom.
    if(this.lanes.length===1&&this.warmReq&&(!this.warmReq.refId||!this.lib||this.lib.reference?.id===this.warmReq.refId)&&!this.queue.length&&!this.active&&this.attemptedProfile!==profileKey(this.warmReq)&&this.canOpen()){
      this.attemptedProfile=profileKey(this.warmReq);
      this.openHelper().begin({req:{...this.warmReq,id:randomUUID()},internal:true,priority:2});
    }
    if(this.lanes.length===2&&!this.lanes[1].job&&!this.idleTimer){
      this.idleTimer=setTimeout(()=>{this.idleTimer=null;if(this.lanes.length===2&&!this.lanes[1].job){this.retire('辅助通道空闲');this.publishChannels()}},this.idleMs);
      this.idleTimer.unref();
    }
    this.publishChannels();
  }
  done(job,error,bytes){
    if(!job.yielded||job.cancelled||expired(job))this.lib?.health?.finish(job.req.id,job.cancelled?interrupted():error,{exitCode:error?.exitCode,timedOut:expired(job),bytes});
    if(job.internal){
      if(error)this.retire('辅助通道预热失败',true);
    }else{
      if(job.primary&&job.req.warm&&!job.cancelled&&!error)this.warmReq=job.req;
      if(job.started!=null){job.ran+=Date.now()-job.started;job.started=null}
      if(expired(job))this.deadlineMiss(job);
      if(job.yielded&&!job.cancelled&&!this.closed&&!expired(job)){job.yielded=false;this.queue.push(job)}
      else if(job.cancelled||expired(job))job.reject(interrupted());
      else if(error){job.reject(error);if(!job.primary)this.retire('辅助通道生成失败',true)}
      else{
        if(job.priority===0){this.misses=0;if(job.primary)this.needsSuccess=false}
        this.record(job,'完成');job.resolve(bytes);
      }
    }
    this.pump();
  }
  cancel(id){
    const i=this.queue.findIndex(j=>j.req.id===id);
    if(i>=0){const [j]=this.queue.splice(i,1);this.lib?.health?.finish(id,interrupted(),{timedOut:expired(j)});j.reject(interrupted());this.deadlineMiss(j);this.pump();return}
    const lane=this.lanes.find(l=>l.job?.req.id===id),j=lane?.job;
    if(j&&!j.cancelled){j.cancelled=true;this.deadlineMiss(j);if(lane.job===j)lane.abort();this.pump()}
  }
  close(){if(this.closed)return;this.closed=true;clearTimeout(this.idleTimer);this.capacity.close();
    for(const job of this.queue.splice(0)){this.lib?.health?.finish(job.req.id,interrupted());job.reject(interrupted())}
    for(const lane of this.lanes){if(lane.job)this.lib?.health?.finish(lane.job.req.id,interrupted());lane.job?.reject?.(interrupted());lane.close()}
  }
}
module.exports=ResidentVoice;
module.exports.profileKey=profileKey;
module.exports.Lane=Lane;
