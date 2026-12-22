'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {VoiceOutput,supported}=require('../app/voice-output');
const VoicePlayer=require('../app/voice-playback');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const output=(deviceId,label,groupId=deviceId)=>({kind:'audiooutput',deviceId,label,groupId});
const local=output('speaker','MacBook Pro Speakers'),def=output('default','Default - Speakers','speaker');
const black=output('bh','BlackHole 2ch'),vb=output('vb','CABLE Input (VB-Audio Virtual Cable)');
const prefsId='live-voice-output-v1';
class Sink extends EventTarget{
  constructor(){super();this.sinkId='';this.sinks=[];this.muted=false;this.paused=true}
  async setSinkId(id){
    this.sinks.push(id);
    if(this.reject===id)throw Error('NotFoundError');
    this.sinkId=id;
  }
  async play(){this.paused=false}
  pause(){this.paused=true}
  captureStream(){return stream()}
}
function stream(){
  const track={stop(){this.stopped=true}};
  return {getTracks:()=>[track]};
}
class Context extends Sink{
  constructor(){
    super();this.state='running';this.destination={};this.currentTime=0;
    this.nodes=[];this.sources=[];this.reads=0;
  }
  createGain(){
    const node={gain:{value:1,setValueAtTime(){},linearRampToValueAtTime(){}},edges:new Set(),
      connect(to){this.edges.add(to)},disconnect(to){if(to)this.edges.delete(to);else this.edges.clear()}};
    this.nodes.push(node);return node;
  }
  createMediaStreamDestination(){return {stream:stream()}}
  async resume(){this.state='running'}
  async decodeAudioData(){this.reads++;return {duration:2}}
  createBufferSource(){
    const n={connect(g){this.g=g},disconnect(){},start(){this.started=true},stop(){this.stopped=true}};
    this.sources.push(n);return n;
  }
}
function setup(t,platform='darwin',list=[def,local,black],initial={}){
  const data=new Map(Object.entries(initial)),store={getItem:k=>data.get(k),setItem:(k,s)=>data.set(k,s)};
  const media={list,enumerateDevices:async()=>media.list};
  const taps=[],makeAudio=()=>{const a=new Sink();taps.push(a);return a};
  const r=new VoiceOutput({store,media,platform,makeAudio});
  t.after(()=>r.close());return {r,media,data,taps,makeAudio,store};
}

test('只识别播放端：Mac/Windows 虚拟声卡、同名输入、16声道副端口和普通设备',async t=>{
  for(const label of ['BlackHole 2ch','BlackHole 16ch','BlackHole 64ch'])assert.ok(supported('darwin',label));
  assert.ok(supported('win32',vb.label));
  for(const label of ['CABLE Output','CABLE In 16 Ch (VB-Audio Virtual Cable)','Headphones','BlackHole 2ch'])
    assert.equal(supported('win32',label),false);
  const {r,media,data}=setup(t,'win32',[def,local,{...vb,kind:'audioinput'},output('communications',vb.label)]);
  await r.ready;
  assert.equal(r.driver,undefined);assert.deepEqual(r.outputs,[local]);
  media.list.push(vb);
  await r.refresh();
  assert.equal(r.driver,vb);assert.equal(r.selected,null);
  assert.equal(data.size,0,'安装后不代替用户切换');
});

test('手选直播输出、重启保存：连贯播放参数独立，普通话术试听一直留在默认设备',async t=>{
  const original={'live-voice-rules-v2':'{"continuousPlayback":false,"playbackGapMs":2300}'};
  const {r,media,data,store}=setup(t,'darwin',[def,local,black],original);
  const live=new Context(),audition=new Context(),html=new Sink(),fallback=new Sink();
  await r.context(live,true);await r.context(audition,false);
  await r.element(html,false);await r.element(fallback,true);
  await r.choose('bh');
  assert.deepEqual([live.sinkId,fallback.sinkId,html.sinkId,audition.sinkId],['bh','bh','','']);
  assert.equal(data.get('live-voice-rules-v2'),original['live-voice-rules-v2']);
  const again=new VoiceOutput({store,platform:'darwin',media});
  t.after(()=>again.close());
  const ctx=new Context();await again.context(ctx,true);
  assert.equal(ctx.sinkId,'bh');
  await again.choose('');assert.equal(ctx.sinkId,'');
  assert.equal(JSON.parse(data.get(prefsId)).id,'');
});

