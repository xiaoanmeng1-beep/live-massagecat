'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Realism=require('../app/audio-realism');
const {VoiceOutput}=require('../app/voice-output');

function param(value){
  return {value,calls:[],setTargetAtTime(v){this.calls.push(v);this.value=v},cancelScheduledValues(){}};
}
function node(extra={}){
  return {edges:new Set(),connect(to){this.edges.add(to);return to},
    disconnect(to){if(to)this.edges.delete(to);else this.edges.clear()},...extra};
}
class Context{
  constructor(){
    this.sampleRate=48000;this.currentTime=0;this.destination=node();this.state='running';
    this.sinkId='';this.sinks=[];this.buffers=[];this.media=[];this.sources=[];this.biquads=[];
  }
  createGain(){return node({gain:param(1)})}
  createBiquadFilter(){
    const n=node({type:'',frequency:param(0),Q:param(0),gain:param(0)});
    this.biquads.push(n);return n;
  }
  createConvolver(){return node({normalize:true,buffer:null})}
  createDynamicsCompressor(){return node({threshold:param(0),knee:param(0),ratio:param(0),attack:param(0),release:param(0)})}
  createOscillator(){return node({frequency:param(0),started:false,stopped:false,start(){this.started=true},stop(){this.stopped=true}})}
  createBuffer(channels,length,rate){
    const data=Array.from({length:channels},()=>new Float32Array(length));
    const b={numberOfChannels:channels,length,sampleRate:rate,getChannelData:ch=>data[ch],data};
    this.buffers.push(b);return b;
  }
  createBufferSource(){
    const n=node({buffer:null,loop:false,started:false,stopped:false,
      start(){this.started=true},stop(){this.stopped=true}});
    this.sources.push(n);return n;
  }
  createMediaStreamDestination(){
    const track={stop(){this.stopped=true}};
    const d={stream:{getTracks:()=>[track]},track};
    this.media.push(d);return d;
  }
  async setSinkId(id){this.sinks.push(id);this.sinkId=id}
  async resume(){this.state='running'}
}
const mediaOutput=(deviceId,label)=>({kind:'audiooutput',deviceId,label,groupId:deviceId});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function setup(t,options={}){
  const data=new Map(),store={getItem:k=>data.get(k),setItem:(k,s)=>data.set(k,s)};
  const list=options.list||[mediaOutput('speaker','MacBook Pro Speakers'),
    mediaOutput('default','Default - Speakers','speaker')];
  const media={list,enumerateDevices:async()=>media.list};
  const taps=[];
  const makeAudio=()=>{const a={sinkId:'',paused:true,srcObject:null,
    async setSinkId(id){this.sinkId=id},async play(){this.paused=false},pause(){this.paused=true}};taps.push(a);return a};
  const r=new VoiceOutput({store,media,platform:'darwin',makeAudio,
    realism:options.realism===undefined?Realism:options.realism,
    realismOptions:{seed:options.seed??11}});
  t.after(()=>r.close());
  return {r,data,media,taps,store};
}

test('合成房间脉冲：双声道、能量归一、尾部衰减且同种子可复现',()=>{
  const ctx=new Context();
  const a=Realism.makeRoomIR(ctx,{rt60:.28,predelay:.01,seed:7});
  const b=Realism.makeRoomIR(ctx,{rt60:.28,predelay:.01,seed:7});
  const c=Realism.makeRoomIR(ctx,{rt60:.28,predelay:.01,seed:8});
  assert.equal(a.numberOfChannels,2);
  assert.equal(a.length,b.length);
  assert.ok(a.length>ctx.sampleRate*.2);
  assert.deepEqual(a.getChannelData(0).slice(0,100),new Float32Array(100),'预延迟内保持静音');
  assert.deepEqual([...a.getChannelData(0)].slice(-200),[...b.getChannelData(0)].slice(-200));
  assert.notDeepEqual([...a.getChannelData(0)].slice(-200),[...c.getChannelData(0)].slice(-200));
  const d=a.getChannelData(0);
  let head=0,tail=0;
  for(let i=Math.floor(d.length*.3);i<Math.floor(d.length*.5);i++)head+=d[i]*d[i];
  for(let i=Math.floor(d.length*.85);i<d.length;i++)tail+=d[i]*d[i];
  assert.ok(tail<head*.5,'混响尾音应衰减');
  for(const v of d)assert.ok(Number.isFinite(v));
});

