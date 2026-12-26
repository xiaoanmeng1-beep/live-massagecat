'use strict';
(()=>{
  const after=document.getElementById('idleQuoteAfterInput'),interval=document.getElementById('idleQuoteIntervalInput');
  const enabled=document.getElementById('idleQuoteEnabled'),fields=document.getElementById('idleQuoteFields');
  const message=document.getElementById('idleQuoteSettingsMessage');
  const valid=input=>/^\d+$/.test(input.value)&&+input.value>=1&&+input.value<=3600;
  let timer,revision=0,chain=Promise.resolve(),saved;
  function showEnabled(){
    fields.hidden=after.disabled=interval.disabled=!enabled.checked;
  }
  function restoreTimes(){
    after.value=String(saved.idleSeconds);
    interval.value=String(saved.intervalSeconds);
  }
  function save(){
    clearTimeout(timer);const run=++revision;
    if(!valid(after)||!valid(interval)){message.textContent='请输入 1～3600 的整数秒数';return Promise.resolve();}
    const settings={enabled:enabled.checked,idleSeconds:+after.value,intervalSeconds:+interval.value};
    message.textContent='保存中…';
    chain=chain.catch(()=>{}).then(async()=>{
      if(run!==revision)return;
      try{
        const result=await window.desktop.setIdleQuoteSettings(settings);
        if(result?.ok)saved=settings;
        if(run===revision)message.textContent=result?.ok?'':result?.message||'保存失败，请重新修改';
      }catch(error){if(run===revision)message.textContent='保存失败：'+error.message;}
    });
    return chain;
  }
  enabled.addEventListener('change',async()=>{
    // An incomplete value being edited must never block turning the feature off.
    if(!valid(after)||!valid(interval))restoreTimes();
    enabled.disabled=after.disabled=interval.disabled=true;
    await save();
    enabled.checked=saved.enabled!==false;
    enabled.disabled=false;
    showEnabled();
  });
  for(const input of [after,interval]){
    input.addEventListener('input',()=>{
      revision++;clearTimeout(timer);
      if(!valid(after)||!valid(interval)){message.textContent='请输入 1～3600 的整数秒数';return;}
      message.textContent='待保存…';timer=setTimeout(save,300);
    });
    input.addEventListener('change',save);
  }
  window.desktop.getIdleQuoteSettings().then(settings=>{
    saved=settings;
    restoreTimes();
    enabled.checked=saved.enabled!==false;
    enabled.disabled=false;
    showEnabled();
  }).catch(error=>{message.textContent='读取设置失败：'+error.message;});
})();
