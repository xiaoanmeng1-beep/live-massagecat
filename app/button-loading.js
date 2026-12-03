'use strict';
(()=>{
  const tasks=new Map(),manual=new Set(),keys=new WeakMap(),originals=new WeakMap(),painted=new Set();
  function key(button){
    if(button.id)return 'id:'+button.id;
    if(button.dataset.loadingKey)return 'action:'+button.dataset.loadingKey;
    if(!keys.has(button))keys.set(button,Symbol('button'));
    return keys.get(button);
  }
  function busy(button){const k=key(button);return tasks.has(k)||manual.has(k);}
  function paint(button){
    const active=busy(button);
    if(active){
      if(!originals.has(button))originals.set(button,{busy:button.getAttribute('aria-busy'),label:button.getAttribute('aria-label')});
      painted.add(button);button.classList.add('button-loading');button.setAttribute('aria-busy','true');
      const label=originals.get(button).label||button.textContent.trim();
      button.setAttribute('aria-label',label+'，处理中');
    }else if(originals.has(button)){
      const old=originals.get(button);button.classList.remove('button-loading');
      for(const [name,value] of [['aria-busy',old.busy],['aria-label',old.label]])
        value===null?button.removeAttribute(name):button.setAttribute(name,value);
      originals.delete(button);painted.delete(button);
    }
    // Business code owns disabled/text states; loading never overrides those.
  }
  function refresh(){
    for(const button of painted)paint(button);
    if(tasks.size||manual.size)for(const button of document.querySelectorAll('button[id],button[data-loading-key]'))
      if(busy(button))paint(button);
  }
  function run(button,task){
    if(!(button instanceof HTMLButtonElement))return task();
    const k=key(button);
    if(tasks.has(k))return tasks.get(k).promise;
    if(button.disabled||manual.has(k))return;
    const state={promise:null};tasks.set(k,state);paint(button);
    const done=()=>{if(tasks.get(k)===state)tasks.delete(k);refresh();};
    try{
      const result=task();
      if(!result||typeof result.then!=='function'){done();return result;}
      state.promise=Promise.resolve(result).finally(done);return state.promise;
    }catch(error){done();throw error;}
  }
  function wrap(handler){
    return function(...args){
      const event=args[0],button=this instanceof HTMLButtonElement?this:event?.currentTarget instanceof HTMLButtonElement?event.currentTarget:event?.target?.closest?.('button');
      return run(button,()=>handler.apply(this,args));
    };
  }
  function setBusy(button,value){const k=key(button);value?manual.add(k):manual.delete(k);paint(button);}
  document.addEventListener('click',event=>{
    const button=event.target.closest?.('button');
    if(button&&busy(button)){event.preventDefault();event.stopImmediatePropagation();}
  },true);
  // Account status events can replace a pending button; keep its visual state.
  new MutationObserver(refresh).observe(document.documentElement,{childList:true,subtree:true});
  window.ButtonLoading={wrap,run,setBusy};
})();