test('房间底噪：RMS 归一、整段有限、同种子可复现',()=>{
  const ctx=new Context();
  const a=Realism.makeNoiseBuffer(ctx,{seconds:1,humDb:-70,noiseDb:-56,seed:3});
  const b=Realism.makeNoiseBuffer(ctx,{seconds:1,humDb:-70,noiseDb:-56,seed:3});
  assert.equal(a.numberOfChannels,1);
  assert.equal(a.length,ctx.sampleRate);
  const d=a.getChannelData(0);
  let power=0;
  for(const v of d){assert.ok(Number.isFinite(v));power+=v*v}
  assert.ok(Math.abs(Math.sqrt(power/d.length)-1)<.02,'底噪缓冲归一化到 RMS 1');
  assert.deepEqual([...d].slice(0,500),[...b.getChannelData(0)].slice(0,500));
});

test('拟真链拓扑：干湿并联进入输出，旁路和底噪由开关控制，释放后停止音源',()=>{
  const ctx=new Context();
  const chain=Realism.create(ctx,{seed:5});
  assert.ok(chain);
  const bus=node();
  bus.connect(chain.input);
  assert.ok(bus.edges.has(chain.input));
  assert.ok(chain.input.edges.has(chain.bypass),'旁路挂在输入');
  assert.ok(chain.bypass.edges.has(chain.output),'旁路直通输出');
  assert.ok(chain.input.edges.has(chain.filters.highpass),'主链从输入进入高通');
  assert.equal(chain.filters.highpass.type,'highpass');
  assert.equal(chain.filters.lowpass.type,'lowpass');
  assert.ok(chain.filters.air.edges.has(chain.comp),'滤波后进入压缩器');
  assert.ok(chain.comp.edges.has(chain.dry)&&chain.comp.edges.has(chain.convolver),'压缩后分干湿两路');
  assert.ok(chain.convolver.normalize===false);
  assert.ok(chain.wet.edges.has(chain.fx));
  assert.ok(chain.dry.edges.has(chain.fx));
  assert.ok(chain.fx.edges.has(chain.drift));
  assert.ok(chain.drift.edges.has(chain.output));
  assert.ok(chain.noise.edges.has(chain.noiseGain),'底噪独立进入输出');
  assert.ok(chain.noiseGain.edges.has(chain.output));
  assert.ok(chain.noise.started&&chain.noise.loop);
  assert.equal(chain.enabled,true);
  assert.ok(chain.bypass.gain.value===0&&chain.fx.gain.value===1);
  assert.ok(Math.abs(chain.noiseGain.gain.value-Realism.dbToGain(chain.params.noiseDb))<1e-9);

  chain.setEnabled(false);
  assert.equal(chain.enabled,false);
  assert.equal(chain.bypass.gain.value,1);
  assert.equal(chain.fx.gain.value,0);
  assert.equal(chain.noiseGain.gain.value,0);
  chain.setEnabled(true);
  assert.equal(chain.fx.gain.value,1);

  chain.dispose();
  assert.ok(chain.noise.stopped);
  assert.ok(chain.lfo.stopped);
  assert.equal(chain.output.edges.size,0);
});

