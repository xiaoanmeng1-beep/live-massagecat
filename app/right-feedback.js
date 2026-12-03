'use strict';
(()=>{
  const aside=document.querySelector('.account-column');
  const host=document.createElement('div');host.id='rightOverlay';host.hidden=true;
  const box=document.createElement('section');box.id='rightFeedback';box.hidden=true;box.tabIndex=-1;
  box.setAttribute('role','alertdialog');box.setAttribute('aria-modal','false');box.setAttribute('aria-labelledby','rightFeedbackTitle');
  box.setAttribute('aria-describedby','rightFeedbackMessage');
  const title=document.createElement('h2');title.id='rightFeedbackTitle';
  const message=document.createElement('p');message.id='rightFeedbackMessage';
  const detail=document.createElement('p');detail.className='right-feedback-detail';
  const buttons=document.createElement('div');buttons.className='right-feedback-buttons';
  box.append(title,message,detail,buttons);host.append(box);aside.append(host);
  const panels=new Set(),queue=[],inertBefore=new Map();let current=null;
  function bounds(){
    if(host.hidden)return;
    const r=aside.getBoundingClientRect(),left=Math.max(0,r.left),top=Math.max(0,r.top);
    Object.assign(host.style,{left:left+'px',top:top+'px',width:Math.max(0,Math.min(innerWidth,r.right)-left)+'px',height:Math.max(0,Math.min(innerHeight,r.bottom)-top)+'px'});
  }
  function sync(){
    host.hidden=!panels.size;document.body.classList.toggle('right-overlay-open',!!panels.size);bounds();
    if(panels.size){
      for(const node of [...aside.children,document.getElementById('winUpdateEntry')].filter(node=>node&&node!==host)){
        if(!inertBefore.has(node))inertBefore.set(node,node.inert);
        node.inert=true;
      }
    }else{
      for(const [node,value] of inertBefore)node.inert=value;
      inertBefore.clear();
    }
    window.dispatchEvent(new Event('right-overlay-change'));
  }
  function openPanel(panel){
    host.append(panel);panels.add(panel);sync();
    if(panel instanceof HTMLDialogElement){if(!panel.open)panel.show();}else panel.hidden=false;
  }
  function closePanel(panel){panels.delete(panel);sync();}
  function finish(response){
    if(!current)return;
    const item=current;current=null;box.hidden=true;closePanel(box);item.resolve({response});
    if(queue.length)draw();else if(item.focus?.isConnected)item.focus.focus({preventScroll:true});
  }
  function draw(){
    if(current||!queue.length)return;current=queue.shift();
    const o=current.options;title.textContent=o.title||'提示';message.textContent=o.message||'';detail.textContent=o.detail||'';detail.hidden=!o.detail;
    buttons.replaceChildren();
    o.buttons.forEach((label,i)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.dataset.response=String(i);
      b.onclick=()=>finish(i);buttons.append(b);});
    openPanel(box);(buttons.children[o.defaultId]||buttons.children[o.cancelId]||box).focus({preventScroll:true});
  }
  function show(options={}){
    const labels=options.buttons?.length?options.buttons:['知道了'];
    const cancelId=Number.isInteger(options.cancelId)&&options.cancelId>=0&&options.cancelId<labels.length?options.cancelId:0;
    return new Promise(resolve=>{queue.push({options:{...options,buttons:labels,cancelId},resolve,focus:document.activeElement});draw();});
  }
  box.addEventListener('keydown',event=>{if(event.key==='Escape'&&current){event.preventDefault();event.stopPropagation();finish(current.options.cancelId);}});
  new ResizeObserver(bounds).observe(aside);window.addEventListener('resize',bounds);window.addEventListener('scroll',bounds,true);
  window.RightFeedback={show,notice:message=>show({title:'提示',message}),
    confirm:async message=>(await show({title:'操作确认',message,buttons:['取消','确定'],cancelId:0,defaultId:0})).response===1,openPanel,closePanel};
  window.desktop?.rightDialog?.onShow(({id,options})=>show(options).then(result=>window.desktop.rightDialog.reply(id,result.response)));
})();
