'use strict';
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else api.mount(root.document,root);
})(typeof window==='object'?window:globalThis,()=>{
  const storageKey='live-board-text-copy-v1';
  const fonts=Object.freeze({
    system:'-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
    heiti:'"Heiti SC", "SimHei", "Microsoft YaHei", "PingFang SC", sans-serif',
    songti:'"Songti SC", "SimSun", "Noto Serif CJK SC", serif',
    kaiti:'"Kaiti SC", "KaiTi", "STKaiti", serif'
  });
  const defaults=Object.freeze({text:'',font:'system',size:24,bold:true,color:'#183f50'});
  const validColor=value=>typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value);
  const validSize=value=>(typeof value==='number'||typeof value==='string'&&/^\d+$/.test(value))
    &&Number.isInteger(Number(value))&&Number(value)>=8&&Number(value)<=96;
  function normalize(value){
    const v=value&&typeof value==='object'?value:{};
    return {text:typeof v.text==='string'?v.text:defaults.text,
      font:Object.hasOwn(fonts,v.font)?v.font:defaults.font,
      size:validSize(v.size)?Number(v.size):defaults.size,
      bold:typeof v.bold==='boolean'?v.bold:defaults.bold,
      color:validColor(v.color)?v.color.toLowerCase():defaults.color};
  }
  function mount(document,view){
    const ids=['boardCopy','boardCopyText','boardCopyInput','boardCopyFont','boardCopySize','boardCopyBold','boardCopyStatus','boardCopyColor'];
    const elements=ids.map(id=>document.getElementById(id));
    if(elements.some(element=>!element))return null;
    const [strip,text,input,font,size,bold,status,color]=elements;
    let state=normalize(null),readError=false;
    try{state=normalize(JSON.parse(view.localStorage.getItem(storageKey)))}catch{readError=true}
    input.value=state.text;font.value=state.font;size.value=String(state.size);bold.checked=state.bold;color.value=state.color;
    function notice(message){status.textContent=message;status.hidden=!message;}
    function render(){
      // Treat the operator's text literally, never as HTML or a CSS/font expression.
      text.textContent=state.text;
      strip.style.setProperty('--copy-font',fonts[state.font]);
      strip.style.setProperty('--copy-size',state.size+'px');
      strip.style.setProperty('--copy-weight',state.bold?'700':'400');
      strip.style.setProperty('--copy-color',state.color);
      strip.dispatchEvent(new view.Event('board-copy-change',{bubbles:true}));
    }
    function save(){
      try{view.localStorage.setItem(storageKey,JSON.stringify(state));notice('')}
      catch{notice('公屏已更新，本次设置未保存到本机。')}
    }
    const editText=event=>{state.text=input.value;render();if(!event.isComposing)save()};
    input.addEventListener('input',editText);
    input.addEventListener('compositionend',()=>{state.text=input.value;render();save()});
    font.addEventListener('change',()=>{state.font=Object.hasOwn(fonts,font.value)?font.value:defaults.font;font.value=state.font;render();save()});
    function editSize(){
      if(!validSize(size.value)){
        size.setAttribute('aria-invalid','true');notice('字号请输入 8～96 的整数，当前保留上次字号。');return;
      }
      size.removeAttribute('aria-invalid');state.size=Number(size.value);render();save();
    }
    size.addEventListener('input',editSize);size.addEventListener('change',editSize);
    bold.addEventListener('change',()=>{state.bold=bold.checked;render();save()});
    const editColor=()=>{
      if(!validColor(color.value))return;
      state.color=color.value.toLowerCase();render();save();
    };
    color.addEventListener('input',editColor);color.addEventListener('change',editColor);
    render();if(readError)notice('上次文案设置读取失败，当前使用默认值。');
    return {get state(){return {...state}}};
  }
  return {storageKey,fonts,defaults,validSize,validColor,normalize,mount};
});
