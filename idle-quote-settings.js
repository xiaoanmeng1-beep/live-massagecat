'use strict';
const {DEFAULTS}=require('./idle-cache-quotes');
const KEY='live.idleCachedQuotes.v1';
const valid=value=>typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=3600;
function readIdleQuoteSettings(store){
  const saved=store.getSetting(KEY,{});
  return Object.fromEntries(Object.entries(DEFAULTS).map(([key,value])=>[key,valid(saved?.[key])?saved[key]:value]));
}
function registerIdleQuoteSettings(ipc,store,idle){
  ipc.handle('live:idle-quote-settings',()=>({...idle.settings}));
  ipc.handle('live:set-idle-quote-settings',(_event,value)=>{
    if(!valid(value?.idleSeconds)||!valid(value?.intervalSeconds))return {ok:false,message:'请输入 1～3600 的整数秒数'};
    const settings={idleSeconds:value.idleSeconds,intervalSeconds:value.intervalSeconds};
    try{store.setSetting(KEY,settings);idle.configure(settings);return {ok:true,...settings};}
    catch(error){return {ok:false,message:'自动报价设置保存失败：'+error.message};}
  });
}
module.exports={readIdleQuoteSettings,registerIdleQuoteSettings};
