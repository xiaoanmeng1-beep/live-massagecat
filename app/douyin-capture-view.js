'use strict';
(()=>{
  const api=window.desktop?.captureAccount;
  if(!api)return;
  const el=id=>document.getElementById(id);
  const tab=document.querySelector('[data-settings-tab="live"]');
  const row=el('captureAccount'),avatar=el('captureAvatar'),name=el('captureName'),
    state=el('captureState'),login=el('captureLogin'),logout=el('captureLogout'),
    notice=el('captureNotice'),flag=el('captureLoginWarning');
  const labels={guest:'游客模式','signed-in':'已登录',expired:'登录已失效',
    checking:'检查中…',unknown:'待确认',locked:'读取失败'};
  let last=null,capture=null,updates=0;
  const warn=msg=>{notice.textContent=msg;notice.hidden=!msg;};
  avatar.addEventListener('error',()=>{avatar.hidden=true;});
  function paint(s){
    if(!s||typeof s.revision!=='number'||s.revision<(last?.revision||0))return;
    last=s;
    const expired=s.state==='expired',guest=capture?.access==='guest',usingWeb=capture?.mode==='browser';
    const stored=s.state!=='guest'&&(!expired||!!s.nickname);
    row.hidden=false;row.dataset.state=s.state;
    flag.hidden=!expired;
    // The operator may be in the voice panel; never put a warning on air.
    tab?.toggleAttribute('data-capture-expired',expired);
    if(expired)tab?.setAttribute('aria-describedby','captureLoginWarning');
    else if(tab?.getAttribute('aria-describedby')==='captureLoginWarning')tab.removeAttribute('aria-describedby');
    name.textContent=s.nickname||'';name.title=name.textContent;name.hidden=!s.nickname;
    if(!s.avatar){avatar.hidden=true;avatar.removeAttribute('src');}
    else if(avatar.getAttribute('src')!==s.avatar){avatar.hidden=false;avatar.src=s.avatar;}
    state.textContent=s.opening?'等待登录':labels[s.state]||'待确认';
    login.hidden=stored&&!expired&&s.state!=='locked'&&s.state!=='unknown';
    login.textContent=s.opening?'查看登录页':s.state==='guest'?'登录抖音':'重新登录';
    logout.hidden=!stored||!!s.opening;
    let hint=s.note||'';
    if(!hint&&expired&&guest)hint='正以游客身份采集，请重新登录。';
    else if(!hint&&stored&&guest)hint='账号直连暂未成功，当前使用游客模式。';
    else if(!hint&&usingWeb&&stored)hint='当前使用备用网页，采集账号仅用于直连。';
    warn(hint);
  }
  function updateLive(s){
    capture=s?.connected?s.process?.capture:null;
    if(last)paint(last);
  }
  function bind(button,action){
    button.addEventListener('click',()=>window.ButtonLoading.run(button,async()=>{
      try{paint(await api[action]());}
      catch{warn('采集账号操作失败，请重试。');}
    }));
  }
  bind(login,'login');bind(logout,'logout');
  api.onChange(paint);
  window.desktop.onLiveStatus(status=>{++updates;updateLive(status);});
  window.desktop.getLiveStatus().then(status=>{if(!updates)updateLive(status);}).catch(()=>{});
  api.status().then(paint).catch(()=>{
    if(!last){row.hidden=false;login.hidden=false;warn('采集账号状态读取失败。');}
  });
})();
