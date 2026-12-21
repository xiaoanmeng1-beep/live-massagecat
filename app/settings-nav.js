'use strict';
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else api.mount(root.document,root);
})(typeof window==='object'?window:globalThis,()=>{
  const categories=['live','voice','board','tools'];
  const storageKey='right-settings-category-v1';
  const initiallyOpen={live:['douyinSettings'],voice:['voicePanel'],
    board:['boardDisplaySettings','bannerSettings','hostGuideSettings'],tools:['commentTestSettings']};
  function mount(document,view){
    const column=document.querySelector('.account-column'),nav=document.getElementById('settingsNav');
    if(!column||!nav)return null;
    const buttons=Array.from(nav.querySelectorAll('[data-settings-tab]'));
    const groups=Array.from(column.querySelectorAll(':scope > .settings-group'));
    // A missing mapping must leave the original complete settings screen available.
    if(buttons.length!==categories.length||!categories.every(c=>buttons.some(b=>b.dataset.settingsTab===c))
      ||!groups.length||groups.some(g=>!categories.includes(g.dataset.settingsCategory)))return null;
    const visited=new Set(),scrollPositions=new Map();let active=null;
    function select(category,persist=true){
      if(!categories.includes(category)||category===active)return false;
      if(active)scrollPositions.set(active,column.scrollTop);
      active=category;
      // Keep the original nodes, listeners, inputs, audio and in-flight tasks alive.
      for(const group of groups)group.hidden=group.dataset.settingsCategory!==category;
      for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.settingsTab===category));
      column.dataset.settingsActive=category;
      if(!visited.has(category)){
        for(const id of initiallyOpen[category]){
          const group=document.getElementById(id);
          if(group?.dataset.settingsCategory===category)group.open=true;
        }
        visited.add(category);
      }
      column.scrollTop=scrollPositions.get(category)||0;
      // Electron login surfaces live outside the DOM; explicitly resync their bounds.
      view.dispatchEvent(new view.Event('settings-category-change'));
      if(persist){try{view.localStorage.setItem(storageKey,category)}catch{}}
      return true;
    }
    let saved;
    try{saved=view.localStorage.getItem(storageKey)}catch{}
    select(categories.includes(saved)?saved:'live',false);
    for(const button of buttons)button.addEventListener('click',()=>select(button.dataset.settingsTab));
    nav.hidden=false;
    return {select,get active(){return active}};
  }
  return {mount,storageKey};
});
