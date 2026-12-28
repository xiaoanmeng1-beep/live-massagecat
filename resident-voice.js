'use strict';
const {spawn}=require('node:child_process'),path=require('node:path'),readline=require('node:readline');
const {VoiceCapacity}=require('./voice-capacity');
const {isCudaMode}=require('./voice-compute');
const {sanitize}=require('./voice-health-report');
const {QUOTES_PER_REPLY}=require('./app/live-voice');
const {randomUUID}=require('node:crypto');
const {nativeReferenceId,nativeRequest}=require('./app/tts/windows-reference');
// Only an actual board card has a positive ID. A follow-up can use the
// male quote voice without a card and still belongs to the reply line.
const isPrice=job=>Number.isSafeInteger(job.req.quoteId)&&job.req.quoteId>0;
const expired=job=>Number.isFinite(job.req.deadline)&&Date.now()>=job.req.deadline;
const interrupted=()=>Object.assign(Error('已取消'),{cancelled:true});
const profileKey=req=>req.engine==='base'?JSON.stringify(['base',req.refDb,req.refId,req.refText||'',req.computeMode||'cpu',req.refWindow]):req.engine;
class Lane{
  constructor(lib,notify,spawnChild=spawn){this.spawnChild=spawnChild;this.lib=lib;this.notify=notify;this.child=null;this.job=null;this.loaded=null}
  start(){
    if(this.child)return;
    const script=path.join(__dirname,'app','tts','resident.py').replace(/\.asar([/\\])/i,'.asar.unpacked$1');
    this.nativeWin=process.platform==='win32'&&typeof this.lib.windowsWorker==='function';
    // The two Windows slots share one stdin, one stdout reader and one model.
    const lanes=this.peers||[this],refs=new Set();
    const args=this.nativeWin?this.lib.compute?.args(this.computeMode)||[]:[];
    const c=this.nativeWin?this.spawnChild(this.lib.windowsWorker(),this.peers?[...args,'--batch=2']:args,{cwd:this.lib.engine,stdio:['pipe','pipe','pipe'],windowsHide:true}):
      this.spawnChild(this.lib.python(),['-B','-u',script,this.lib.engine],{stdio:['pipe','pipe','pipe'],windowsHide:true});
    for(const l of lanes){
      l.child=c;l.nativeWin=this.nativeWin;l.winRefs=refs;l.computeMode=this.computeMode;
    }
    c.stderr.on('data',d=>{
      if(this.child!==c)return;
      // Native stderr has no request ID. Never attach another user's log
      // to a task; per-ID diagnostics arrive in the JSON channel instead.
      if(lanes.length===1&&this.job)this.readLog(d);
    });
    const lost=(code,signal)=>{
      if(this.child!==c)return;
      for(const l of lanes){l.child=null;l.loaded=null;l.profile=null}
      const pending=lanes.filter(l=>l.job).map(l=>[l,l.job]);
      for(const [l,job] of pending){
        if(l.job!==job)continue;
        l.flushLogs();
        if(!l.timeoutKilled)l.lib.health?.terminating?.(job.req.id,code instanceof Error?'spawn-error':'process-exit',signal);
        const err=code instanceof Error?code:Error(l.timeoutKilled?'语音任务执行超时（6分钟）':l.lastStderr||'本地语音进程已退出');
        if(Number.isInteger(code))err.exitCode=code;
        l.finish(err);
      }
    };
    const fail=err=>{if(this.child===c){c.kill('SIGTERM');lost(err)}};
    c.stdin.on('error',fail);c.on('error',lost);c.on('exit',lost);
    readline.createInterface({input:c.stdout}).on('line',line=>{
      if(this.child!==c)return;let m;try{m=JSON.parse(line)}catch{return}
      const lane=lanes.find(l=>l.job&&l.job.req.id===m.id);
      if(lane)lane.message(m,fail);
    });
  }
  readLog(d){
    this.stderrPending+=d.toString();
    let n;while((n=this.stderrPending.indexOf('\n'))>=0){const line=this.stderrPending.slice(0,n);this.stderrPending=this.stderrPending.slice(n+1);this.captureLog(line)}
    if(this.stderrPending.length>65536)this.stderrPending='[超长日志已省略]';
  }
  message(m,fail){
    const job=this.job;
    if(m.backend){
      this.lib.compute?.observed(m.backend);this.lib.health?.backend(job.req.id,m.backend);
      if(isCudaMode(job.req.computeMode)&&m.backend.device!=='CUDA0')
        fail(Error('显卡模式实际返回了非 CUDA 后端，已停止本次任务，请重新安装显卡引擎。'));
      else if(this.peers&&m.backend.batchLimit!==2)
        fail(Error('当前显卡引擎不支持双条合成，请更新 Windows 语音引擎。'));
      return;
    }
    if(m.health){this.lib.health?.telemetry(job.req.id,m.health);return}
    if(m.stage){this.lib.health?.phase(job.req.id,m.stage,{tokens:m.tokens});if(!job.cancelled&&!job.yielded)job.progress?.(m.stage,m.tokens);return}
    if(this.timeoutKilled){this.winRefs.clear();this.finish(Error('语音任务执行超时（6分钟）'))}
    else if(m.cancelled||job.cancelled){this.winRefs.clear();this.finish(interrupted())}
    else if(m.error){this.winRefs.clear();this.lib.health?.terminating(job.req.id,'native-error');this.finish(Error(m.error))}
    else if(m.done===true||typeof m.wav==='string'){
      // Never guess the native LRU: a cancelled switch can still evict a
      // slot. Older Windows workers acknowledge only the current source.
      if(this.nativeWin){
        this.winRefs.clear();
        for(const id of Array.isArray(m.refs)?m.refs.slice(0,2):[nativeReferenceId(job.req)])this.winRefs.add(id);
      }
      this.loaded=job.req.engine;this.profile=profileKey(job.req);this.finish(null,m.wav?Buffer.from(m.wav,'base64'):null)
    }
  }
  begin(job){
    const mode=job.req.computeMode||this.lib.compute?.mode||'cpu';
    if(this.child&&this.computeMode!==mode)this.close();
    this.computeMode=mode;
    this.job=job;this.timeoutKilled=false;this.stderrPending='';this.lastStderr='';
    this.lib.health?.queued(job.req);this.lib.health?.phase(job.req.id,'starting');
    try{this.start();this.lib.health?.phase(job.req.id,'starting',{pid:this.child?.pid});if(this.loaded!==job.req.engine)this.loaded=null;
      if(this.profile!==profileKey(job.req))this.profile=null;
      this.timer=setTimeout(()=>{
        this.timeoutKilled=true;this.flushLogs();
        this.lib.health?.terminating(job.req.id,'execution-timeout',this.peers?'cancel':'SIGKILL');
        if(this.peers)this.abort();else this.child?.kill('SIGKILL');
      },360000);this.timer.unref();
      // A sibling may be replacing a voice. Send the waveform on concurrent
      // submissions; embeddings are still reused on the native side.
      const concurrent=this.peers?.some(l=>l!==this&&l.job);
      const payload=this.nativeWin?nativeRequest(job.req,this.winRefs,id=>this.lib.referenceAudio(id),concurrent):job.req;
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
    const watchdog=()=>{
      if(this.child!==c||this.job!==job)return;
      // Do not kill a healthy sibling during a long prefill or codec step.
      if(this.peers?.some(l=>l!==this&&l.job&&!l.job.cancelled&&!l.timeoutKilled)){
        this.abortTimer=setTimeout(watchdog,4000);this.abortTimer.unref();return;
      }
      c.kill('SIGKILL');
    };
    clearTimeout(this.abortTimer);this.abortTimer=setTimeout(watchdog,4000);this.abortTimer.unref();
  }
  close(){
    clearTimeout(this.timer);clearTimeout(this.abortTimer);this.job=null;
    const c=this.child;this.child=null;this.loaded=null;this.profile=null;
    if(!c)return;
    // One shared process: detach both readers before closing its pipe once.
    for(const peer of this.peers||[])if(peer.child===c)peer.child=null;
    c.stdin.end();c.kill('SIGTERM');
  }
}
class ResidentVoice{
  constructor(lib,{makeLane=notify=>new Lane(lib,notify),idleMs=30000,capacity=new VoiceCapacity(),maxChannels=1,cooldownMs=120000,log=()=>{}}={}){
    this.lib=lib;
    this.sharedWin=process.platform==='win32'&&typeof lib?.windowsWorker==='function';
    this.makeLane=()=>makeLane((j,e,b)=>this.done(j,e,b));this.lanes=[this.makeLane()];this.queue=[];this.idleMs=idleMs;this.closed=false;
    Object.assign(this,{capacity,cooldownMs,log,blockedUntil:0,misses:0,needsSuccess:false,attemptedProfile:null});
    this.maxChannels=1;this.quoteRun=0;
    if(maxChannels===2)this.setMaxChannels(2);
  }
  channelStatus(){
    const max=this.maxChannels,count=this.lanes.length;
    if(this.sharedWin)return {max,count,sharedModel:true,reason:max===count?'':'当前任务完成后生效'};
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
      if(this.sharedWin){this.pump();return this.channelStatus()}
      if(n===1){this.capacity.close();this.retire('手动切换为单通道')}
      else{this.attemptedProfile=null;this.capacity.start(()=>this.pump())}
      this.pump();
    }
    return this.channelStatus();
  }
  canOpen(){return !this.sharedWin&&this.maxChannels===2&&!this.needsSuccess&&Date.now()>=this.blockedUntil&&this.capacity.read().open}
  resetWindowsWorker(){
    if(!this.sharedWin||this.closed||this.active||this.queue.length)throw Error('请等当前语音生成结束再切换');
    // An idle child, warm profile and both embedding IDs belong to the old DLL.
    for(const lane of this.lanes)lane.close();
    this.warmReq=null;
    this.lanes=Array.from({length:this.maxChannels},()=>this.makeLane());
    if(this.maxChannels===2)for(const lane of this.lanes)lane.peers=this.lanes;
  }
  resizeWindows(){
    if(this.maxChannels===this.lanes.length)return true;
    // qt_init sizes KV slots once. Drain in-flight work before replacing
    // the single handle. Waiting requests retain their deadlines and order.
    if(this.active){this.publishChannels();return false}
    this.lanes[0].close();
    this.lanes=Array.from({length:this.maxChannels},()=>this.makeLane());
    if(this.maxChannels===2)for(const lane of this.lanes)lane.peers=this.lanes;
    return true;
  }
  openHelper(){
    const helper=this.makeLane();this.lanes.push(helper);this.misses=0;
    this.log('语音辅助通道已启动');return helper;
  }
  retire(reason,fault=false){
    if(this.sharedWin||this.lanes.length!==2)return;
    clearTimeout(this.idleTimer);this.idleTimer=null;
    const helper=this.lanes.pop(),j=helper.job;helper.close();this.misses=0;
    if(fault){this.faultReason=reason;this.blockedUntil=Date.now()+this.cooldownMs;this.needsSuccess=true}
    if(j&&!j.internal){
      if(j.cancelled||expired(j))j.reject(interrupted());
      else{j.budget?.pause();j.ran+=Date.now()-j.started;j.started=null;j.yielded=false;this.queue.unshift(j)}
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
  yieldWaitingReply(ids){
    // Never abort a running lane. A migrated take and an acoustic retry
    // both keep turnTaken, even if they happen to be in the queue again.
    const i=this.queue.findIndex(j=>Number.isFinite(j.budget?.replyStartBy)&&
      !j.budget.turnTaken&&ids.includes(j.req.id));
    if(i<0)return false;
    const [job]=this.queue.splice(i,1);
    const error=Object.assign(interrupted(),{yieldedReply:true});
    this.lib?.health?.finish(job.req.id,error);job.reject(error);this.pump();
    return true;
  }
  run(req,priority,progress,budget){
    if(this.closed)return Promise.reject(interrupted());
    if(req.warm&&this.lanes[0].profile===profileKey(req)&&!this.lanes[0].job)return Promise.resolve(null);
    this.lib?.health?.queued(req);
    return new Promise((resolve,reject)=>{this.queue.push({req,priority,progress,budget,resolve,reject,queued:Date.now(),ran:0});this.pump()});
  }
  pump(){
    if(this.closed)return;
    if(this.sharedWin){
      if(!this.resizeWindows())return;
    }else{
      const cap=this.capacity.read();
      if(this.lanes.length===2&&!cap.keep)this.retire(cap.reason,true);
    }
    this.queue.sort((a,b)=>a.priority-b.priority);
    while(this.queue.length){
      // Keep quote order and 2:1 turns. The renderer already selects the
      // newest short-lived reply. Don't bury it behind older undated
      // clarification/name jobs in the worker queue and let it expire.
      if(this.queue[0].priority===0){
        const priceTurn=this.quoteRun<QUOTES_PER_REPLY;
        if(isPrice(this.queue[0])!==priceTurn){
          const index=this.queue.findIndex(j=>j.priority===0&&isPrice(j)===priceTurn);
          if(index>0)this.queue.unshift(this.queue.splice(index,1)[0]);
        }
        const head=this.queue[0];
        if(!isPrice(head)&&!head.budget?.started){
          const due=this.queue.findIndex(j=>j.priority===0&&!isPrice(j)&&
            Number.isFinite(j.budget?.replyStartBy)&&!j.budget.started&&!j.budget.expired()&&j.queued>=head.queued);
          if(due>0)this.queue.unshift(this.queue.splice(due,1)[0]);
        }
      }
      const first=this.queue[0];
      if(Number.isFinite(first.budget?.replyStartBy)&&first.budget.expired()){
        this.queue.shift();this.lib?.health?.finish(first.req.id,interrupted());first.reject(interrupted());continue;
      }
      if(expired(first)){this.queue.shift();this.lib?.health?.finish(first.req.id,interrupted(),{timedOut:true});first.reject(interrupted());this.deadlineMiss(first);continue}
      // A queued request may outlive a source replacement. A cached waveform
      // must not make a reference ID valid again after it left the database.
      if(first.req.engine==='base'&&first.req.refId&&this.lib&&!(this.lib.hasReference?.(first.req.refId)??(first.req.refId===this.lib.reference?.id))){
        this.queue.shift();this.lib?.health?.finish(first.req.id,Error('参考录音已更换'));first.reject(Error('参考录音已更换，请使用当前声音来源'));continue;
      }
      const warming=this.lanes.some(l=>l.job?.req.warm&&l.job.req.engine===first.req.engine);
      if(this.sharedWin&&this.lanes.length===2&&(warming||(first.req.warm&&this.active)))break;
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
      const job=this.queue.shift();job.started=Date.now();job.primary=lane===this.lanes[0];
      // A quality retry reuses the budget; a lane migration reuses the job.
      const turn=job.budget||job;
      if(job.priority===0&&!turn.turnTaken){
        turn.turnTaken=true;
        this.quoteRun=isPrice(job)?Math.min(QUOTES_PER_REPLY,this.quoteRun+1):0;
      }
      job.budget?.start(job.req);
      lane.begin(job);
    }
    if(!this.queue.length&&!this.lanes.some(l=>l.job?.priority===0))this.quoteRun=0;
    // Prepare the optional worker separately after the primary's explicit
    // startup warm-up, only once per profile and only with real headroom.
    if(this.lanes.length===1&&this.warmReq&&(!this.warmReq.refId||!this.lib||(this.lib.hasReference?.(this.warmReq.refId)??(this.lib.reference?.id===this.warmReq.refId)))&&!this.queue.length&&!this.active&&this.attemptedProfile!==profileKey(this.warmReq)&&this.canOpen()){
      this.attemptedProfile=profileKey(this.warmReq);
      this.openHelper().begin({req:{...this.warmReq,id:randomUUID()},internal:true,priority:2});
    }
    if(!this.sharedWin&&this.lanes.length===2&&!this.lanes[1].job&&!this.idleTimer){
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
      if(job.yielded&&!job.cancelled&&!this.closed&&!expired(job)){job.budget?.pause();job.yielded=false;this.queue.push(job)}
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
