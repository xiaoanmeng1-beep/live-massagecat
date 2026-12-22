'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const VoicePlayer=require('../app/voice-playback');
const {LivePlayer}=require('../app/live-voice');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function close(a,b,epsilon=.0001){assert.ok(Math.abs(a-b)<epsilon,a+' vs '+b)}

// A clock and PCM are enough to inspect the actual start/stop and gain
// scheduled by VoicePlayer; a test must never use the machine's speakers.
function output(t,pcm){
  const old=global.AudioContext,starts=[],ramps=[];
  let context,decodes=0;
  global.AudioContext=class{
    constructor(){context=this;this.state='running';this.currentTime=2}
    async decodeAudioData(){
      decodes++;
      return {duration:pcm.length/1000,sampleRate:1000,numberOfChannels:1,getChannelData:()=>pcm};
    }
    createBufferSource(){
      return {connect(){},disconnect(){},start(at,offset=0,duration=this.buffer.duration){
        Object.assign(this,{at,offset,duration,end:at+duration});starts.push(this);
      },stop(at){this.stopAt=at}};
    }
    createGain(){
      return {connect(){},disconnect(){},gain:{
        setValueAtTime(){},linearRampToValueAtTime(...args){ramps.push(args)},cancelAndHoldAtTime(){}
      }};
    }
  };
  const clock={};
  async function play(flow,bytes=Buffer.of(1)){
    let finished=0;
    const stop=VoicePlayer.playWav(bytes,()=>finished++,null,flow?.scene,flow&&{clock,...flow});
    await flush();
    const node=starts.at(-1);
    return {node,stop,end(){
      context.currentTime=node.end;node.onended();assert.equal(finished,1);stop();
    }};
  }
  t.after(()=>{if(context)context.state='closed';if(old)global.AudioContext=old;else delete global.AudioContext});
  return {starts,ramps,clock,play,context:()=>context,decodes:()=>decodes};
}
test('直播预解码复用一次：只略过首尾，多句中间的停顿、原音和试听不动',async t=>{
  const pcm=new Float32Array(2000).fill(.08,300,800).fill(.08,1100,1500);
  const saved=pcm.slice(),r=output(t,pcm),b=Buffer.of(5);
  const result=await Promise.all([VoicePlayer.primeWav(b),VoicePlayer.primeWav(b)]);
  assert.deepEqual(result,[1370,1370]);assert.equal(r.decodes(),1);assert.equal(r.starts.length,0);
  assert.deepEqual([...VoicePlayer.broadcasts()],[]);
  const live=await r.play({scene:'intro'},b);
  assert.equal(r.decodes(),1);close(live.node.offset,.23);close(live.node.duration,1.37);
  assert.deepEqual(pcm,saved);assert.equal([...VoicePlayer.broadcasts()].length,1);
  close(r.ramps[0][0],1.41);assert.equal(r.ramps.at(-1)[0],0);
  live.end();assert.deepEqual([...VoicePlayer.broadcasts()],[]);
  const preview=await r.play(null,b);
  assert.equal(r.decodes(),2);close(preview.node.offset,0);close(preview.node.duration,2);
  assert.equal(r.ramps.at(-2)[0],1);preview.end();
});
test('同组、换组、报价、观众和男女声：把录音两头的静音计入实际换气，不额外叠等待',async t=>{
  const r=output(t,new Float32Array(1300).fill(.1,100,1100));
  let previous;
  const take=async(scene,seconds,gender='male',group)=>{
    const x=await r.play({scene,gender,group});
    if(previous)close(x.node.at+.07-(previous.end-.10),seconds);
    previous=x.node;x.end();
  };
  await take('intro',null,'male','a');await take('intro',.30,'male','a');
  await take('intro',.48,'male','b');await take('quote',.48);await take('quote',.36);
  await take('comment',.45);await take('quote',.45);await take('intro',.57,'female');
  r.context().currentTime+=2;
  const delayed=await r.play({scene:'intro'});
  close(delayed.node.at,previous.end+2.012);delayed.end();
});
test('手动停顿按人声间隔算：男女切换、报价和回复都只补剩余时间；复位恢复自动',async t=>{
  const r=output(t,new Float32Array(1300).fill(.1,100,1100));
  let first=await r.play({scene:'intro',gender:'male'});
  first.end();
  for(const [scene,gender,gapMs,seconds] of [
    ['comment','female',200,.2],['quote','male',900,.9],['quote','male',3000,3],['intro','female',null,.57]
  ]){
    if(gapMs===900)r.context().currentTime+=.5;
    const next=await r.play({scene,gender,gapMs});
    close(next.node.at+.07-(first.node.end-.10),seconds);
    next.end();first=next;
  }
  r.context().currentTime+=4;
  const late=await r.play({scene:'comment',gapMs:3000});
  close(late.node.at,first.node.end+4.012);
  late.end();
});
test('长停顿不拆开昵称和正文，抢播不沿用上一句的手动等待',async t=>{
  const r=output(t,new Float32Array(2000).fill(.12));
  const welcome={scene:'welcome',gender:'male',gapMs:3000};
  const name=await r.play({...welcome,nameOnly:true});name.end();
  const body=await r.play(welcome);
  close(body.node.at-name.node.end,.14);
  r.context().currentTime=body.node.at+.08;
  body.stop(true);
  const reply=await r.play({scene:'comment',gender:'female',gapMs:3000});
  assert.ok(reply.node.at>body.node.stopAt&&reply.node.at-body.node.stopAt<.15);
  body.node.onended();reply.end();
  const joined=await r.play({scene:'comment',join:true,gapMs:3000});
  close(joined.node.at-reply.node.end,.14);
  joined.end();
});
test('关闭连贯播放使用原始音量、时长和旧节奏；再次开启可从上一条结束时间接上',async t=>{
  const r=output(t,new Float32Array(2000).fill(.06,300,1500));
  const x=await r.play({scene:'quote'});x.end();
  const y=await r.play({scene:'quote',enabled:false,gapMs:3000});
  close(y.node.at,x.node.end+.012);
  close(y.node.offset,0);close(y.node.duration,2);close(r.ramps.at(-2)[0],1);y.end();
  const z=await r.play({scene:'comment',enabled:true,gapMs:800});
  close(z.node.at+.07,y.node.end+.8);z.end();
});
test('备用播放器也执行手动停顿；等候中断开不续播，称呼与原录音之间不另加等待',t=>{
  const before=global.Audio,items=[],played=[],timers=[];
  t.after(()=>{if(before===undefined)delete global.Audio;else global.Audio=before});
  global.Audio=class{
    constructor(){this.id=items.length;items.push(this)}
    play(){played.push(this.id);return Promise.resolve()}
    pause(){}load(){}removeAttribute(){}
  };
  let now=100;
  t.mock.method(performance,'now',()=>now);
  t.mock.method(global,'setTimeout',(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer});
  t.mock.method(global,'clearTimeout',timer=>{if(timer)timer.cancelled=true});
  const flow={clock:{},gapMs:1200},body=Buffer.from('body'),name=Buffer.from('name');
  const done=()=>{};
  const first=VoicePlayer.playWav(body,done,null,'intro',flow);
  items[0].onended();first();
  now+=400;
  const pair=()=>VoicePlayer.playWavPair(name,body,done,null,'comment',flow);
  const cancel=pair();
  close(timers[0].ms,800);cancel();assert.equal(timers[0].cancelled,true);
  timers[0].fn();assert.deepEqual(played,[0]);
  const finish=pair();now+=800;timers[1].fn();
  items[3].onended();assert.deepEqual(played,[0,3,4]);
  items[4].onended();finish();
  const last=VoicePlayer.playWav(body,done,null,'intro',{...flow,enabled:false});
  assert.deepEqual(played,[0,3,4,5]);items[5].onended();last();
});
test('响度只给整条录音一次小幅增益，保留峰值余量，不提升无声底噪',async t=>{
  for(const [level,expected] of [[.0005,1],[.10,.96/.94],[.35,.71]]){
    const pcm=new Float32Array(1000).fill(level);
    if(level===.10)pcm[300]=.94;
    const r=output(t,pcm);
    const take=await r.play({scene:'quote'});
    assert.equal(r.ramps.length,2);close(r.ramps[0][0],expected);
    close(take.node.duration,1);take.end();r.context().state='closed';
  }
});
test('相同称呼和话术只预拼一次，下一位观众即便用同一录音也不会串名',async t=>{
  const r=output(t,new Float32Array(1200).fill(.11));
  const a=Buffer.from('甲'),b=Buffer.from('乙'),body=Buffer.from('欢迎');
  const join=t.mock.method(VoicePlayer,'joinWav',(prefix,bytes)=>Buffer.concat([prefix,bytes]));
  await VoicePlayer.primeWav(body,a);
  assert.equal(r.starts.length,0);
  const play=async name=>{
    const stop=VoicePlayer.playWavPair(name,body,()=>{},null,'comment',{clock:r.clock,scene:'comment'});
    await flush();
    const src=r.starts.at(-1);
    r.context().currentTime=src.end;src.onended();stop();
  };
  await play(a);assert.equal(r.decodes(),1);
  await VoicePlayer.primeWav(body,b);await play(b);
  assert.deepEqual(join.mock.calls.map(c=>c.result.toString()),['甲欢迎','乙欢迎']);
  assert.equal(r.decodes(),2);assert.equal(r.starts.length,2);
});
test('允许的打断优先用原音里的低谷，退到零再开下条；旧结束回调不推进队列',async t=>{
  const pcm=new Float32Array(2000).fill(.32,300,1900).fill(0,780,850);
  const r=output(t,pcm),x=await r.play({scene:'welcome',gender:'female'});
  r.context().currentTime=x.node.at+.30;
  x.stop(true);
  const release=r.ramps.at(-1);
  assert.equal(release[0],0);
  const cut=release[1]-x.node.at+x.node.offset;
  assert.ok(cut>=.78&&cut<=.85,'fade inside the original breath');
  const y=await r.play({scene:'comment',gender:'male'});
  assert.ok(y.node.at>x.node.stopAt&&y.node.at-release[1]<.15);
  x.node.onended();assert.equal([...VoicePlayer.broadcasts()].length,1);
  y.end();
});
test('修车猫口型的采样位置和播放区间跟随裁掉的静音，不读到后半段留白',async()=>{
  const {sampleSpeech}=await import('../app/garage-cat/respond.mjs');
  const data=new Float32Array(2000).fill(.3,600,1600);
  const track={ctx:{state:'running',currentTime:1.16},startedAt:1,offset:.5,duration:1,
    buffer:{length:2000,numberOfChannels:1,sampleRate:1000,duration:2,getChannelData:()=>data}};
  assert.ok(sampleSpeech([track]).level>.5);
  track.ctx.currentTime=2.01;assert.equal(sampleSpeech([track]).track,null);
});

