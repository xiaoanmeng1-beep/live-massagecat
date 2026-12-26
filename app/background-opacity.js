'use strict';
(function(root){
  const key='app.background-transparency-v1';
  const cardKey='app.card-transparency-v1';
  const valid=n=>typeof n==='number'&&Number.isInteger(n)&&n>=0&&n<=100;
  function read(storage,storageKey=key){try{const raw=storage.getItem(storageKey);const n=raw===null?0:Number(raw);return valid(n)?n:0}catch{return 0}}
  function bind(document,storage,storageKey,id,apply){
    let saved=read(storage,storageKey);
    // Apply before the first paint, then bind the controls when the DOM is ready.
    apply(saved);
    const ready=()=>{
      const input=document.getElementById(id),value=document.getElementById(id+'Value'),error=document.getElementById(id+'Error');
      if(!input||!value||!error)return;
      const paint=n=>{input.value=String(n);value.textContent=n+'%';input.setAttribute('aria-valuetext',n+'%');apply(n)};
      paint(saved);
      input.addEventListener('input',()=>{
        const n=Number(input.value);if(!valid(n))return;
        try{storage.setItem(storageKey,String(n));saved=n;error.hidden=true;paint(n)}
        catch{paint(saved);error.textContent='保存失败，请重试';error.hidden=false}
      });
    };
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready,{once:true});else ready();
  }
  function mount(document,storage){
    const html=document.documentElement;
    const opacity=n=>String((100-n)/100);
    bind(document,storage,key,'backgroundTransparency',n=>html.style.setProperty('--app-background-opacity',opacity(n)));
    bind(document,storage,cardKey,'cardTransparency',n=>{
      html.style.setProperty('--app-card-opacity',opacity(n));
      html.toggleAttribute('data-translucent-cards',n>0);
    });
  }
  // Keep the window and the foreground fully opaque. Only CSS surfaces fade.
  const windowOptions=()=>({transparent:true,backgroundColor:'#00000000'});
  const out={key,cardKey,valid,read,mount,windowOptions};
  if(typeof module!=='undefined'&&module.exports)module.exports=out;
  else{let storage;try{storage=root.localStorage}catch{};mount(root.document,storage)}
})(globalThis);
