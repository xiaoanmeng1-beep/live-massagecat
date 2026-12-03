'use strict';
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.AccountIdentity=api;
})(typeof window==='object'?window:globalThis,()=>{
  function normalizePhone(value){
    if(typeof value!=='string'&&typeof value!=='number')return '';
    return String(value).replace(/[\s-]/g,'').match(/^(?:\+?86)?(1\d{10})$/)?.[1]||'';
  }
  function phoneText(account){
    return normalizePhone(account?.phone)||(/^1\d{2}\*{4}\d{4}$/.test(account?.phoneMask)?account.phoneMask:'');
  }
  function title(account){const phone=phoneText(account);return account.label+(phone?' · '+phone:'');}
  return {normalizePhone,phoneText,title};
});
