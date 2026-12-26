// Output devices only. Never request a microphone stream or change the OS
// default. A device ID belongs to this machine, not the shared speech library.
(function(root){
'use strict';
const key='live-voice-output-v1';
const blackHole=/\bBlackHole\s*(?:2|16|64)\s*ch\b/i;
const cable=/\bCABLE Input\b/i;
const loopback=label=>blackHole.test(label)||cable.test(label)||
  /VB-Audio|CABLE In 16 Ch|Soundflower|Loopback Audio|OrayVirtualAudio/i.test(label);
const supported=(platform,label)=>platform==='darwin'?blackHole.test(label):platform==='win32'&&cable.test(label);
const same=(a,b)=>!!a&&!!b&&(a.deviceId===b.deviceId||!!a.groupId&&a.groupId===b.groupId);
function read(store){
  try{
    const saved=JSON.parse(store.getItem(key));
    if(typeof saved?.id==='string'&&typeof saved.label==='string')
      return {id:saved.id,label:saved.label,monitor:saved.monitor===true,realism:saved.realism!==false,
        plan:saved.plan==='b'?'b':'a'};
  }catch{}
  // Realism defaults on: newly installed builds should not broadcast a
  // digitally silent, perfectly bandwidth-limited signal. Plan A (physical
  // output + companion speaker capture) is the zero-hardware default.
  return {id:'',label:'',monitor:false,realism:true,plan:'a'};
}
function find(outputs,pref){
  if(!pref.id)return null;
  const match=outputs.find(d=>d.deviceId===pref.id);
  if(match)return match;
  // The driver may get a new ID on reinstall. Don't guess between duplicates.
  const byLabel=outputs.filter(d=>d.label&&d.label===pref.label);
  return byLabel.length===1?byLabel[0]:null;
}
async function setSink(device,id){
  if((device.sinkId||'')===id)return;
  if(typeof device.setSinkId!=='function')throw Error('不支持切换输出');
  await device.setSinkId(id);
}

class VoiceOutput{
  constructor({media,store,platform,render=()=>{},makeAudio=()=>new Audio(),realism=globalThis.VoiceRealism,realismOptions}){
    Object.assign(this,{media,store,platform,render,makeAudio,realismFactory:realism,realismOptions});
    this.pref=read(store);
    this.outputs=[];
    this.targets=new Map();
    this.pending=Promise.resolve();
    this.generation=0;
    this.localId='';
    this.ready=this.refresh();
  }
  async refresh(){
    const generation=++this.generation;
    let list;
    try{list=await this.media.enumerateDevices()}catch{}
    if(this.closed||generation!==this.generation)return;
    const outputs=(list||[]).filter(d=>d.kind==='audiooutput');
    this.unavailable=!list||outputs.length>0&&!outputs.some(d=>d.label);
    this.outputs=outputs.filter(d=>d.deviceId&&d.deviceId!=='default'&&d.deviceId!=='communications'&&d.label);
    this.driver=this.outputs.find(d=>supported(this.platform,d.label));
    this.defaultDevice=outputs.find(d=>d.deviceId==='default');
    const current=this.outputs.find(d=>same(d,this.defaultDevice));
    // Some installers change the OS default to the cable. Never feed a
    // private audition back into it, or duplicate the live audio there.
    this.localId='';
    if(loopback(this.defaultDevice?.label||'')||loopback(current?.label||'')){
      const local=this.outputs.filter(d=>!loopback(d.label)&&!same(d,this.defaultDevice));
      const previous=local.find(d=>d.deviceId===this.lastLocal);
      const physical=previous||local.find(d=>/MacBook|Built-in Output|Speakers\b|Headphones\b|扬声器|耳机/i.test(d.label));
      this.localId=physical?.deviceId??null;
    }else if(current)this.lastLocal=current.deviceId;
    return this.reconcile(true);
  }
  choose(id){
    const device=this.outputs.find(d=>d.deviceId===id);
    if(id&&!device)return this.refresh();
    this.save({id,label:device?.label||'',monitor:this.pref.monitor,realism:this.pref.realism!==false,plan:this.pref.plan==='b'?'b':'a'});
    return this.reconcile(true);
  }
  listen(value){
    this.save({...this.pref,monitor:!!value});
    return this.reconcile();
  }
  // Toggle microphone/room coloration on already-running contexts without
  // touching the queue, the sink or the current clip.
  realism(value){
    this.save({...this.pref,realism:!!value});
    for(const r of this.targets.values()){
      if(value&&r.bus&&!r.chain)this.attachRealism(r,true);
      r.chain?.setEnabled?.(!!value);
    }
    return this.pending;
  }
  // A context first used with realism off is wired straight to its sinks.
  // Insert a dry bypass on first enable, then let setEnabled crossfade it.
  // Keep both the input bus and the monitor stream alive through the switch.
  attachRealism(r,rewire=false){
    const {node:ctx,bus,live}=r;
    if(!this.realismFactory?.create||ctx.state==='closed')return false;
    const sinks=[ctx.destination];
    if(r.tap?.target)sinks.push(r.tap.target);
    let chain;
    const detached=[];
    try{
      chain=this.realismFactory.create(ctx,{...this.realismOptions,live,enabled:!rewire});
      if(!chain?.input||!chain?.output){chain?.dispose?.();return false}
      bus.connect(chain.input);
      for(const sink of sinks)chain.output.connect(sink);
      if(rewire)for(const sink of sinks){
        bus.disconnect(sink);
        detached.push(sink);
      }
      r.chain=chain;
      r.tapSource=chain.output;
      return true;
    }catch{
      // A missing Web Audio feature must not silence the working dry route.
      for(const sink of detached)try{bus.connect(sink)}catch{}
      if(chain?.input)try{bus.disconnect(chain.input)}catch{}
      try{chain?.dispose?.()}catch{}
      return false;
    }
  }
  // Wiring guide only: A = companion captures the speaker; B = USB sound
  // card looped into a real microphone input. Playback routing is identical
  // (the selected physical output); this preference changes the guidance.
  plan(value){
    this.save({...this.pref,plan:value==='b'?'b':'a'});
    return this.pending;
  }
  isVirtual(d){return loopback(d?.label||'')}
  save(pref){
    this.pref=pref;
    try{this.store.setItem(key,JSON.stringify(pref));this.unsaved=false}
    catch{this.unsaved=true}
  }
  get selected(){return find(this.outputs,this.pref)}
  isDriver(d){return supported(this.platform,d.label)}
  get disconnected(){return !!this.pref.id&&(!this.selected||this.failed)}
  get canListen(){
    const out=this.selected;
    return !!out&&!this.failed&&this.localId!==null&&
      (this.localId?out.deviceId!==this.localId:!same(out,this.defaultDevice));
  }
  // Serialize sink changes: a slow response to an old selection must not
  // overtake a new selection or a USB disconnect. Do not touch the queue.
  reconcile(retry=false){
    this.pending=this.pending.then(async()=>{
      if(this.closed)return;
      if(retry)this.failed=false;
      this.previewFailed=false;this.monitorFailed=false;
      const liveId=this.failed?'':this.selected?.deviceId||'';
      const routes=[...this.targets.values()];
      for(const r of routes){
        if(r.live&&(!this.canListen||!this.pref.monitor||r.tap?.id!==this.localId||
          r.node.sinkId!==liveId))this.stopTap(r);
      }
      await Promise.all(routes.map(async r=>{
        if(!this.targets.has(r.node))return;
        const id=r.live?liveId:this.localId;
        if(!r.live&&(id===null||(r.node.sinkId||'')!==id))this.mute(r,true);
        if(id===null)return;
        try{
          await setSink(r.node,id);
          if(!r.live)this.mute(r,false);
        }catch{
          if(!this.targets.has(r.node))return;
          if(r.live)this.failed=true;
          else this.previewFailed=true;
        }
      }));
      if(this.failed)await Promise.all(routes.filter(r=>r.live).map(r=>setSink(r.node,'').catch(()=>{})));
      for(const r of routes){
        if(!r.live||!this.targets.has(r.node))continue;
        if(r.bus&&r.node.state==='suspended'&&r.interrupted){
          r.interrupted=false;
          void r.node.resume().catch(()=>{});
        }
        if(this.canListen&&this.pref.monitor)this.startTap(r);
        else this.stopTap(r);
      }
      this.render(this);
    });
    return this.pending;
  }
  mute(r,muted){
    if(r.bus)r.bus.gain.value=muted?0:1;
    else if(muted&&!r.node.muted){r.node.muted=true;r.mutedByUs=true}
    else if(!muted&&r.mutedByUs){r.node.muted=false;r.mutedByUs=false}
  }
  async context(ctx,live){
    await this.ready;
    if(!this.targets.has(ctx)){
      const bus=ctx.createGain();
      // Realism sits between the mixed bus and the sink. The local monitor
      // taps the processed side so what is heard locally matches the stream.
      const route={node:ctx,live,bus,chain:null,tapSource:bus};
      if(!this.pref.realism||!this.attachRealism(route))bus.connect(ctx.destination);
      const ended=()=>{if(ctx.state==='closed')this.release(ctx)};
      const lost=()=>{
        // Chromium can suspend a running context before devicechange fires.
        // Restore the same context/clock rather than replaying the turn.
        const r=this.targets.get(ctx);
        if(!r||!live||!this.pref.id||this.failed)return;
        r.interrupted=true;
        this.failed=true;
        void this.reconcile();
      };
      ctx.addEventListener?.('statechange',ended);
      ctx.addEventListener?.('error',lost);
      this.targets.set(ctx,Object.assign(route,{ended,lost}));
      this.reconcile();
    }
    await this.pending;
    return this.targets.get(ctx)?.bus||ctx.destination;
  }
  async element(audio,live){
    const r={node:audio,live};
    this.targets.set(audio,r);
    await this.ready;
    if(this.targets.get(audio)!==r)return;
    await this.reconcile();
  }
  // Only the already-mixed, post-fade broadcast goes to the second sink.
  // No extra decode, queue entry, avatar track, receipt or TTS job.
  async startTap(r){
    if(r.tap)return;
    const tap=r.tap={id:this.localId};
    try{
      const audio=tap.audio=this.makeAudio();
      await setSink(audio,tap.id);
      if(r.tap!==tap)return;
      if(r.bus){
        tap.target=r.node.createMediaStreamDestination();
        (r.tapSource||r.bus).connect(tap.target);
        tap.connected=true;
        audio.srcObject=tap.target.stream;
      }else audio.srcObject=r.node.captureStream();
      await audio.play();
    }catch{
      if(r.tap!==tap)return;
      this.stopTap(r);
      this.monitorFailed=true;
      this.render(this);
    }
  }
  stopTap(r){
    const tap=r.tap;
    if(!tap)return;
    r.tap=null;
    // A failed or already detached monitor must not disconnect the main
    // destination or reject subsequent output changes.
    if(tap.connected)try{(r.tapSource||r.bus).disconnect(tap.target)}catch{}
    const stream=tap.target?.stream||tap.audio?.srcObject;
    if(tap.audio){
      tap.audio.pause();
      tap.audio.srcObject=null;
    }
    stream?.getTracks().forEach(t=>t.stop());
  }
  release(node){
    const r=this.targets.get(node);
    if(!r)return;
    this.targets.delete(node);
    this.stopTap(r);
    r.chain?.dispose?.();
    if(r.bus){
      node.removeEventListener?.('statechange',r.ended);
      node.removeEventListener?.('error',r.lost);
      r.bus.disconnect();
    }
  }
  close(){
    this.closed=true;
    for(const node of this.targets.keys())this.release(node);
  }
}
if(typeof module!=='undefined'&&module.exports)module.exports={VoiceOutput,supported};
else root.VoiceOutput=VoiceOutput;
})(globalThis);
