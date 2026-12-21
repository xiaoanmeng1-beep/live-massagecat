'use strict';
// Shared by the main process and renderer; cancellation ends only this wait,
// never the reusable account check or the user's persisted login session.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.LiveConnectWait=api;
})(typeof window==='object'?window:globalThis,()=>{
  const ACCOUNT_TIMEOUT_MS=30000,ACCOUNT_IPC_TIMEOUT_MS=35000,CONNECT_TIMEOUT_MS=50000,DISCONNECT_TIMEOUT_MS=5000;
  const error=(code,message)=>Object.assign(new Error(message),{code});
  function createScope(){
    const listeners=new Set();let cancelled=null;
    return {
      wait(task,{timeoutMs,message,code='LIVE_CONNECT_TIMEOUT'}={}){
        if(cancelled)return Promise.reject(cancelled);
        return new Promise((resolve,reject)=>{
          let settled=false,timer;
          const finish=(fn,value)=>{
            if(settled)return;settled=true;clearTimeout(timer);listeners.delete(stop);fn(value);
          };
          const stop=reason=>finish(reject,reason);
          listeners.add(stop);
          if(Number.isFinite(timeoutMs))timer=setTimeout(()=>stop(error(code,message)),timeoutMs);
          try{Promise.resolve(typeof task==='function'?task():task).then(value=>finish(resolve,value),stop);}
          catch(reason){stop(reason);}
        });
      },
      cancel(){
        if(!cancelled)cancelled=error('LIVE_CONNECT_CANCELLED','已取消本次连接。');
        for(const stop of [...listeners])stop(cancelled);
      }
    };
  }
  async function waitForAccounts({getAccess,checks,scope,timeoutMs=ACCOUNT_TIMEOUT_MS,pollMs=100,onProgress=()=>{}}){
    const first=getAccess();if(first.ok)return first;
    const pending=new Set(checks.map(check=>check.label));
    let poll;
    const waiting=new Promise((resolve,reject)=>{
      const read=()=>{try{return getAccess();}catch(reason){reject(reason);return null;}};
      const jobs=checks.map(({label,promise})=>Promise.resolve(promise).then(
        ()=>{pending.delete(label);onProgress(label,'completed');},
        ()=>{pending.delete(label);onProgress(label,'failed');}
      ));
      // Any one valid account is sufficient. Another provider's stalled restore
      // must not keep an already-usable account waiting for allSettled.
      poll=setInterval(()=>{const access=read();if(access?.ok)resolve(access);},pollMs);
      Promise.allSettled(jobs).then(()=>{const access=read();if(access)resolve(access);});
    });
    try{
      return await scope.wait(waiting,{timeoutMs,code:'LIVE_ACCOUNT_CHECK_TIMEOUT',
        message:`登录账号检查超时（${Math.ceil(timeoutMs/1000)}秒），请在“账号管理”刷新账号后重试。`});
    }catch(reason){
      reason.pendingChecks=[...pending];throw reason;
    }finally{clearInterval(poll);}
  }
  return {createScope,waitForAccounts,ACCOUNT_TIMEOUT_MS,ACCOUNT_IPC_TIMEOUT_MS,CONNECT_TIMEOUT_MS,DISCONNECT_TIMEOUT_MS};
});