const row=(clip,durationMs,groupId,groupOrder)=>({id:clip,text:clip,clip,durationMs,groupId,groupOrder});
function studio(rows=[row('A',4500,'a',1),row('B',4800,'a',2)]){
  let now=100000,seq=0;
  const timers=[],played=[],reads=[],primed=[],jobs=[];
  const p=new LivePlayer({now:()=>now,rng:()=>.99,ident:()=>String(++seq),report(){},abort(){},
    engineTimesQuotes:true,quoteClock:true,
    wakeIn(ms,f){const t={ms,f,at:now+ms};timers.push(t);return ()=>{t.cancelled=true}},
    synth:(text,id)=>new Promise(resolve=>jobs.push({id,text,resolve})),
    load(id,r){if(r.bytes)return r.bytes;reads.push(id);return Buffer.from(id)},
    prime:async bytes=>{primed.push(bytes.toString());return rows.find(r=>r.id===bytes.toString())?.durationMs},
    play(bytes,done,tag){
      const track={name:bytes.toString(),tag,begin:()=>p.playing(tag),done};
      played.push(track);return ()=>{track.stopped=true};
    }
  });
  p.update({scenes:{intro:{rows},quote:{rows:[]},missing:{rows:[]},welcome:{rows:[]},reply:{rows:[]}}});
  p.setAuto(true);p.live('r');
  const advance=async ms=>{
    now+=ms;
    for(const t of timers)if(!t.cancelled&&!t.used&&t.at<=now){t.used=true;t.f()}
    await flush();
  };
  const price=id=>{
    p.cue('quote','r',{id,issuedAt:now,series:'朗逸',low:1,high:2});
    p.cue('featured','r',{id});return p.slots.get(id);
  };
  return {p,advance,price,now:()=>now,timers,played,primed,reads,jobs};
}
test('没有偏好默认连贯自动，过期或损坏的数值不产生意外长等待',()=>{
  const p=new LivePlayer({});assert.equal(p.continuousPlayback,true);assert.equal(p.playbackGapMs,null);
  for(const value of [undefined,null,0,-100,100,201,3100,Infinity,NaN,'900']){
    p.setPlayback({playbackGapMs:value});assert.equal(p.playbackGapMs,null);
  }
  for(let ms=200;ms<=3000;ms+=100){
    p.setPlayback({playbackGapMs:ms});assert.equal(p.playbackGapMs,ms);
  }
  const legacy=new LivePlayer({continuousPlayback:false,playbackGapMs:900});
  assert.equal(legacy.continuousPlayback,false);assert.equal(legacy.playbackGapMs,900);
});
test('直播切换连贯播放不重合成、不抢当前录音，关闭后自然播完等旧版三秒',async()=>{
  const r=studio();await r.advance(3100);r.p.tick();await flush();r.played[0].begin();await flush();
  assert.deepEqual(r.primed,['B']);
  r.p.setPlayback({continuousPlayback:false,playbackGapMs:1300});
  assert.equal(r.p.introReads.size,0);assert.ok(!r.played[0].stopped);
  r.played[0].done();await r.advance(2999);r.p.tick();await flush();
  assert.equal(r.played.length,1);
  await r.advance(1);r.p.tick();await flush();
  const b=r.played[1];assert.equal(b.name,'B');assert.equal(b.tag.flow.enabled,false);b.begin();
  r.price(1);r.jobs[0].resolve(Buffer.from('报价'));await flush();
  assert.deepEqual(r.primed,['B']);assert.ok(!b.stopped);
  r.p.setPlayback({continuousPlayback:true,playbackGapMs:1300});
  assert.ok(!b.stopped);b.done();await flush();
  const quote=r.played[2];assert.equal(quote.tag.scene,'quote');assert.equal(quote.tag.flow.gapMs,1300);
  quote.begin();r.p.setPlayback({continuousPlayback:false});assert.ok(!quote.stopped);
  quote.done();await flush();assert.equal(r.played[3].tag.scene,'intro','旧版报价结束后仍直接接介绍');
  assert.equal(r.jobs.length,1);r.p.live('');
});
test('在换气窗口关闭开关，旧回执不复活；停顿调到最短时不额外加 80 毫秒',async()=>{
  const r=studio();await r.advance(3100);r.p.tick();await flush();r.played[0].begin();r.played[0].done();
  const wait=r.timers.at(-1);assert.equal(wait.ms,80);
  r.p.setPlayback({continuousPlayback:false});assert.ok(wait.cancelled);
  wait.f();await r.advance(180);r.p.tick();await flush();assert.equal(r.played.length,1);
  await r.advance(3000);r.p.tick();await flush();r.played[1].begin();
  r.p.setPlayback({continuousPlayback:true,playbackGapMs:200});r.played[1].done();await flush();
  assert.equal(r.played[2].tag.flow.gapMs,200);assert.equal(r.p.stockWait,null);
  r.p.live('');
});
test('介绍在上一段播时预读；预定但没响的第二句可让位，不消耗组内顺序',async()=>{
  const r=studio();await r.advance(3000);r.p.tick();await flush();
  r.played[0].begin();await flush();
  assert.deepEqual(r.reads,['A','B']);assert.deepEqual(r.primed,['B']);
  r.played[0].done();await r.advance(100);
  assert.equal(r.played[1].name,'B');assert.deepEqual(r.reads,['A','B']);
  r.price(1);r.jobs[0].resolve(Buffer.from('车价'));await flush();
  assert.ok(r.played[1].stopped);assert.equal(r.played[2].name,'车价');
  r.played[2].begin();r.played[2].done();await flush();
  assert.equal(r.played[3].name,'B');assert.equal(r.jobs.length,1);
  r.played[3].begin();
  r.price(2);r.jobs[1].resolve(Buffer.from('下一车'));await flush();
  assert.ok(!r.played[3].stopped);r.played[3].done();await flush();
  assert.equal(r.played[4].name,'下一车');r.p.live('');
});
test('估时从引擎真正开工算；近半秒等一下，5秒用短介绍，10秒用长介绍',async()=>{
  for(const [left,answer] of [[500,null],[5000,'短'],[10000,'长']]){
    const r=studio([row('短',4600),row('长',9900)]);
    r.p.speak({clip:'当前',bytes:Buffer.from('当前')},{scene:'intro'});
    await flush();r.played[0].begin();
    const s=r.price(1);
    r.p.laneTimes.push(15000,14000,16000);
    await r.advance(20000);
    assert.equal(r.p.dueIn(r.now(),s),Infinity);
    r.p.quotePhase({id:1,key:'旧任务',at:r.now(),phase:'running'});
    assert.equal(s.laneAt,undefined);
    r.p.quotePhase({id:1,key:s.key,at:r.now(),phase:'running'});
    await r.advance(15000-left);
    assert.equal(r.p.dueIn(r.now(),s),left);
    r.played[0].done();await r.advance(100);
    assert.equal(r.played[1]?.name??null,answer);
    if(!answer){
      await r.advance(400);r.jobs[0].resolve(Buffer.of(4));await flush();
      assert.equal(r.played[1].tag.scene,'quote');
      for(const timer of r.timers)timer.f();
      assert.equal(r.played.length,2);
    }
    r.p.live('');
  }
});
test('预读不消费话术；换库、关播和过期计时器都不能播旧文件',async()=>{
  const r=studio();await r.advance(3100);r.p.tick();await flush();
  r.played[0].begin();await flush();
  assert.ok(r.primed.includes('B'));
  const next=structuredClone(r.p.library);next.scenes.intro.rows=[row('新',6000)];
  r.p.update(next);r.played[0].done();await r.advance(100);
  assert.equal(r.played[1].name,'新');r.played[1].begin();r.played[1].done();
  r.p.live('');for(const timer of r.timers)timer.f();await flush();
  assert.equal(r.played.length,2);assert.equal(r.p.introReads.size,0);assert.equal(r.p.clipLengths.size,0);
});
test('真人留言撤掉正在播的空闲样例后，未拿到回复时不回到三秒冷启动',async()=>{
  const r=studio();
  r.p.cue('quote','r',{id:-1,series:'朗逸',idle:true,low:1,high:2});
  r.p.cue('featured','r',{id:-1});r.jobs[0].resolve(Buffer.from('缓存'));await flush();
  r.played[0].begin();
  r.p.comment({id:10,room:'r',text:'速腾多少钱',intent:{route:'quote'}});await flush();
  assert.ok(r.played[0].stopped);await r.advance(100);
  assert.equal(r.played[1].tag.scene,'intro');r.p.live('');
});
test('检测换种子后重新计时，播放端即使失联也不改变模型入参、检查次数和最终音频',async()=>{
  const {VoiceLibrary}=require('../voice-library');
  const {randomUUID}=require('node:crypto');
  const request={id:randomUUID(),text:'小周，这台朗逸大概三到四万。',scene:'quote',quoteId:5};
  async function run(receipts){
    const attempts=[];
    let checks=0;
    const audio=Buffer.from('second take');
    const lib=Object.assign(Object.create(VoiceLibrary.prototype),{
      transient:new Set(),splitJobs:new Map(),options:()=>({engine:'base',refId:'voice'}),
      supportsDirection:()=>false,store:{hasVehiclePrefix:()=>false},
      inspectTake:async()=>({ok:++checks===2,reason:'换种子'}),
      onQuoteClock:receipts?data=>{receipts.push(data);throw Error('renderer closed')}:null,
      pool:{async run(req,priority,progress,budget){
        budget.start(req);
        const {id,deadline,...body}=req;
        assert.equal(priority,0);assert.ok(deadline>Date.now());
        progress?.('generating',42);attempts.push(body);
        return attempts.length===1?Buffer.from('bad take'):audio;
      }}
    });
    const bytes=await lib.ephemeral(request);await flush();
    assert.equal(checks,2);assert.deepEqual(bytes,audio);
    assert.equal(attempts[1].seed,(attempts[0].seed+1)>>>0);
    return attempts;
  }
  const receipts=[];
  assert.deepEqual(await run(receipts),await run(null));
  assert.deepEqual(receipts.map(r=>r.phase),['running','checking','retrying','running','checking']);
  assert.ok(receipts.every(r=>r.key===request.id&&r.id===5&&Number.isFinite(r.at)&&!('text' in r)));
});
test('临近检查只撤掉尚未出声的介绍，重试或过期的检测回执不影响正在说的词',async()=>{
  const r=studio();
  await r.advance(3100);r.p.tick();await flush();const s=r.price(1);
  const phase=phase=>r.p.quotePhase({id:1,key:s.key,at:r.now(),phase});
  phase('running');phase('checking');assert.ok(r.played[0].stopped);
  assert.equal(r.p.current,null);phase('retrying');
  assert.equal(s.checking,false);assert.equal(s.laneAt,null);
  await r.advance(850);assert.equal(r.played[1].name,'A');
  r.played[1].begin();phase('running');phase('checking');
  assert.ok(!r.played[1].stopped);r.jobs[0].resolve(Buffer.from('Q'));await flush();
  assert.ok(!r.played[1].stopped);r.played[1].done();await flush();
  assert.equal(r.played.at(-1).name,'Q');r.p.live('');phase('checking');
  assert.equal(r.p.current,null);
});
test('只预读临近的欢迎语，不提前点名，叫完名字接原录音，不多插一条介绍',async()=>{
  const r=studio();
  r.p.library.scenes.welcome.rows=[row('欢迎',6000)];
  r.p.cue('welcome','r',{name:'小张'});
  await r.advance(47000);r.p.tick();await flush();r.played[0].begin();await flush();
  assert.ok(!r.reads.includes('欢迎'));assert.equal(r.jobs.length,0);
  await r.advance(5000);r.p.tick();await flush();
  assert.ok(r.primed.includes('欢迎'));assert.equal(r.jobs.length,0);
  r.p.cue('welcome','r',{name:'小王'});
  await r.advance(8000);r.played[0].done();await flush();
  assert.equal(r.jobs[0].text,'小王，');
  r.jobs[0].resolve(Buffer.from('小王'));await flush();
  const intro=r.played.at(-1);
  assert.equal(intro.tag.scene,'intro');intro.begin();intro.done();await flush();
  const call=r.played.at(-1);assert.equal(call.name,'小王');call.begin();call.done();await flush();
  assert.equal(r.played.at(-1).name,'欢迎');
  assert.equal(r.reads.filter(x=>x==='欢迎').length,1);assert.equal(r.jobs.length,1);
  r.p.live('');
});
test('预读两个候选不破坏随机男女声轮播，同组只播一条，一轮不重，轮间不连播',async()=>{
  const rows=['A','B','C','D'].flatMap((group,i)=>['男','女'].map(g=>({
    ...row(group+g,3000+i*2000,group),groupMode:'variants',voiceGender:g==='女'?'female':'male'
  })));
  const r=studio(rows);
  const ids=[];
  for(let i=0;i<32;i++){
    r.p.warmIntro();r.p.introPick(5000);r.p.introPick(9000);await flush();
    r.p.playIntro(i%2?8000:5000);await flush();
    const cur=r.played.at(-1);cur.begin();ids.push(cur.name[0]);cur.done();await flush();
  }
  assert.equal(ids.length,32);
  for(let i=0;i<32;i+=4)assert.deepEqual(ids.slice(i,i+4).sort(),['A','B','C','D']);
  assert.ok(ids.every((id,i)=>id!==ids[i-1]));
  r.p.live('');
});
test('候播预读失败只丢弃缓存，正式读取重试；关掉自动播报时迟到的解码不复活',async()=>{
  const r=studio();
  let calls=0,late;
  const load=r.p.load;
  r.p.load=(id,item)=>{
    if(id==='B'&&!calls++)return Promise.reject(Error('临时读取失败'));
    return load(id,item);
  };
  await r.advance(3100);r.p.tick();await flush();r.played[0].begin();await flush();
  assert.ok(!r.p.introReads.has('B'));
  r.played[0].done();await r.advance(100);
  assert.equal(r.played[1].name,'B');assert.equal(calls,2);
  r.p.prime=()=>new Promise(resolve=>{late=resolve});
  r.played[1].begin();await flush();r.p.setAuto(false);late(6200);await flush();
  assert.equal(r.p.introReads.size,0);assert.equal(r.p.clipLengths.size,0);
  assert.equal(r.p.current,null);assert.equal(r.played.length,2);
});
test('两个报价、已备回复、第三辆和尾句的顺序不受解码或预读影响',async()=>{
  const r=studio();
  r.p.library.scenes.quote.rows=[row('报价尾句',3500)];
  const quote=id=>r.p.cue('quote','r',{id,series:'朗逸',low:2,high:3});
  const show=id=>r.p.cue('featured','r',{id});
  quote(1);quote(2);quote(3);show(1);
  assert.equal(r.jobs.length,2,'只提前准备原来允许的下一辆车');
  r.jobs[0].resolve(Buffer.from('Q1'));r.jobs[1].resolve(Buffer.from('Q2'));await flush();
  r.played[0].begin();
  const reply=id=>{
    r.p.commentQueue.push({key:'r'+id,request:{id},generated:true,voice:{gender:'female'},
      row:{clip:'r'+id,text:'回复',bytes:Buffer.from('R'+id)}});
    r.p.tick();
  };
  reply(10);
  r.played[0].done();show(2);await flush();
  assert.equal(r.jobs.length,3);r.jobs[2].resolve(Buffer.from('Q3'));await flush();
  r.played[1].begin();r.played[1].done();show(3);await flush();
  r.played[2].begin();r.played[2].done();await flush();
  r.played[3].begin();await flush();
  assert.equal(r.reads.filter(n=>n==='报价尾句').length,1);
  assert.ok(r.primed.includes('报价尾句'));r.played[3].done();await flush();
  reply(11);await flush();
  assert.ok(!r.played[4].stopped);r.played[4].begin();r.played[4].done();await flush();
  assert.deepEqual(r.played.map(v=>v.name),['Q1','Q2','R10','Q3','报价尾句','R11']);
  r.p.live('');
});
