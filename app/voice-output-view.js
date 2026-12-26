'use strict';
(()=>{
  const api=window.desktop?.audioDriver;
  const el=id=>document.getElementById('voice'+id);
  const panel=el('OutputRow');
  if(!panel||!api||!window.VoiceOutput||!window.VoicePlayer)return;
  const select=el('Output'),plan=el('Plan'),refresh=el('OutputRefresh'),hint=el('OutputHint');
  const monitor=el('Monitor'),setup=el('PhysicalSetup');
  const realism=el('Realism'),realismControl=el('RealismControl');
  let checking=true,virtual=[],busy=false,problem='',done='',signature='',timer,seq=0;
  let store;
  try{store=window.localStorage}catch{}
  const route=window.VoicePlayer.outputRoute=new window.VoiceOutput({
    platform:api.platform,media:navigator.mediaDevices,store,render:draw,realism:window.VoiceRealism
  });
  const wrap=window.ButtonLoading?.wrap||((fn)=>fn);
  panel.hidden=false;
  // Keep help inside the right column and leave adjacent question marks reachable.
  const column=panel.closest('.account-column'),nav=document.getElementById('settingsNav');
  const icons=[...panel.querySelectorAll('.voice-help')];
  let activeTip,leaveTimer;
  function hideHelp(){
    clearTimeout(leaveTimer);
    if(activeTip)activeTip.hidden=true;
    activeTip=null;
  }
  function showHelp(help,tip){
    hideHelp();
    const box=column.getBoundingClientRect(),icon=help.getBoundingClientRect();
    const top=Math.max(box.top,nav.getBoundingClientRect().bottom)+8;
    const bottom=Math.min(box.bottom,innerHeight)-8;
    let start=panel.getBoundingClientRect().top-5;
    let end=Math.max(...icons.map(i=>i.getBoundingClientRect().bottom))+12;
    // On a very short window there may be no space beyond the group.
    if(Math.max(start-top,bottom-end)<80){start=icon.top-5;end=icon.bottom+5}
    const above=start-top,below=bottom-end;
    const width=Math.min(box.width-24,380);
    const left=Math.max(box.left+12,Math.min(icon.left-20,box.right-width-12));
    Object.assign(tip.style,{
      width:width+'px',left:left+'px',maxHeight:Math.max(above,below)+'px',
      top:below>=above?end+'px':'auto',bottom:below>=above?'auto':(innerHeight-start)+'px'
    });
    tip.hidden=false;
    tip.scrollTop=0;
    activeTip=tip;
  }
  // Only closing is deferred, so the pointer can reach a scrollable explanation.
  function leaveHelp(){clearTimeout(leaveTimer);leaveTimer=setTimeout(hideHelp,120)}
  for(const help of icons){
    const tip=document.getElementById(help.getAttribute('aria-describedby'));
    help.addEventListener('mouseenter',()=>showHelp(help,tip));
    help.addEventListener('focus',()=>showHelp(help,tip));
    help.addEventListener('mouseleave',leaveHelp);
    help.addEventListener('blur',hideHelp);
    help.addEventListener('keydown',event=>{
      if(tip.hidden||tip.scrollHeight<=tip.clientHeight||!['ArrowDown','ArrowUp'].includes(event.key))return;
      event.preventDefault();
      tip.scrollTop+=event.key==='ArrowDown'?40:-40;
    });
    help.addEventListener('wheel',event=>{
      if(tip.hidden||tip.scrollHeight<=tip.clientHeight||event.ctrlKey)return;
      event.preventDefault();
      tip.scrollTop+=event.deltaY;
    },{passive:false});
    tip.addEventListener('mouseenter',()=>clearTimeout(leaveTimer));
    tip.addEventListener('mouseleave',leaveHelp);
    // These icons sit inside labels. Never open the select or toggle a switch.
    help.addEventListener('click',event=>{event.preventDefault();event.stopPropagation()});
  }
  column.addEventListener('scroll',hideHelp);
  for(const type of ['blur','resize','settings-category-change'])window.addEventListener(type,hideHelp);
  window.addEventListener('keydown',event=>{if(event.key==='Escape')hideHelp()});
  const physicalOutputs=()=>route.outputs.filter(d=>!route.isVirtual(d));
  const planB=()=>route.pref.plan==='b';
  function companionHint(label){
    const device=label?'「'+label+'」':'物理输出';
    if(planB())
      return '直播伴侣 → 音频 → 麦克风：选择回环用的声卡 B（或电脑的麦克风口）；本应用输出'+device+'经 3.5mm 衰减线送进这个麦克风口。';
    return '直播伴侣 → 直播设置 → 音频 → 采集扬声器：选择'+device+'（系统声音来源；介意来源就切方案 B）；麦克风选真实麦克风。';
  }
  function preferredPhysical(){
    const current=route.selected;
    if(current&&!route.isVirtual(current)&&route.outputs.some(d=>d.deviceId===current.deviceId))return current;
    const physical=physicalOutputs();
    if(!physical.length)return null;
    if(planB()){
      const usb=physical.find(d=>/USB|Audio Device|声卡/i.test(d.label));
      if(usb)return usb;
    }
    const def=route.defaultDevice;
    if(def&&!route.isVirtual(def)){
      const match=physical.find(d=>d.deviceId===def.deviceId||(d.groupId&&d.groupId===def.groupId));
      if(match)return match;
    }
    return physical.find(d=>/MacBook|Built-in|iMac|Speakers\b|Headphones\b|扬声器|耳机|Realtek|USB Audio/i.test(d.label))||physical[0];
  }
  function draw(){
    const selected=route.selected;
    const options=[['','系统默认']];
    if(!selected&&route.pref.id)options.push([route.pref.id,(route.pref.label||'原设备')+'（已断开）']);
    for(const d of route.outputs)
      options.push([d.deviceId,d.label+(route.isVirtual(d)?'（虚拟声卡）':'')]);
    const next=JSON.stringify(options);
    if(signature!==next){
      select.replaceChildren(...options.map(([id,label])=>new Option(label,id)));
      signature=next;
    }
    select.value=selected?.deviceId||route.pref.id;
    select.title=selected?.label||select.selectedOptions[0]?.text||'';
    select.disabled=false;
    plan.value=planB()?'b':'a';
    el('MonitorControl').hidden=!route.canListen;
    monitor.checked=route.canListen&&route.pref.monitor;
    monitor.disabled=!route.canListen;
    realismControl.hidden=!window.VoiceRealism;
    realism.checked=route.pref.realism!==false;
    realism.disabled=!window.VoiceRealism;
    const selectedVirtual=!!selected&&route.isVirtual(selected);
    const physical=physicalOutputs().length>0;
    const onPhysical=!!selected&&!route.isVirtual(selected);
    // One-click setup is offered while a virtual device is still present or
    // selected, and also when the app is not yet pinned to a physical device.
    setup.hidden=!busy&&onPhysical&&virtual.length===0;
    setup.disabled=busy;
    setup.textContent=busy?(virtual.length?'正在卸载虚拟声卡…':'正在切换…'):'一键启用物理直连';
    let warning=problem;
    if(route.disconnected)warning=route.failed?'输出切换失败，暂用系统默认。':'所选设备已断开，暂用系统默认。';
    else if(route.unavailable)warning='读取音频设备失败，请检查系统权限并刷新。';
    else if(route.localId===null||route.previewFailed)warning='请将系统默认输出设为耳机或扬声器，再试听。';
    else if(route.monitorFailed)warning='本地监听未开启，直播输出不受影响。';
    else if(route.unsaved)warning='本次设置未保存。';
    let tip=done;
    if(warning)tip=warning;
    else if(busy)tip=virtual.length?'正在卸载虚拟声卡，请在系统弹窗里允许管理员权限…':'正在切换到物理输出…';
    else if(!tip){
      if(selectedVirtual)tip='当前选中的是虚拟声卡。点「一键启用物理直连」：卸载虚拟声卡并切到物理扬声器。';
      else if(selected)tip='已切到物理输出。'+companionHint(selected.label);
      else if(virtual.length)tip='检测到虚拟声卡：'+virtual.join('、')+'。点「一键启用物理直连」会自动卸载并切到物理输出。';
      else if(!physical)tip='没有检测到物理输出设备，请检查扬声器/耳机连接后刷新。';
      else tip=planB()
        ?'点「一键启用物理直连」选好 USB 声卡 A；用衰减线接到声卡 B/电脑麦克风口，直播伴侣麦克风选该输入。'
        :'点「一键启用物理直连」锁定物理扬声器；直播伴侣 → 音频 → 采集扬声器选同一台设备。';
    }
    hint.textContent=tip;
    hint.classList.toggle('warning',!!warning);
    hint.hidden=!hint.textContent;
    hint.parentElement.hidden=hint.hidden&&setup.hidden&&el('MonitorControl').hidden&&realismControl.hidden;
  }
  async function scan(initial=false){
    const n=++seq;
    await (initial?route.ready:route.refresh());
    if(n!==seq)return;
    const status=await api.status().catch(()=>null);
    if(n!==seq)return;
    checking=false;
    virtual=Array.isArray(status?.virtual)?status.virtual:[];
    draw();
  }
  select.onchange=()=>{problem='';done='';void route.choose(select.value)};
  plan.onchange=()=>{problem='';done='';void route.plan(plan.value);draw()};
  monitor.onchange=()=>void route.listen(monitor.checked);
  realism.onchange=()=>{done='';void route.realism(realism.checked)};
  refresh.onclick=wrap(()=>{problem='';done='';return scan()});
  setup.onclick=wrap(async()=>{
    if(busy)return;
    busy=true;problem='';done='';draw();
    try{
      // Leave the virtual sink before removing its driver so the running
      // playback context is never pointed at a device that vanishes.
      const first=preferredPhysical();
      if(first)await route.choose(first.deviceId);
      await route.realism(true);
      const result=await api.setup();
      await scan(true);
      const physical=preferredPhysical();
      if(physical&&(!route.selected||route.selected.deviceId!==physical.deviceId))
        await route.choose(physical.deviceId);
      const label=physical?'「'+physical.label+'」':'';
      if(result?.status==='done'){
        done='已卸载 '+(result.removed||[]).join('、')+'，并切到物理输出'+label+'。'+
          (result.restartRequired?'建议重启电脑，让虚拟声卡设备彻底消失。':'')+
          companionHint(physical?.label);
      }else if(result?.status==='clean'){
        done=physical
          ?'没有虚拟声卡，当前使用物理输出'+label+'。'+companionHint(physical.label)
          :'没有检测到虚拟声卡；请检查扬声器或耳机是否已连接，然后刷新。';
      }else if(result?.status==='cancelled'){
        problem=result.message||'已取消管理员授权，虚拟声卡保持原样。';
      }else{
        problem=result?.message||'操作未完成，请刷新后重试。';
      }
    }catch(error){
      problem='操作未完成：'+(error?.message||'未知错误');
    }finally{
      busy=false;draw();
    }
  });
  const rescan=()=>{clearTimeout(timer);timer=setTimeout(()=>void scan(),180)};
  navigator.mediaDevices?.addEventListener('devicechange',rescan);
  window.addEventListener('focus',rescan);
  window.addEventListener('pagehide',()=>{
    ++seq;clearTimeout(timer);
    navigator.mediaDevices?.removeEventListener('devicechange',rescan);
    window.removeEventListener('focus',rescan);route.close();
  },{once:true});
  void scan(true);
})();
