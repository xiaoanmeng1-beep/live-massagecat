'use strict';
(()=>{
  const api=window.desktop?.douyinDM;if(!api)return;
  const $=id=>document.getElementById(id),enabled=$('douyinDMEnabled'),message=$('douyinDMMessage'),status=$('douyinDMStatus'),account=$('douyinDMSender'),recent=$('douyinDMRecent'),save=$('douyinDMSave');
  const labels={OPEN_LOGIN:'请打开私信发送号网页登录窗口。',LOGIN_NOT_COMPLETE:'请在官方网页完成登录，再点“确认登录”。',SIGNING_MATERIALS_MISSING:'登录材料尚未齐全，请在网页完成登录后再确认。',ADAPTER_MISSING:'缺少当前平台的私信组件，请先构建组件。',SENDER_NOT_READY:'请先确认发送账号登录。',SESSION_EXPIRED:'发送号登录已失效，请重新登录。',SENDER_CHANGED:'网页账号发生变化，请重新确认发送账号。',INVALID_SETTINGS:'请输入 1～500 字的私信文案。',CHROME_MISSING:'请先安装 Chrome 或 Edge。'};
  const states={sent:'发送成功',failed:'发送未完成','quote-failed':'未取得有效估价，不发送',unknown:'发送结果待确认',off:'未开启发送',cancelled:'已取消',sending:'发送中','waiting-price':'等待估价','waiting-identity':'等待观众身份',ready:'待发送'};
  let saved=null,dirty=false,pending=false;
  function syncControls(){
    enabled.checked=saved?.enabled===true;
    enabled.disabled=!saved||pending;
    message.disabled=!saved||pending;
    save.disabled=!saved||pending;
    $('douyinDMEnabledState').textContent=pending?'保存中…':saved?(saved.enabled?'已开启':'已关闭'):'读取中';
    $('douyinDMMessageState').textContent=`${[...message.value].length}/500 字${dirty?' · 未保存':''}`;
  }
  function render(s){
    if(!s||typeof s.enabled!=='boolean'||typeof s.message!=='string')return;
    saved=s;
    if(!dirty)message.value=s.message;
    syncControls();
    account.textContent=s.sender?`${s.sender.nickname} · 抖音号 ${s.sender.handle||s.sender.uid}`:'尚未绑定私信发送号（与直播采集账号独立）';
    $('douyinDMVerify').disabled=s.working;
    if(s.working)status.textContent='正在核验发送账号…';else if(s.lastCode)status.textContent=s.lastCode==='OK'?'登录材料已读取，发送账号已确认。':labels[s.lastCode]||'核验未完成：'+s.lastCode;
    recent.replaceChildren(...(s.recent||[]).slice(0,5).map(r=>{const li=document.createElement('li');li.textContent=`评论 #${r.comment_id}：${states[r.state]||r.state}${r.result_code&&r.result_code!=='OK'?' · '+r.result_code:''}`;return li;}));
  }
  async function action(work){try{const r=await work();if(!r.ok)status.textContent=labels[r.code]||'操作未完成：'+r.code;return r;}catch{status.textContent='私信组件暂未就绪。';return {ok:false};}}
  async function persist(value,isMessage){
    if(!saved||pending)return;
    pending=true;syncControls();
    const r=await action(()=>api.save(value));
    // Read back the owning state on either outcome; don't display an unsaved
    // switch as enabled, and keep unsaved message drafts across status events.
    try{render(await api.state());}catch{if(r.ok)saved={...saved,...value};}
    if(r.ok){
      if(isMessage){dirty=false;message.value=saved.message;status.textContent='私信文案已保存。';}
      else status.textContent=saved.enabled?'已开启：取得有效估价后发送私信。':'已关闭自动私信。';
    }else status.textContent=labels[r.code]||(r.code?'操作未完成：'+r.code:'私信组件暂未就绪。');
    pending=false;syncControls();
  }
  $('douyinDMOpen').addEventListener('click',()=>action(()=>api.open()));
  $('douyinDMVerify').addEventListener('click',()=>action(()=>api.verify()));
  enabled.addEventListener('change',()=>{if(saved)persist({enabled:enabled.checked,message:saved.message},false);});
  message.addEventListener('input',()=>{dirty=!!saved&&message.value!==saved.message;syncControls();});
  save.addEventListener('click',()=>{if(saved)persist({enabled:saved.enabled,message:message.value.trim()},true);});
  api.onState(render);api.state().then(render).catch(()=>{status.textContent='私信组件暂未就绪。';});
})();
