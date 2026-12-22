'use strict';
(()=>{
  const api=window.desktop?.audioDriver;
  const el=id=>document.getElementById('voice'+id);
  const panel=el('OutputRow');
  if(!panel||!api||!window.VoiceOutput||!window.VoicePlayer)return;
  const select=el('Output'),refresh=el('OutputRefresh'),hint=el('OutputHint');
  const monitor=el('Monitor'),install=el('DriverInstall'),website=el('DriverWebsite');
  const mac=api.platform==='darwin',name=mac?'BlackHole 2ch':'VB-CABLE';
  const installedHint=mac?'请在系统声音设置中启用 BlackHole。':'请重启电脑或在系统声音设置中启用 VB-CABLE。';
  let checking=true,present=false,opening=false,opened=false,problem='',signature='',timer,seq=0;
  let store;
  try{store=window.localStorage}catch{}
  const route=window.VoicePlayer.outputRoute=new window.VoiceOutput({
    platform:api.platform,media:navigator.mediaDevices,store,render:draw
  });
  const wrap=window.ButtonLoading?.wrap||((fn)=>fn);
  install.title='下载并打开 '+name+' 官方安装程序，按系统提示确认';
  panel.hidden=false;
  function draw(){
    const selected=route.selected;
    const options=[['','系统默认']];
    if(!selected&&route.pref.id)options.push([route.pref.id,(route.pref.label||'原设备')+'（已断开）']);
    const singleCable=!mac&&route.outputs.filter(d=>route.isDriver(d)).length===1;
    for(const d of route.outputs){
      const label=singleCable&&d.label==='CABLE Input (VB-Audio Virtual Cable)'?'CABLE Input (VB-CABLE)':d.label;
      options.push([d.deviceId,label]);
    }
    const next=JSON.stringify(options);
    if(signature!==next){
      select.replaceChildren(...options.map(([id,label])=>new Option(label,id)));
      signature=next;
    }
    select.value=selected?.deviceId||route.pref.id;
    select.title=selected?.label||select.selectedOptions[0]?.text||'';
    select.disabled=false;
    el('MonitorControl').hidden=!route.canListen;
    monitor.checked=route.canListen&&route.pref.monitor;
    monitor.disabled=!route.canListen;
    install.hidden=!!route.driver||present||checking&&!opening;
    install.disabled=opening;
    install.textContent=opening?'下载并校验中…':opened?'重新打开安装程序':'安装虚拟声卡';
    website.hidden=!problem||!!route.driver;
    let warning=problem;
    if(route.disconnected)warning=route.failed?'输出切换失败，暂用系统默认。':'所选设备已断开，暂用系统默认。';
    else if(route.unavailable)warning='读取音频设备失败，请检查系统权限并刷新。';
    else if(route.localId===null||route.previewFailed)warning='请将系统默认输出设为耳机或扬声器，再试听。';
    else if(route.monitorFailed)warning='本地监听未开启，直播输出不受影响。';
    else if(route.unsaved)warning='本次设置未保存。';
    let tip='';
    if(!route.driver&&present)tip=installedHint;
    else if(!route.driver&&opened)tip=mac?'请完成安装后刷新。':'请完成安装并重启电脑。';
    else if(selected&&route.driver&&route.isDriver(selected))
      tip='直播伴侣麦克风选「'+(mac?selected.label:'CABLE Output')+'」';
    else if(!selected&&route.driver)tip='已检测到 '+route.driver.label;
    else if(!install.hidden&&!opening)tip=name+' · 需系统授权';
    hint.textContent=warning||tip;
    hint.classList.toggle('warning',!!warning);
    hint.hidden=!hint.textContent;
    hint.parentElement.hidden=hint.hidden&&install.hidden&&website.hidden&&el('MonitorControl').hidden;
  }
  async function scan(initial=false){
    const n=++seq;
    await (initial?route.ready:route.refresh());
    if(n!==seq)return;
    const status=route.driver?null:await api.status().catch(()=>null);
    if(n!==seq)return;
    checking=false;
    present=!!status?.present;
    if(route.driver){opened=false;problem=''}
    draw();
  }
  select.onchange=()=>{problem='';void route.choose(select.value)};
  monitor.onchange=()=>void route.listen(monitor.checked);
  refresh.onclick=wrap(()=>scan());
  install.onclick=wrap(async()=>{
    if(opening||route.driver||present)return;
    opening=true;opened=false;problem='';draw();
    try{
      // The IPC resolves when the OS installer opens, not when a driver is
      // available. Only an explicit dropdown change selects a new device.
      const result=await api.install();
      opened=result?.status==='opened';
      if(!opened&&result?.status!=='present')problem=result?.message||'未能打开安装程序，请重试。';
    }catch{problem='未能打开安装程序，请重试。'}
    finally{opening=false;await scan()}
  });
  website.onclick=wrap(async()=>{
    try{await api.website()}catch{problem='未能打开官网。';draw()}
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
