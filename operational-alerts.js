'use strict';
const path=require('node:path'), fs=require('node:fs');
const {fork}=require('node:child_process');

function accountObserver(send){
  const states=new Map();
  return (provider, accounts, probe)=>{
    const previous=states.get(provider)||new Map(), next=new Map();
    for(const a of accounts){
      const s=previous.get(a.id)||{verified:false,expired:false,challenge:false};
      next.set(a.id,s);
      if(a.status==='authenticated'){s.verified=true;s.expired=false;s.challenge=false;}
      const lostLogin=probe?.anonymousId===a.id && (probe.hadSession || s.verified);
      if(!s.expired && (lostLogin || a.status==='expired'||(s.verified && a.status==='signed-out'))){
        s.expired=true;send(provider+'｜'+a.label+' 登录已失效，请重新登录。');
      }
      if(a.status==='verification-required' && !s.challenge){
        s.challenge=true;send(provider+'｜'+a.label+' 需要人工验证，请打开账号面板处理。');
      }
    }
    states.set(provider,next);
  };
}
function quoteVoiceAlert(p){
  const timedOut=p.stage==='取消' && p.reasonCode==='SYNTH_TIMEOUT';
  if(!timedOut && p.stage!=='合成失败')return '';
  // Worker errors can contain user paths and raw model stderr; never forward those.
  const reason=timedOut?(/^生成超过 \d+ 秒$/.test(p.reason)?p.reason:'合成超时'):['未返回音频','本机未安装所选语音模型','请先在声音来源选择参考 WAV','参考录音已更换']
    .find(s=>String(p.reason||'').includes(s))||'语音引擎报错，详情见本机日志';
  return '报价 #'+p.quoteId+' 语音生成失败：'+reason+'。本条未播报。';
}

// Arm only after this room has actually been listened to. No comment-count or
// idle-time heuristic: a quiet but readable room is healthy.
function captureObserver(alert, later=setTimeout, clear=clearTimeout){
  let room='', armed=false, reported=false, timer=null;
  function cancel(){ if(timer!==null){clear(timer);timer=null;} }
  function select(next){
    if(room===next)return;
    cancel();room=next;armed=false;reported=false;
  }
  return {select, status(status, socketOpen){
    if(!room)return;
    const proc=status.process, capture=proc?.capture;
    // The collector can also switch rooms via its local room file.
    if(capture?.phase==='opening' && capture.room===proc.room && capture.room!==room)select(capture.room);
    const same=capture?.room===room;
    if(same && ['offline','ended','not-found'].includes(capture.phase)){
      cancel();armed=false;reported=false;return;
    }
    const listening=same && capture.phase==='listening';
    if(socketOpen && proc?.state==='running' && (listening || (armed && same && capture.readable))){
      cancel();armed=true;
      if(reported){reported=false;alert('抖音评论采集已恢复｜直播间 '+room+' 已重新连通并恢复读取。');}
    }else if(armed && !reported && timer===null){
      timer=later(()=>{
        timer=null;reported=true;
        alert('抖音评论采集中断｜直播间 '+room+' 连续 30 秒未恢复，请检查采集窗口和连接。');
      },30000);
      timer.unref?.();
    }
  }};
}

function queueObserver(alert){
  const reasons={AUTH_REQUIRED:'没有已登录的可用账号',NO_ACCOUNT:'没有可用账号',
    CAPTCHA_REQUIRED:'账号需要人工验证',RATE_LIMITED:'报价受限，等待冷却或账号恢复'};
  let interrupted=false;
  return event=>{
    if(event.type==='blocked' && !interrupted){
      interrupted=true;
      alert('直播报价队列已暂停｜'+reasons[event.code]+'；还有 '+event.waiting+' 台车等待报价（含队首）。');
    }else if(event.type==='priced' && interrupted){
      interrupted=false;
      alert('直播报价队列已恢复｜报价 #'+event.id+' 已取得有效价格。');
    }
  };
}

function startMonitor(directory,log){
  const file=path.join(directory,'feishu-alerts.json');
  if(!fs.existsSync(file)){log('未配置飞书告警');return null;}
  const worker=path.join(__dirname,'feishu-worker.js').replace('app.asar'+path.sep,'app.asar.unpacked'+path.sep);
  let child;
  try{child=fork(worker,[file],{cwd:directory,execArgv:[],env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},
    stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});}
  catch{log('启动飞书告警进程失败');return null;}
  let closed=false,window=null,rendererGone=false;
  const send=m=>{try{if(!closed&&child.connected)child.send(m,()=>{});}catch{/* Shutdown race: do not interrupt quoting. */}};
  const alert=text=>{if(text)send({type:'alert',text,at:Date.now()});};
  const capture=captureObserver(alert);
  function ping(){
    send({type:'beat'});
    if(!rendererGone && window && !window.isDestroyed() && !window.webContents.isDestroyed()){
      try{window.webContents.send('health:ping');}catch{/* Window is being destroyed. */}
    }
  }
  const timer=setInterval(ping,2000);timer.unref();
  child.on('message',m=>{if(typeof m?.log==='string')log(m.log);});
  child.on('error',()=>log('飞书告警子进程通信失败'));
  child.once('close',()=>{clearInterval(timer);if(!closed)log('飞书告警进程已退出，重启应用后重新启用');});
  return {
    alert,
    capture,
    queue:queueObserver(alert),
    accounts:accountObserver(alert),
    bind(win){
      window=win;rendererGone=false;send({type:'ui',active:true});
      win.webContents.on('render-process-gone',(_e,details)=>{
        if(closed||window!==win)return;
        rendererGone=true;send({type:'ui',active:false});
        if(details.reason!=='clean-exit')alert('主窗口渲染进程已退出（'+details.reason+'），请检查估价应用。');
      });
      win.webContents.on('did-finish-load',()=>{
        if(window===win && rendererGone){rendererGone=false;send({type:'ui',active:true});}
      });
      win.once('closed',()=>{if(window===win){window=null;send({type:'ui',active:false});}});
    },
    pong(event){
      if(window && !window.isDestroyed() && event.sender===window.webContents && event.senderFrame===event.sender.mainFrame)
        send({type:'uiBeat'});
    },
    close(){closed=true;capture.select('');clearInterval(timer);if(child.connected)child.disconnect();}
  };
}
module.exports={startMonitor,accountObserver,quoteVoiceAlert,captureObserver,queueObserver};