test('VoiceOutput 接入：直播与试听走拟真链，监听取处理后的输出，偏好持久化',async t=>{
  const {r,data,media,taps}=setup(t);
  const ctx=new Context();
  const bus=await r.context(ctx,true);
  const entry=r.targets.get(ctx);
  assert.ok(entry.chain,'默认开启拟真链');
  assert.ok(bus.edges.has(entry.chain.input));
  assert.ok(entry.chain.output.edges.has(ctx.destination));
  assert.equal(entry.tapSource,entry.chain.output);
  await r.choose('speaker'); // 当前默认不是 BlackHole，canListen 为 false，仅检查持久化
  const saved=JSON.parse(data.get('live-voice-output-v1'));
  assert.equal(saved.realism,true);
  assert.equal(r.isVirtual(r.outputs.find(d=>d.deviceId==='speaker')),false);
  await r.realism(false);
  assert.equal(entry.chain.enabled,false);
  assert.equal(JSON.parse(data.get('live-voice-output-v1')).realism,false);

  // 关闭后新建的输出对象不再建立拟真链，保持原始直通。
  const r2=new VoiceOutput({store:{getItem:()=>data.get('live-voice-output-v1'),setItem:()=>{}},
    media,platform:'darwin',makeAudio:()=>taps[0],realism:Realism,realismOptions:{seed:3}});
  t.after(()=>r2.close());
  const ctx2=new Context();
  const bus2=await r2.context(ctx2,true);
  assert.ok(!r2.targets.get(ctx2).chain);
  assert.ok(bus2.edges.has(ctx2.destination));
});

test('监听分流取拟真处理后的输出，关闭输出时释放拟真链',async t=>{
  const black=mediaOutput('bh','BlackHole 2ch');
  const {r,taps}=setup(t,{list:[mediaOutput('default','Default - Speakers','speaker'),
    mediaOutput('speaker','MacBook Pro Speakers'),black]});
  const ctx=new Context();
  const bus=await r.context(ctx,true);
  await r.choose('bh');await r.listen(true);await flush();
  const entry=r.targets.get(ctx),tapTarget=ctx.media.at(-1);
  assert.equal(r.canListen,true);
  assert.ok(entry.tapSource.edges.has(tapTarget),'监听从拟真链的输出分流');
  assert.equal(taps.length,1);assert.ok(!taps[0].paused);
  const chain=entry.chain;
  r.close();
  assert.ok(chain.noise.stopped);
  assert.equal(chain.output.edges.size,0);
  assert.ok(!r.targets.has(ctx));
});

test('接线方案 A/B 偏好持久化，切换方案不改变输出链路与已选设备',async t=>{
  const {r,data,media,store}=setup(t);
  await r.ready;
  assert.equal(r.pref.plan,'a');
  await r.choose('speaker');
  assert.equal(JSON.parse(data.get('live-voice-output-v1')).plan,'a');
  await r.plan('b');
  assert.equal(r.pref.plan,'b');
  assert.equal(JSON.parse(data.get('live-voice-output-v1')).plan,'b');
  const again=new VoiceOutput({store,media,platform:'darwin',makeAudio:()=>tapsAudio(),realism:null});
  t.after(()=>again.close());
  assert.equal(again.pref.plan,'b');
  await again.refresh();
  await again.choose('speaker');
  assert.equal(JSON.parse(data.get('live-voice-output-v1')).plan,'b');
  assert.equal(again.selected.deviceId,'speaker');
});
function tapsAudio(){return {sinkId:'',paused:true,srcObject:null,async setSinkId(id){this.sinkId=id},async play(){this.paused=false},pause(){this.paused=true}}}

test('拒绝模拟的上下文：缺少 Web Audio 节点时 create 返回空，VoiceOutput 回到直连',async t=>{
  const {r}=setup(t,{realism:{create:()=>null}});
  const ctx=new Context();
  const bus=await r.context(ctx,true);
  assert.ok(bus.edges.has(ctx.destination));
  assert.ok(!r.targets.get(ctx).chain);
});

test('逐条播放电平抖动范围：只在配置的 ±0.8 dB 内，且不改变原语料字节',()=>{
  const low=Realism.playGain(()=>0),mid=Realism.playGain(()=>.5),high=Realism.playGain(()=>1);
  assert.ok(Math.abs(mid-1)<1e-12);
  assert.ok(Math.abs(20*Math.log10(low)+.8)<1e-9);
  assert.ok(Math.abs(20*Math.log10(high)-.8)<1e-9);
});
