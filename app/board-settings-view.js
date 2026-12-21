'use strict';
(()=>{
  const input=document.getElementById('historyCardCountInput');
  const message=document.getElementById('historyCardCountMessage');
  const {validHistoryCardCount,DEFAULT_HISTORY_CARD_COUNT}=window.BoardCardSettings;
  let timer,revision=0;
  async function save(){
    clearTimeout(timer);const run=++revision;
    if(!validHistoryCardCount(input.value)){message.textContent='请输入 0 或更大的整数张数';return;}
    message.textContent='保存中…';
    try{
      const result=await window.desktop.setHistoryCardCount(Number(input.value));
      if(run!==revision)return;
      if(result?.ok){
        input.value=String(result.historyCardCount);
        message.textContent=result.historyCardCount?'已保存，显示 '+result.historyCardCount+' 张小卡片':'已保存，已隐藏小卡片';
      }else message.textContent=result?.message||'保存失败，请重新修改';
    }catch(error){if(run===revision)message.textContent='保存失败：'+error.message;}
  }
  input.addEventListener('input',()=>{
    revision++;clearTimeout(timer);
    if(!validHistoryCardCount(input.value)){message.textContent='请输入 0 或更大的整数张数';return;}
    message.textContent='待保存…';timer=setTimeout(save,300);
  });
  input.addEventListener('change',save);
  window.desktop.getQuoteSettings().then(settings=>{
    input.value=String(validHistoryCardCount(settings.historyCardCount)?settings.historyCardCount:DEFAULT_HISTORY_CARD_COUNT);
  }).catch(error=>{message.textContent='读取设置失败：'+error.message;})
    .finally(()=>{input.disabled=false;});
})();
