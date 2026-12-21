'use strict';
(()=>{
  const after=document.getElementById('idleQuoteAfterInput'),interval=document.getElementById('idleQuoteIntervalInput');
  const message=document.getElementById('idleQuoteSettingsMessage');
  const valid=input=>/^\d+$/.test(input.value)&&+input.value>=1&&+input.value<=3600;
  let timer,revision=0,chain=Promise.resolve();
  function save(){
    clearTimeout(timer);const run=++revision;
    if(!valid(after)||!valid(interval)){message.textContent='请输入 1～3600 的整数秒数';return Promise.resolve();}
    const settings={idleSeconds:+after.value,intervalSeconds:+interval.value};
    message.textContent='保存中…';
    chain=chain.catch(()=>{}).then(async()=>{
      if(run!==revision)return;
      try{
        const result=await window.desktop.setIdleQuoteSettings(settings);
        if(run===revision)message.textContent=result?.ok?'':result?.message||'保存失败，请重新修改';
      }catch(error){if(run===revision)message.textContent='保存失败：'+error.message;}
    });
    return chain;
  }
  for(const input of [after,interval]){
    input.addEventListener('input',()=>{
      revision++;clearTimeout(timer);
      if(!valid(after)||!valid(interval)){message.textContent='请输入 1～3600 的整数秒数';return;}
      message.textContent='待保存…';timer=setTimeout(save,300);
    });
    input.addEventListener('change',save);
  }
  window.desktop.getIdleQuoteSettings().then(settings=>{
    after.value=String(settings.idleSeconds);interval.value=String(settings.intervalSeconds);
  }).catch(error=>{message.textContent='读取设置失败：'+error.message;})
    .finally(()=>{after.disabled=false;interval.disabled=false;});
})();
