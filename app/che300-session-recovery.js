'use strict';
const {createScope}=require('./live-connect-wait');
const fault=(code,message)=>Object.assign(new Error(message),{code});
function validCookie(cookie,now){
  return !!cookie?.value&&(!cookie.expirationDate||cookie.expirationDate>now/1000);
}
function createSessionRecovery({readSnapshots,getCookies,setCookie,flushCookies,now=Date.now}){
  const pending=new Map();
  function ensure(account,{timeoutMs=12000,isCurrent=()=>true}={}){
    const version=account.validationVersion||0,old=pending.get(account.id);
    if(old?.version===version)return old.promise;
    const scope=createScope();let active=true;
    const current=()=>{if(!active||!isCurrent())throw fault('SESSION_CHECK_SUPERSEDED','账号状态已变更，本次检查已结束。');};
    const step=async task=>{current();const result=await task();current();return result;};
    const work=async()=>{
      const existing=await step(()=>getCookies(account));
      if(existing.some(c=>c.name==='login_st'&&validCookie(c,now())))return {present:true,restored:false};
      const snapshots=await step(readSnapshots),saved=snapshots[account.id];
      if(!Array.isArray(saved)||!saved.some(c=>c.name==='login_st'&&validCookie(c,now())&&/(^|\.)che300\.com$/i.test(c.domain||'')))
        return {present:false,restored:false,message:'检查完成：本机没有可恢复的有效登录信息，请点击“登录”。'};
      // Restore this account only, and only the provider cookies saved by the
      // app. Never copy another account or infer authentication from a cookie.
      const cookies=saved.filter(c=>/(^|\.)che300\.com$/i.test(c.domain||'')&&validCookie(c,now()));
      for(const cookie of cookies)await step(()=>setCookie(account,cookie));
      await step(()=>flushCookies(account));
      const restored=await step(()=>getCookies(account));
      const present=restored.some(c=>c.name==='login_st'&&validCookie(c,now()));
      return {present,restored:present,message:present?'':'检查完成：登录备份已尝试恢复，但仍未读到有效登录信息，请登录。'};
    };
    const entry={version,promise:null};pending.set(account.id,entry);
    entry.promise=scope.wait(work,{timeoutMs,code:'SESSION_RESTORE_TIMEOUT',message:'读取或恢复本机登录信息超时，请稍后刷新；原登录备份已保留。'})
      .finally(()=>{active=false;scope.cancel();if(pending.get(account.id)===entry)pending.delete(account.id);});
    return entry.promise;
  }
  return {ensure};
}
module.exports={createSessionRecovery,validCookie};