test('监听只分流已经混音的那一路，不再合成或播放第二份，退出监听释放音轨',async t=>{
  const {r,taps}=setup(t);
  const ctx=new Context(),bus=await r.context(ctx,true);
  await r.choose('bh');
  assert.equal(taps.length,0);assert.ok(bus.edges.has(ctx.destination));
  await r.listen(true);await flush();
  assert.equal(bus.edges.size,2);assert.equal(taps.length,1);assert.ok(!taps[0].paused);
  assert.equal(taps[0].sinkId,'');assert.equal(ctx.sinkId,'bh');
  const track=taps[0].srcObject.getTracks()[0];
  await r.refresh();await r.context(ctx,true);assert.equal(taps.length,1);
  await r.listen(false);assert.ok(track.stopped);assert.equal(taps[0].srcObject,null);
  assert.ok(taps[0].paused);assert.equal(bus.edges.size,1);
  await r.choose('speaker');assert.equal(r.canListen,false);
  await r.listen(true);assert.equal(taps.length,1,'当前输出和默认相同，禁止双播');
});

test('已选声卡断开立即转默认，保留原选择，重新插入后按新设备 ID 恢复且不串到重名设备',async t=>{
  const {r,media,taps,data}=setup(t);
  const ctx=new Context();await r.context(ctx,true);await r.choose('bh');await r.listen(true);
  const previous=data.get(prefsId);
  media.list=[def,local];await r.refresh();
  assert.equal(ctx.sinkId,'');assert.ok(r.disconnected);assert.equal(data.get(prefsId),previous);
  assert.ok(taps[0].paused);assert.equal(r.canListen,false);
  media.list.push(output('a',black.label),output('b',black.label));await r.refresh();
  assert.equal(ctx.sinkId,'');assert.ok(r.disconnected);
  media.list.pop();await r.refresh();await flush();
  assert.equal(ctx.sinkId,'a');assert.equal(r.disconnected,false);assert.equal(taps.length,2);
  assert.equal(taps.filter(t=>!t.paused).length,1);
  await r.choose('');assert.ok(taps[1].paused);
});

test('运行中的设备报错早于设备列表变更，仍用原时钟恢复，不重复播放',async t=>{
  const {r,taps}=setup(t);
  const ctx=new Context(),bus=await r.context(ctx,true);
  await r.choose('bh');await r.listen(true);
  ctx.state='suspended';ctx.dispatchEvent(new Event('error'));await r.pending;
  assert.equal(ctx.state,'running');assert.equal(ctx.sinkId,'');assert.ok(r.disconnected);assert.ok(taps[0].paused);
  await r.element(new Sink(),false);
  assert.equal(ctx.sinkId,'','试听不会把报错设备抢回去');
  await r.refresh();assert.equal(ctx.sinkId,'bh');assert.equal(await r.context(ctx,true),bus);
  ctx.state='closed';ctx.dispatchEvent(new Event('statechange'));assert.ok(!r.targets.has(ctx));
});

test('选择失败暂用默认，主输出继续；监听失败独立报告，不回退直播声卡',async t=>{
  const {r}=setup(t);
  const ctx=new Context();await r.context(ctx,true);ctx.reject='bh';
  await r.choose('bh');assert.equal(ctx.sinkId,'');assert.ok(r.disconnected);
  ctx.reject=null;await r.refresh();assert.equal(ctx.sinkId,'bh');
  r.makeAudio=()=>{const audio=new Sink();audio.play=()=>Promise.reject(Error('NotAllowed'));return audio};
  await r.listen(true);await flush();
  assert.equal(ctx.sinkId,'bh');assert.ok(!r.disconnected);assert.ok(r.monitorFailed);
});

test('监听连接中断时清理音轨，不能误断直播或卡住后续切换',async t=>{
  const {r}=setup(t),ctx=new Context();
  const bus=await r.context(ctx,true);
  await r.choose('bh');
  const monitor=stream(),track=monitor.getTracks()[0];
  ctx.createMediaStreamDestination=()=>({stream:monitor});
  bus.connect=()=>{throw Error('Monitor not connected')};
  const disconnect=bus.disconnect.bind(bus);
  bus.disconnect=target=>{if(target)throw Error('No such edge');disconnect()};
  await r.listen(true);await flush();
  assert.equal(r.monitorFailed,true);assert.ok(track.stopped);
  assert.ok(bus.edges.has(ctx.destination));assert.equal(ctx.sinkId,'bh');
  await r.choose('');assert.equal(ctx.sinkId,'');
});

