'use strict';
(()=>{
  const api=window.desktop,byId=id=>document.getElementById(id);
  const list=byId('guaziAccountList'),message=byId('guaziAccountMessage'),add=byId('addGuaziAccount');
  const panel=byId('guaziLoginPanel'),host=byId('guaziLoginHost'),notice=byId('guaziLoginNotice');
  let frame=0;
  function bounds(){
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      const hidden=document.body.classList.contains('right-overlay-open') || panel.hidden || host.hidden || byId('accountSettings').hidden || !byId('accountSettings').open || document.body.classList.contains('resizing-panels');
      const r=hidden?{x:0,y:0,width:0,height:0}:host.getBoundingClientRect();
      const nav=byId('settingsNav');
      if(nav&&!nav.hidden&&r.y<nav.getBoundingClientRect().bottom){api.setGuaziLoginBounds({x:0,y:0,width:0,height:0});return;}
      api.setGuaziLoginBounds({x:r.x,y:r.y,width:r.width,height:document.body.classList.contains('has-win-update')?Math.max(0,Math.min(r.height,innerHeight-44-r.y)):r.height});
    });
  }
  api.onGuaziLoginState(({phase,message})=>{
    panel.hidden=phase==='closed';host.hidden=phase!=='ready';
    byId('guaziLoginSpinner').hidden=phase!=='loading';byId('retryGuaziLogin').hidden=phase!=='failed';
    if(phase==='loading'){
      byId('accountSettings').open=true;notice.textContent='正在加载瓜子登录表单…';
      panel.scrollIntoView({block:'center'});
    }else if(phase==='failed')notice.textContent=message||'瓜子国内登录页面加载失败，请重新加载';
    else if(phase==='closed')notice.textContent='';
    bounds();
  });
  api.onGuaziLoginFormState(data=>{
    if(panel.hidden)return;
    host.hidden=!(data.ready||data.challenge);host.classList.toggle('has-challenge',data.challenge);
    byId('guaziLoginSpinner').hidden=!!(data.ready||data.challenge);
    notice.textContent=data.challenge?'请在下方完成滑块验证':data.errorMessage||'';
    bounds();
  });
  byId('closeGuaziLogin').onclick=window.ButtonLoading.wrap(()=>api.closeGuaziLogin());
  byId('retryGuaziLogin').onclick=window.ButtonLoading.wrap(()=>api.retryGuaziLogin().catch(()=>{notice.textContent='瓜子登录页面重试失败，请再试一次';}));
  new ResizeObserver(bounds).observe(host);
  new ResizeObserver(bounds).observe(document.querySelector('.account-column'));
  new MutationObserver(bounds).observe(document.body,{attributes:true,attributeFilter:['class']});
  document.querySelectorAll('.settings-group').forEach(g=>g.addEventListener('toggle',bounds));
  window.addEventListener('scroll',bounds,true);window.addEventListener('resize',bounds);
  window.addEventListener('settings-category-change',bounds);
  let busy=false,accounts=[],poolAccounts=[],poolKey='',poolRevision=-1;
  const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
  function draw(rows){
    accounts=rows;list.replaceChildren();
    const visible=rows.filter(window.AccountState.hasLoginHistory);
    for(const a of visible){
      const view=window.AccountState.view(a,poolAccounts.find(p=>p.provider==='guazi'&&p.id===a.id));
      const current=poolKey==='guazi:'+a.id;
      const card=el('section',null,'account-item'+(current?' current':''));
      const status=el('span',view.label,'account-item-status '+view.kind);status.title=view.detail;status.hidden=view.busy;
      card.append(el('strong',window.AccountIdentity.title(a)+(current?' · 当前使用':'')),status);
      if(view.busy){const spinner=el('span',null,'account-login-spinner');spinner.setAttribute('role','status');spinner.setAttribute('aria-label',a.label+'处理中');card.append(spinner);}
      if(!window.AccountIdentity.normalizePhone(a.phone))card.append(el('small','重新登录一次即可补全并显示手机号。','account-policy'));
      const actions=el('div',null,'guazi-account-actions');
      for(const [text,method,disabled] of [[a.status==='verification-required'?'验证':'重新登录','loginGuaziAccount',false],[current?'使用中':'切换使用','selectGuaziAccount',current||view.kind!=='authenticated'||view.busy],['刷新','refreshGuaziAccount',view.busy],['删除','deleteGuaziAccount',view.busy]]) {
        const b=el('button',text,'login-button');b.type='button';b.disabled=busy||disabled;b.dataset.loadingKey='guazi:'+a.id+':'+method;
        b.onclick=window.ButtonLoading.wrap(()=>operate(()=>api[method](a.id)));actions.append(b);
      }
      card.append(actions);list.append(card);
    }
    if(!visible.length)list.append(el('p','暂无账号，请点击上方按钮添加并登录。','douyin-bridge-hint'));
  }
  async function operate(task){
    if(busy)return;busy=true;add.disabled=true;draw(accounts);message.textContent='处理中…';
    try{draw(await task());message.textContent='';}
    catch{message.textContent='账号操作失败，请稍后重试';}
    finally{busy=false;add.disabled=false;draw(accounts);}
  }
  add.onclick=window.ButtonLoading.wrap(()=>operate(()=>api.addGuaziAccount()));
  api.onGuaziAccounts(draw);
  api.getGuaziAccounts().then(draw).catch(()=>{message.textContent='瓜子账号列表读取失败';});
  function pool(state){
    const revision=Number(state?.revision)||0;if(revision<poolRevision)return;
    poolRevision=revision;poolKey=state.current||'';poolAccounts=state.accounts||[];draw(accounts);
    const a=poolAccounts.find(a=>a.current&&window.AccountState.hasLoginHistory(a));
    byId('quotePoolStatus').textContent=a?'当前报价：'+(a.provider==='guazi'?'瓜子':'车300')+' · '+window.AccountIdentity.title(a)+'，本轮 '+Math.min(state.used,state.roundSize)+'/'+state.roundSize+' 次':'已登录账号每'+state.roundSize+'次实际请求自动轮换';}
  api.onQuotePool(pool);api.getQuotePool().then(pool).catch(()=>{byId('quotePoolStatus').textContent='账号轮换状态读取失败';});
})();
