'use strict';
(function(root){
  const key='app.background-transparency-v1';
  const valid=n=>typeof n==='number'&&Number.isInteger(n)&&n>=0&&n<=100;
  function read(storage){try{const raw=storage.getItem(key);const n=raw===null?0:Number(raw);return valid(n)?n:0}catch{return 0}}
  function mount(document,storage){
    let saved=read(storage);
    const apply=n=>document.documentElement.style.setProperty('--app-background-opacity',String(1-n/100));
    apply(saved);
    const ready=()=>{
      const input=document.getElementById('backgroundTransparency'),value=document.getElementById('backgroundTransparencyValue'),error=document.getElementById('backgroundTransparencyError');
      if(!input||!value||!error)return;
      const paint=n=>{input.value=String(n);value.textContent=n+'%';input.setAttribute('aria-valuetext',n+'%');apply(n)};
      paint(saved);
      input.addEventListener('input',()=>{
        const n=Number(input.value);if(!valid(n))return;
        try{storage.setItem(key,String(n));saved=n;error.hidden=true;paint(n)}
        catch{paint(saved);error.textContent='保存失败，请重试';error.hidden=false}
      });
    };
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready,{once:true});else ready();
  }
  // Keep window content and controls fully opaque. Only the CSS backdrop fades.
  const windowOptions=()=>({transparent:true,backgroundColor:'#00000000'});
  const out={key,valid,read,mount,windowOptions};
  if(typeof module!=='undefined'&&module.exports)module.exports=out;
  else{let storage;try{storage=root.localStorage}catch{};mount(root.document,storage)}
})(globalThis);