test('系统默认被改成声卡时，试听和监听保持在本地，不将试听发回直播',async t=>{
  const {r,media,taps}=setup(t);
  const ctx=new Context(),audio=new Sink();
  await r.context(ctx,true);await r.element(audio,false);
  const changed=output('default','Default - BlackHole 2ch','bh');
  media.list=[changed,black,local];await r.refresh();await r.choose('bh');await r.listen(true);await flush();
  assert.equal(ctx.sinkId,'bh');assert.equal(audio.sinkId,'speaker');assert.ok(!audio.muted);
  assert.equal(taps[0].sinkId,'speaker');
  media.list=[changed,black];await r.refresh();
  assert.equal(r.localId,null);assert.ok(audio.muted);assert.ok(taps[0].paused);
  media.list=[def,local,black];await r.refresh();
  assert.equal(audio.sinkId,'');assert.ok(!audio.muted);
});

test('刷新和手选异步竞态：旧设备列表和较慢的切换结果不能覆盖用户最后的选择',async t=>{
  const {r,media}=setup(t);
  const ctx=new Context();await r.context(ctx,true);
  let finish;
  media.enumerateDevices=()=>new Promise(resolve=>finish=resolve);
  const older=r.refresh();media.enumerateDevices=async()=>[def,local,black,vb];
  await r.refresh();finish([def,local]);await older;assert.equal(r.outputs.length,3);
  let allow;
  ctx.setSinkId=async id=>{if(id==='bh')await new Promise(resolve=>allow=resolve);ctx.sinkId=id};
  const one=r.choose('bh');await flush();const two=r.choose('vb');allow();await Promise.all([one,two]);
  assert.equal(ctx.sinkId,'vb');assert.equal(r.selected.deviceId,'vb');
  media.enumerateDevices=()=>Promise.reject(Error('Permission denied'));
  await r.refresh();assert.equal(ctx.sinkId,'');assert.ok(r.unavailable);assert.equal(r.pref.id,'vb');
});

test('真实播放入口：预解码不发声，所有直播场景走指定口，试听另走本地；回调和口型各一次',async t=>{
  const {r}=setup(t);await r.ready;await r.choose('bh');
  const old=global.AudioContext,contexts=[];
  global.AudioContext=class extends Context{constructor(){super();contexts.push(this)}};
  VoicePlayer.outputRoute=r;
  t.after(()=>{delete VoicePlayer.outputRoute;global.AudioContext=old;for(const c of contexts)c.state='closed'});
  const bytes=new Uint8Array(140);
  await VoicePlayer.primeWav(bytes);
  assert.equal(contexts[0].sources.length,0);assert.equal(contexts[0].reads,1);
  for(const scene of ['quote','welcome','comment','intro','missing',undefined]){
    let ended=0,started=0;
    const stop=VoicePlayer.playWav(bytes,()=>ended++,()=>started++,scene,scene?{enabled:true,clock:{},scene}:undefined);
    await flush();
    const ctx=contexts[scene?0:1],src=ctx.sources.at(-1);
    assert.equal(ctx.sinkId,scene?'bh':'');assert.ok(src.started);
    assert.ok(src.g.edges.has(r.targets.get(ctx).bus));
    assert.equal([...VoicePlayer.broadcasts()].length,scene?1:0);
    await new Promise(resolve=>setTimeout(resolve,23));
    src.onended();stop();assert.equal(ended,1);assert.equal(started,1);
    assert.equal([...VoicePlayer.broadcasts()].length,0);
  }
  assert.equal(contexts[0].reads,1);assert.equal(contexts[1].reads,1);
});

test('备用 HTML 播放器和昵称拼接两段都先选设备再出声，中途停止不复活',async t=>{
  const {r}=setup(t);await r.ready;await r.choose('bh');
  const old=global.Audio,oldCtx=global.AudioContext,calls=[],parts=[];
  delete global.AudioContext;VoicePlayer.outputRoute=r;
  global.Audio=class extends Sink{
    constructor(){super();parts.push(this)}
    async play(){calls.push(this.sinkId);this.paused=false;this.onplaying?.()}
    removeAttribute(){}load(){}
  };
  t.after(()=>{global.Audio=old;global.AudioContext=oldCtx;delete VoicePlayer.outputRoute});
  const bytes=new Uint8Array(4),stop=VoicePlayer.playWavPair(bytes,bytes,()=>{},null,'comment');
  await flush();assert.deepEqual(calls,['bh']);parts[0].onended();await flush();
  assert.deepEqual(calls,['bh','bh']);stop();assert.equal(r.targets.size,0);
  const cancel=VoicePlayer.playWav(bytes,()=>{},null,'quote');
  cancel();await flush();assert.equal(calls.length,2);assert.equal(r.targets.size,0);
});
