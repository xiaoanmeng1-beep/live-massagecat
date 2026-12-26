'use strict';
const {DEFAULTS}=require('./idle-cache-quotes');
const KEY='live.idleCachedQuotes.v1';
const valid=value=>typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=3600;
function readIdleQuoteSettings(store){
  const saved=store.getSetting(KEY,{});
  return {
    enabled:saved?.enabled!==false,
    idleSeconds:valid(saved?.idleSeconds)?saved.idleSeconds:DEFAULTS.idleSeconds,
    intervalSeconds:valid(saved?.intervalSeconds)?saved.intervalSeconds:DEFAULTS.intervalSeconds
  };
}
function registerIdleQuoteSettings(ipc,store,idle){
  ipc.handle('live:idle-quote-settings',()=>({...idle.settings}));
  ipc.handle('live:set-idle-quote-settings',(_event,value)=>{
    if(!valid(value?.idleSeconds)||!valid(value?.intervalSeconds))return {ok:false,message:'请输入 1～3600 的整数秒数'};
    if(value.enabled!==undefined&&typeof value.enabled!=='boolean')return {ok:false,message:'开关值不正确'};
    const settings={enabled:value.enabled??(idle.settings.enabled!==false),
      idleSeconds:value.idleSeconds,intervalSeconds:value.intervalSeconds};
    try{store.setSetting(KEY,settings);idle.configure(settings);return {ok:true,...settings};}
    catch(error){return {ok:false,message:'自动报价设置保存失败：'+error.message};}
  });
}
module.exports={readIdleQuoteSettings,registerIdleQuoteSettings};
