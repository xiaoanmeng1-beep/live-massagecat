'use strict';
(function(root,factory){
  if(typeof module==='object'&&module.exports)module.exports=factory(require('./account-identity'));
  else root.AccountState=factory(root.AccountIdentity);
})(typeof window==='object'?window:globalThis,identity=>{
  function hasLoginHistory(a){
    return !!(a?.everAuthenticated||['authenticated','cooldown'].includes(a?.status)||identity.phoneText(a)
      ||Number(a?.totalRequests||a?.requests)>0);
  }
  function view(a,poolAccount){
    const status=poolAccount?.status==='cooldown'?'cooldown':a.status;
    const busy=!!(a.loginInProgress||a.checking||['checking','opening','authenticating','syncing','deleting'].includes(status));
    const kind=['cooldown','verification-required','rate-limited'].includes(status)?'restricted':status==='authenticated'?'authenticated':'expired';
    // "Expired" here means this app has no usable confirmed login. A failed
    // check is not proof that the provider expired the underlying cookie.
    const detail=['unknown','unchecked','error'].includes(status)
      ?'本次登录检查未通过，平台会话是否过期尚未确认。请刷新或重新登录，详细原因见运行日志。'
      :kind==='restricted'?'账号受限或需要平台验证，处理后刷新。':kind==='expired'?'请重新登录后使用。':'';
    return {visible:hasLoginHistory(a),kind,label:{authenticated:'已登录',expired:'已失效',restricted:'限制中'}[kind],busy,detail};
  }
  function connectionAccess(snapshot){
    const ok=!!snapshot?.accounts?.some(a=>a.status==='authenticated'&&!a.deleting&&!a.loginInProgress&&!a.checking);
    return {ok,message:ok?'':'连接直播间前，请先添加并登录至少一个车300或瓜子账号。'};
  }
  return {hasLoginHistory,view,connectionAccess};
});
