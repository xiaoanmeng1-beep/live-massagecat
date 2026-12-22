'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {LivePlayer,salutation,reasonLabels}=require('../app/live-voice');
const amount=require('../app/quote-amount');
const turn=()=>new Promise(r=>setImmediate(r));
function rig(random=()=>0){
  let clock=0;
  const jobs=[],played=[],cancelled=[],notes=[],traces=[],releases=[];
  const p=new LivePlayer({now:()=>clock,wakeIn:()=>()=>{},rng:random,ident:()=>'j'+jobs.length,
    load:(key,row)=>row.bytes||key,report:n=>notes.push(n),abort:k=>cancelled.push(k),trace:e=>traces.push(e),release:e=>releases.push(e),
    play:(bytes,done,tag)=>{const event={bytes,done,tag};played.push(event);return handoff=>{event.stopped=true;event.handoff=handoff}},
    synth:(text,id,scene)=>new Promise((resolve,reject)=>jobs.push({text,id,scene,resolve,reject}))});
  p.update({scenes:Object.fromEntries(['quote','intro','welcome','missing'].map(k=>[k,{enabled:true,rows:
    Array.from({length:3},(_,i)=>({id:k+i,clip:k+i,text:k+i,reason:k==='missing'?['DATE','MULTIPLE_CARS','NO_TRIM'][i]:undefined,role:k==='quote'?'tail':undefined}))}]))});
  p.setAuto(true);p.live('room');
  const cue=(scene,e)=>p.cue(scene,'room',e);
  const prep=(id,series='朗逸')=>cue('quote',{id,series,low:1.77,high:2.3}),show=id=>cue('featured',{id});
  return {p,jobs,played,cancelled,notes,traces,releases,cue,prep,show,quote:(id,series)=>{prep(id,series);show(id)},
    advance:ms=>{clock+=ms;p.tick()},ready:async (n,ms=0)=>{clock+=ms;jobs[n].resolve(Buffer.from('wav '+n));await turn()},end:async()=>{played.at(-1).done();await turn()}};
}
test('点名只读五个有效字符，表情不读且不占位；组合字不拆；没有昵称只念老板',()=>{
  assert.equal(salutation(' 春天里的小汽车 '),'春天里的小老板');
  assert.equal(salutation('小林'),'小林老板');assert.equal(salutation('12345678'),'12345老板');
  assert.equal(salutation('👩🏽‍🔧a\u0301你好呀呀'),'a\u0301你好呀呀老板');
  assert.equal(salutation('🌸小😀林🇨🇳123456'),'小林123老板');
  assert.equal(salutation('1️⃣✨ ！？'),'老板');
  assert.equal(salutation('直播观众'),'直播观众老板');assert.equal(salutation(null),'老板');
});
test('进房欢迎在原定周期读最新昵称，再接既有欢迎录音，不整段重生成',async()=>{
  const r=rig();r.p.library.scenes.intro.rows=[];
  r.cue('welcome',{name:'旧名字'});r.cue('welcome',{name:'😀小林123456',viewer:'real'});
  assert.equal(r.jobs.length,0);r.advance(60000);assert.equal(r.jobs[0].text,'小林123，');
  assert.equal(r.jobs[0].scene,'welcome');await r.ready(0);
  assert.equal(r.played[0].tag.nameOnly,true);await r.end();
  assert.equal(r.played.at(-1).tag.scene,'welcome');assert.match(r.played.at(-1).bytes,/welcome/);
  await r.end();r.advance(60000);await turn();assert.equal(r.jobs.length,1);
  assert.equal(r.played.at(-1).tag.nameOnly,undefined,'no stale name reused next cycle');
});
test('欢迎点名合成失败仍播已有欢迎语；断线取消点名且迟到音频不播',async()=>{
  const r=rig();r.p.library.scenes.intro.rows=[];
  r.cue('welcome',{name:'🌸林7'});r.advance(60000);r.jobs[0].reject(Error('engine'));await turn();
  assert.equal(r.played[0].tag.scene,'welcome');assert.equal(r.played[0].tag.nameOnly,undefined);
  const s=rig();s.p.library.scenes.intro.rows=[];s.cue('welcome',{name:'林7'});s.advance(60000);
  s.p.live('');await s.ready(0);assert.deepEqual(s.cancelled,['j0']);assert.equal(s.played.length,0);
});
test('点名等待不挡报价，欢迎接续仍串行；切换房间不带入旧昵称',async()=>{
  const r=rig();r.p.library.scenes.intro.rows=[];r.cue('welcome',{name:'阿8'});r.advance(60000);
  r.quote(1);await r.ready(1);await r.ready(0);
  assert.equal(r.played[0].tag.scene,'quote');await r.end();
  assert.deepEqual(r.played.map(e=>e.tag.scene),['quote','welcome']);
  assert.equal(r.played.at(-1).tag.nameOnly,true);await r.end();assert.equal(r.played.at(-1).tag.scene,'welcome');
  r.p.live('next');assert.equal(r.p.welcomeViewer,null);assert.equal(r.p.welcomeTask,null);
});
test('删除被选中的欢迎录音会取消待合成昵称，晚到的结果不复活',async()=>{
  const r=rig();r.p.library.scenes.intro.rows=[];r.cue('welcome',{name:'林9'});r.advance(60000);
  const next=structuredClone(r.p.library);next.scenes.welcome.rows=[];r.p.update(next);
  await r.ready(0);assert.equal(r.p.welcomeTask,null);assert.deepEqual(r.cancelled,['j0']);assert.equal(r.played.length,0);
});
test('报价按卡片数字读，不读原始的元数；单价、区间都以万收尾',()=>{
  for(const [lo,hi,label,voice] of [
    [5.6079,7.2903,'5.61～7.29','五点六一到七点二九万'],
    [.4533,.5893,'0.45～0.59','零点四五到零点五九万'],
    [14.0558,18.2725,'14.06～18.27','十四点零六到十八点二七万'],
    [2.3,2.3,'2.30','二点三零万'],[1.231,1.232,'1.23～1.23','一点二三到一点二三万'],
    [0,2,'',''],[3,2,'',''],[NaN,1,'','']]){
    assert.equal(amount.parts(lo,hi).join('～'),label);assert.equal(amount.spoken(lo,hi),voice);
  }
  const r=rig();r.p.settings=()=>({templates:['{车系}，{价格}万。']});r.quote(1);
  assert.equal(r.jobs[0].text,'朗逸，一点八到二点三万。');
});
test('口播取概数，保留公屏精度，不把窄区间压成一个数，低价用元表达',()=>{
  for(const [lo,hi,card,spoken] of [
    [8.55,9.48,'8.55～9.48','八点五到九点五万'],
    [4.28,4.96,'4.28～4.96','四点三到五万'],
    [1.21,1.23,'1.21～1.23','一点二一到一点二三万'],
    [.74,1.13,'0.74～1.13','七千四百到一万一千三百块'],
    [3,3,'3.00','三万'],[NaN,1,'','']]){
    assert.equal(amount.parts(lo,hi).join('～'),card);
    assert.equal(amount.conversational(lo,hi),spoken);
  }
});
test('报价在现有模板前读本条昵称：五个有效字符、跳过表情、不改显示名和卡片价格',()=>{
  for(const [name,spoken] of [
    ['🌸小😀林🇨🇳123456','小林123'],['春天里的小汽车','春天里的小'],
    ['12345678','12345'],['👩🏽‍🔧a\u0301你好呀呀','a\u0301你好呀呀'],
    ['1️⃣✨！？',''],['',''],[undefined,'']]){
    const r=rig();r.p.settings=()=>({templates:['这台{车系}，参考价{价格}万。']});
    const event={id:1,name,series:'朗逸',low:1.77,high:2.3};
    r.cue('quote',event);
    assert.equal(r.jobs[0].text,(spoken?spoken+'，':'')+'这台朗逸，参考价一点八到二点三万。');
    assert.equal(event.name,name,'保留公屏的原始昵称');
    assert.equal(r.jobs[0].scene,'quote');assert.equal(r.jobs.length,1,'昵称和报价同句合成');
  }
});
test('自定义模板把车放在金额后也先报人和车，不重复车名，不改原模板',()=>{
  for(const template of ['大概{价格}，这是你那台{车系}的收车价。','这台{车系}，大概收{价格}。','参考价{价格}。']){
    const r=rig(),list=Object.freeze([template]);r.p.settings=()=>({templates:list});
    r.cue('quote',{id:1,name:'🌼阿慧',series:'思域',year:2019,mileage:8,low:3,high:4});
    assert.equal(r.jobs.length,1);
    const {text}=r.jobs[0];
    assert.match(text,/^阿慧，.*一九年的思域跑了八万公里.*三到四万/);
    assert.equal(text.split('思域').length,2);assert.equal(text.split('阿慧').length,2);
    assert.doesNotMatch(text,/车车|台这台|，，|[{}]/);assert.equal(list[0],template);r.p.stop();
  }
});
test('旧金额模板、识别回填、常见款和同款重估首报均点名，已答后的同话题追问不再点名',async()=>{
  for(const [extra,expected] of [
    [{},true],[{recoveredModel:true},true],[{assumedModel:'途观L'},true],
    [{reprice:{label:'途观L',continuation:false}},true],
    [{reprice:{label:'途观L',continuation:true}},false],
    [{supplement:{text:'那个人买呢',purchase:true,continuation:true}},false],
    [{supplement:{text:'修过门'}},true]
  ]){
    const r=rig(()=>.99);
    r.p.settings=()=>({templates:['{价格}。']});
    r.cue('quote',{id:3,series:'途观L',low:3,high:4,name:'🌿小郑12345',...extra});
    await turn();
    assert.equal(r.jobs.length,1);
    const text=r.jobs[0].text;
    assert.equal(text.split('小郑123').length,expected?2:1,text);
    assert.match(text,/途观L/);assert.match(text,/三(?:万)?到四万/);r.p.stop();
  }
});
test('多笔报价各读自己的昵称，乱序备音和最新进房观众不串名',async()=>{
  const r=rig(()=>.8);r.p.settings=()=>({templates:['{车系}，{价格}。']});
  r.cue('welcome',{name:'刚来的观众'});
  r.cue('quote',{id:1,name:'😀阿强123456',series:'朗逸',low:1.77,high:2.3});
  r.cue('quote',{id:2,name:'🌸小林',series:'轩逸',low:3,high:4});
  await r.ready(1);await r.ready(0);
  assert.equal(r.jobs[0].text,'阿强123，朗逸，一点八到二点三万。');
  assert.equal(r.jobs[1].text,'小林，轩逸，三到四万。');
  r.show(1);await turn();assert.equal(r.played[0].tag.words,r.jobs[0].text);
  await r.end();r.show(2);await turn();assert.equal(r.played.at(-1).tag.words,r.jobs[1].text);
  assert.deepEqual(r.played.map(x=>x.tag.slot.quoteId),[1,2]);
});
test('单条模式：播第一条报价时就合成下一条，备好不抢播，跟随对应的卡片播放',async()=>{
  const r=rig(()=>.8);
  r.quote(1);await r.ready(0);
  assert.equal(r.played[0].tag.slot.quoteId,1);
  r.prep(2,'速腾');assert.equal(r.jobs.length,2);
  await r.ready(1);
  assert.equal(r.played.length,1);assert.ok(!r.played[0].stopped);
  await r.end();r.show(2);await turn();
  assert.deepEqual(r.played.map(x=>x.tag.slot.quoteId),[1,2]);r.p.live('');
});
test('定时欢迎后在一次换气中接介绍；每轮不重复；同一个欢迎池',async()=>{
  const r=rig();for(let i=0;i<2;i++)r.cue('welcome');await turn();assert.equal(r.played.length,0);
  r.cue('welcome');await turn();assert.equal(r.played.length,0);r.advance(60000);await turn();assert.equal(r.played.at(-1).tag.scene,'welcome');await r.end();
  r.advance(50);await turn();assert.equal(r.played.length,1);
  for(let i=0;i<3;i++){r.advance(100);await turn();assert.equal(r.played.at(-1).tag.scene,'intro');await r.end()}
  assert.equal(new Set(r.played.slice(1).map(e=>e.bytes)).size,3);
});
test('报价音频就绪不截介绍，保留主卡；自然结束后立刻报价，迟到回调不误停新报价',async()=>{
  const r=rig(()=>.8);r.quote(1);r.advance(2999);await turn();assert.equal(r.played.length,0);
  r.advance(1);await turn();assert.equal(r.played[0].tag.scene,'intro');await r.ready(0);
  r.advance(60000);await turn();
  assert.equal(r.played.length,1);assert.ok(!r.played[0].stopped);assert.deepEqual(r.releases,[]);
  await r.end();assert.equal(r.played.length,2);r.played[0].done();await turn();
  assert.equal(r.p.current.scene,'quote');assert.equal(r.played[1].tag.slot.quoteId,1);assert.deepEqual(r.releases,[]);
  await r.end();assert.deepEqual(r.releases,[{id:1,room:'room'}]);assert.equal(r.p.slots.size,0);
  assert.deepEqual(r.played.map(e=>e.tag.scene),['intro','quote','intro'],'到点欢迎也不抢报价后的介绍');
  await r.end();assert.equal(r.p.current.scene,'welcome','欢迎延到下个空档');
});
function groupedIntro(r,count=75){
  r.p.library.scenes.intro.rows=Array.from({length:count},(_,i)=>Array.from({length:4},(_,j)=>({
    id:`g${i}-${j+1}`,clip:`g${i}-${j+1}`,text:`组${i}第${j+1}句`,groupId:`g${i}`,groupOrder:j+1
  }))).flat();
}
test('51 条旧介绍和 28 组双声介绍同池轮播，一轮每段只选一个完整声版，跨轮不连重复',()=>{
  let seed=73;
  const {p}=rig(()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/2**32));
  const rows=Array.from({length:51},(_,i)=>({id:'old'+i,clip:'old'+i,text:'旧'+i}));
  for(let i=1;i<=28;i++)for(const voiceGender of ['male','female']){
    const id=i+'-'+voiceGender;
    rows.push({id,clip:id,text:'新'+i,groupMode:'variants',groupId:'pair-'+i,voiceGender});
  }
  p.library.scenes.intro.rows=rows;
  const heard=new Set();
  let last=null;
  for(let n=0;n<8;n++){
    const round=Array.from({length:79},()=>p.nextIntro());
    assert.equal(new Set(round.map(r=>r.text)).size,79);
    assert.notEqual(round[0].text,last);
    for(const r of round)heard.add(r.id);
    last=round.at(-1).text;
  }
  assert.equal(heard.size,107);
});
test('双声介绍删掉一个版本后另一版照常参与，不拆原有连续多句话术',()=>{
  const r=rig();groupedIntro(r,1);
  const row={id:'single',clip:'only',text:'剩男声',groupId:'pair',groupMode:'variants',voiceGender:'male'};
  r.p.library.scenes.intro.rows.push(row);
  const round=Array.from({length:5},()=>r.p.nextIntro());
  assert.equal(round.filter(x=>x===row).length,1);
  assert.deepEqual(round.filter(x=>x!==row).map(x=>x.groupOrder),[1,2,3,4]);
});
test('300条介绍按75组轮换，每组四句顺序播放，一轮不重组且轮边界不连重复',()=>{
  const r=rig();groupedIntro(r);
  const rows=Array.from({length:300},()=>r.p.nextIntro());
  assert.equal(new Set(rows.map(x=>x.id)).size,300);
  for(let i=0;i<300;i+=4){assert.deepEqual(rows.slice(i,i+4).map(x=>x.groupOrder),[1,2,3,4]);assert.equal(new Set(rows.slice(i,i+4).map(x=>x.groupId)).size,1)}
  assert.notEqual(r.p.nextIntro().groupId,rows.at(-1).groupId);
});
test('组内介绍播完才报价，报完不等计时器直接接本组下一句，不从头重播',async()=>{
  const r=rig(()=>.8);groupedIntro(r,2);
  r.advance(3000);await turn();const first=r.played[0].bytes;
  r.quote(1);await r.ready(0);assert.equal(r.played.length,1);assert.ok(!r.played[0].stopped);
  await r.end();assert.equal(r.played.at(-1).tag.scene,'quote');
  await r.end();assert.equal(r.played.length,3);
  assert.equal(r.played.at(-1).bytes,first.replace(/-1$/,'-2'));
  await r.end();r.advance(50);await turn();assert.equal(r.played.length,3,'预留同一口气内的消息交接时间');
  r.advance(50);await turn();assert.equal(r.played.at(-1).bytes,first.replace(/-1$/,'-3'));
});
test('修改或删除分组话术后不继续播放旧待选录音，断开后不接旧组半句话',()=>{
  const r=rig();groupedIntro(r,2);const first=r.p.nextIntro();
  const next=structuredClone(r.p.library);next.scenes.intro.rows=next.scenes.intro.rows.filter(x=>x.groupId!==first.groupId);
  r.p.update(next);const second=r.p.nextIntro();assert.notEqual(second.groupId,first.groupId);assert.equal(second.groupOrder,1);
  r.p.live('other');assert.equal(r.p.nextIntro().groupOrder,1);
  r.p.library.scenes.intro.rows=[];assert.equal(r.p.nextIntro(),null);
});
test('分组与单条导入介绍可以共存，分组按order排序，单条各自轮换',()=>{
  const r=rig();groupedIntro(r,1);r.p.library.scenes.intro.rows.reverse();
  r.p.library.scenes.intro.rows.push({id:'loose',clip:'loose',text:'单条'});
  const picked=Array.from({length:5},()=>r.p.nextIntro());
  assert.equal(picked.filter(x=>x.id==='loose').length,1);
  assert.deepEqual(picked.filter(x=>x.groupId).map(x=>x.groupOrder),[1,2,3,4]);
});
test('后台乱序就绪：不抢话、不抢卡；15 秒后上卡仍可播，连报三辆后接介绍',async()=>{
  const r=rig(()=>.8);r.prep(1);r.prep(2);r.prep(3);await r.ready(2);await r.ready(0);await r.ready(1);
  assert.equal(r.played.length,0);r.advance(18000);await turn();assert.equal(r.played[0].tag.scene,'intro');
  r.show(1);await turn();assert.ok(!r.played[0].stopped);await r.end();
  await r.end();r.show(2);await turn();await r.end();r.show(3);await turn();await r.end();
  assert.deepEqual(r.played.map(x=>x.tag.slot?.quoteId??x.tag.scene),['intro',1,2,3,'intro']);
  assert.deepEqual(r.releases.map(x=>x.id),[1,2,3]);assert.equal(r.p.slots.size,0);
});
test('每台车默认独立 60 秒，超时取消引擎、释放本车；迟到不播、不影响下一辆',async()=>{
  const r=rig(()=>.8);r.quote(1);r.advance(4000);r.prep(2);r.advance(55999);
  await turn();assert.deepEqual(r.cancelled,[]);r.advance(1);assert.deepEqual(r.cancelled,['j0']);
  await r.ready(0);await r.ready(1);assert.deepEqual(r.releases.map(x=>x.id),[1]);
  r.show(2);await r.end();assert.equal(r.played.at(-1).tag.slot.quoteId,2);
  await r.end();assert.deepEqual(r.releases.map(x=>x.id),[1,2]);
});
test('断线和关闭清理所有预生成／已就绪语音，过期页回调不播',async()=>{
  for(const close of [r=>r.p.live(''),r=>r.p.setAuto(false)]){
    const r=rig();r.quote(1);r.prep(2);r.prep(3);await r.ready(0);await r.ready(2);
    const old=r.played[0];close(r);await r.ready(1);old.done();
    assert.deepEqual(r.cancelled,['j1']);assert.equal(r.played.length,1);assert.equal(r.p.slots.size,0);
    assert.deepEqual(r.releases.map(x=>x.id).sort(),[1,2,3]);
  }
});
test('无论随机值，报价成功后立刻接直播间介绍，保留短录音但不读也不合成',async()=>{
  for(const rand of [0,.3,.34,.99]){
    const r=rig(()=>rand);r.quote(7);r.quote(7);await r.ready(0);await r.end();
    assert.deepEqual(r.played.map(x=>x.tag.scene),['quote','intro']);assert.equal(r.jobs.length,1);
    assert.match(r.played[1].bytes,/^intro/);assert.equal(r.p.library.scenes.quote.rows.length,3);
  }
});
test('介绍库为空不拿报价短句顶替；播放出错、手动停止、切房不触发报价结束续播',async()=>{
  for(const how of ['empty','error','manual','disconnect']){
    const r=rig();r.quote(7);await r.ready(0);
    if(how==='empty')r.p.library.scenes.intro.rows=[];
    if(how==='manual')r.p.stop(false);
    if(how==='disconnect')r.p.live('另一场');
    r.played[0].done(how==='error'?'输出失败':undefined);await turn();
    assert.equal(r.played.length,1,how);assert.equal(r.p.current,null);
    assert.deepEqual(r.releases,[{id:7,room:'room'}]);
  }
});
function askFixed(r,id){
  const commentRule=require('../app/voice-keywords').configure({keywords:'能收吗'});
  r.p.library.scenes.reply={enabled:true,rows:[{id:'a',clip:'a',text:'可以收',commentRule}]};
  r.p.comment({room:'room',id,text:'能收吗',name:'小周',userId:'viewer-'+id});
}
function order(r){
  return r.played.map(({tag})=>tag.afterQuote?'报价尾句':tag.comment?.request.id??tag.slot?.quoteId);
}
test('第三辆播出时预读估车报价录音，播完直接接尾句；回复和下一辆能并行准备',async()=>{
  const r=rig(),reads=[];
  const load=r.p.load;
  r.p.load=(key,row)=>{
    if(!key.startsWith('quote'))return load(key,row);
    reads.push(key);return Promise.resolve(Buffer.from('尾句 '+key));
  };
  for(let id=1;id<=4;id++)r.prep(id);
  r.show(1);for(let i=0;i<3;i++)await r.ready(i);
  await r.end();r.show(2);await turn();assert.deepEqual(reads,[]);
  await r.end();r.show(3);await turn();
  assert.deepEqual(order(r),[1,2,3]);assert.deepEqual(reads,['quote0']);
  askFixed(r,55);await r.ready(3);
  assert.equal(r.p.slots.get(4).bytes.toString(),'wav 3');
  assert.equal(r.p.readyComment().request.id,55);
  await r.end();r.show(4);await turn();
  assert.deepEqual(order(r),[1,2,3,'报价尾句']);
  assert.equal(r.played.at(-1).bytes.toString(),'尾句 quote0');
  assert.deepEqual(reads,['quote0']);assert.equal(r.jobs.length,4);
  await r.end();await r.end();
  assert.deepEqual(order(r),[1,2,3,'报价尾句',55,4]);
  r.p.stop();
});
test('第三辆播放失败不计数，下一辆成功才接；移除或禁用的预读录音不再播',async()=>{
  for(const action of ['keep','disable','replace','disconnect']){
    const r=rig();r.p.library.scenes.intro.rows=[];
    for(let i=1;i<=4;i++){r.prep(i);await r.ready(i-1)}
    r.show(1);await turn();await r.end();r.show(2);await turn();await r.end();
    r.show(3);await turn();r.played.at(-1).done('播放失败');await turn();
    assert.deepEqual(order(r),[1,2,3]);
    r.show(4);await turn();assert.equal(r.p.current.slot.quoteId,4);
    const state=structuredClone(r.p.library);
    if(action==='disconnect')r.p.live('new-room');
    if(action==='disable')state.scenes.quote.enabled=false;
    if(action==='replace')state.scenes.quote.rows=[{id:'other',clip:'new',text:'新录音',role:'tail'}];
    r.p.update(state);await r.end();
    const tails=r.played.filter(x=>x.tag.afterQuote).map(x=>x.bytes);
    assert.deepEqual(tails,action==='keep'?['quote0']:action==='replace'?['new']:[],action);
    r.p.stop();
  }
});
test('关注和已关注留言共用账号或完整昵称去重，五字读音相同不合并，换场或超时重置',()=>{
  const r=rig(),changes=[];r.p.onViewer=x=>changes.push(x);
  let n=0;
  const send=require('../live-interactions').createLiveInteractions({
    session:()=>({active:true,connected:true,room:r.p.room}),emit(){},
    follow:(room,x)=>r.p.cue('fanThanks',room,x)
  });
  const follow=(name,userId)=>send({type:'follow',name,userId,room:r.p.room,eventId:'f'+(++n)});
  const comment=(name,userId)=>r.p.comment({id:++n,name,userId,room:r.p.room,text:'已关注',intent:{route:'reply'}});
  const count=()=>r.p.commentQueue.length;
  follow('楼下的老王甲');comment('楼下的老王甲');
  assert.equal(count(),1);assert.equal(changes.at(-1).stage,'重复留言');
  comment('楼下的老王乙');follow('楼下的老王乙');
  assert.equal(count(),2);assert.equal(r.p.commentQueue[0].row.text,r.p.commentQueue[1].row.text);
  follow('小李🍀');comment('小李🌷');assert.equal(count(),4);
  follow('小陈','101');comment('小陈');comment('换过昵称','101');assert.equal(count(),5);
  comment('同名');follow('同名','201');comment('同名','202');assert.equal(count(),7);
  r.advance(60001);follow('小陈','101');assert.equal(count(),8);
  r.p.live('next');follow('小陈','101');assert.equal(count(),1);
  r.p.stop();
});
test('队首昵称还在合成，后面的固定回复已备好就先播；有未就绪的报价也不空等',async()=>{
  for(const withQuote of [false,true]){
    const r=rig(()=>.9);if(withQuote)r.quote(1);
    r.cue('missing',{id:2,name:'小周',code:'DATE'});await turn();
    const slow=r.jobs.length-1;
    askFixed(r,3);askFixed(r,4);await turn();
    assert.equal(r.played.length,1);assert.equal(r.played[0].tag.comment.request.id,3);
    await r.end();assert.equal(r.played[1].tag.comment.request.id,4);
    await r.ready(slow);assert.equal(r.played.length,2);
    await r.end();assert.equal(r.played[2].tag.comment.request.id,2);
    if(withQuote){await r.ready(0);await r.end();assert.equal(r.played[3].tag.slot.quoteId,1)}
    await r.end();assert.equal(r.p.commentQueue.length,0);r.p.live('');
  }
});
test('两辆报价之间不抢播，到回复轮次时跳过没备好的称呼，再补回原回复',async()=>{
  const r=rig(()=>.9);
  r.quote(1);r.prep(2);r.prep(3);
  for(let i=0;i<3;i++)await r.ready(i);
  r.cue('missing',{id:40,name:'小周',code:'DATE'});await turn();askFixed(r,41);
  await r.end();r.show(2);await turn();await r.end();r.show(3);await turn();
  await r.ready(3);await r.end();await r.end();await r.end();await r.end();
  assert.deepEqual(order(r),[1,2,41,3,'报价尾句',40]);
});
test('主卡异步切换：先报两辆，再穿插一条已备回复；不让欢迎抢播，不把上条尾句带到下条',async()=>{
  const r=rig(()=>.2);
  for(let n=1;n<=5;n++)r.prep(n);
  r.show(1);for(const i of [0,2,1,4,3])await r.ready(i);
  askFixed(r,60);askFixed(r,61);r.advance(60000);
  for(let n=2;n<=5;n++){
    await r.end();r.show(n);await turn();
    if(n===4){assert.equal(r.p.current.afterQuote,true);await r.end()}
    if(n===3||n===5)await r.end();
  }
  assert.deepEqual(order(r),[1,2,60,3,'报价尾句',4,61,5]);
  assert.deepEqual(r.releases.map(x=>x.id),[1,2,3,4]);assert.equal(r.jobs.length,5);
});
test('报价收口后下一辆快好了：合成及换主卡两个回执谁先到都不会被介绍抢播',async()=>{
  for(const first of ['card','bytes']){
    const r=rig();r.quote(1);r.prep(2);await r.ready(0,5000);
    r.advance(4700);await r.end();assert.equal(r.p.current,null);
    r.advance(269);
    if(first==='card')r.show(2);else await r.ready(1);
    assert.equal(r.played.length,1);r.advance(500);
    if(first==='card')await r.ready(1);else r.show(2);
    await turn();assert.deepEqual(r.played.map(x=>x.tag.scene),['quote','quote']);
    assert.equal(r.p.handoff,null);
  }
});
test('报价交接有回复就直接播，固定录音正在读取也不先开一段介绍',async()=>{
  const r=rig();r.quote(1);r.prep(2);await r.ready(0);
  let release;
  r.p.load=(key,row)=>key==='a'?new Promise(resolve=>{release=resolve}):row.bytes||key;
  askFixed(r,70);await turn();await r.end();
  assert.equal(r.p.current,null);r.advance(260);release('fixed');await turn();
  assert.deepEqual(r.played.map(x=>x.tag.scene),['quote','comment']);
  assert.equal(r.p.handoff,null);
});
test('慢机器后面的报价刚开工、或还只是在等豆包时，不刻意留空',async()=>{
  const r=rig();r.quote(1);r.prep(2);await r.ready(0,21000);
  r.advance(6200);await r.end();assert.equal(r.p.current.scene,'intro');
  const s=rig();s.quote(1);await s.ready(0);s.p.askReply=()=>new Promise(()=>{});
  s.cue('quote',{id:2,series:'朗逸',low:1.77,high:2.3,supplement:{id:2,text:'换过门'}});
  assert.equal(s.jobs.length,1);await s.end();assert.equal(s.p.current.scene,'intro');
  s.p.stop();
});
test('交接只等一次，换场或停播后的晚到计时器不再播介绍',async()=>{
  for(const action of ['disconnect','cancel','failure','timer']){
    const r=rig();r.quote(1);r.prep(2);await r.ready(0);
    const timers=[];r.p.wakeIn=(ms,fn)=>{timers.push(fn);return ()=>{}};
    await r.end();r.p.tick();r.advance(200);
    assert.equal(timers.length,1);assert.equal(r.p.current,null);
    if(action==='disconnect')r.p.live('other');
    if(action==='cancel')r.p.setAuto(false);
    if(action==='failure'){r.jobs[1].reject(Error('合成异常'));await turn()}
    if(action==='timer'){const deadline=r.p.handoff.until;r.p.now=()=>deadline;timers[0]()}
    timers[0]();await turn();
    assert.equal(r.played.length,['failure','timer'].includes(action)?2:1,action);
    assert.equal(r.p.handoff,null);
  }
});
test('下一辆超过短暂交接期就接介绍；新报价等介绍播完，观众回复仍能插播',async()=>{
  for(const by of ['quote','comment']){
    const r=rig(()=>.3);r.quote(1);r.prep(2);await r.ready(0);await r.end();
    r.advance(500);r.show(2);r.advance(999);assert.equal(r.played.length,1);r.advance(1);await turn();
    const intro=r.played[1];assert.equal(intro.tag.scene,'intro');assert.ok(!intro.stopped);
    if(by==='quote'){
      await r.ready(1);assert.ok(!intro.stopped);assert.equal(r.played.length,2);
      await r.end();
    }else{
      askFixed(r,70);await turn();assert.equal(intro.handoff,true);
    }
    assert.equal(r.played[2].tag.scene,by);
    intro.done();await turn();assert.equal(r.p.current.scene,by);assert.equal(r.jobs.length,2);
  }
});
test('回复未完成继续报第三辆，迟到的回复在下一次换车时插播',async()=>{
  const r=rig(()=>.9);r.quote(1);r.prep(2);r.prep(3);r.prep(4);
  for(let i=0;i<4;i++)await r.ready(i);
  r.cue('missing',{id:90,name:'小周',code:'DATE'});await turn();
  await r.end();r.show(2);await turn();await r.end();r.show(3);await turn();
  await r.ready(4);await r.end();r.show(4);await turn();await r.end();
  assert.deepEqual(order(r),[1,2,3,'报价尾句',90]);
  await r.end();
  assert.deepEqual(order(r),[1,2,3,'报价尾句',90,4]);
});
test('信息不足按原因点名，只在空闲时播、每分钟最多一次，已入队或过期的提醒不补播',async()=>{
  const r=rig();const hint=()=>r.cue('missing',{viewer:'u1',name:'阿杰是个老司机',code:'MULTIPLE_CARS'});
  hint();assert.equal(r.jobs[0].text,'阿杰是个老，');
  await r.ready(0);assert.equal(r.played.length,0);r.advance(3000);await turn();assert.equal(r.played.at(-1).tag.scene,'missing');
  assert.equal(r.played.at(-1).bytes,'missing1');assert.equal(r.played.at(-1).tag.prefixBytes.toString(),'wav 0');await r.end();hint();assert.equal(r.jobs.length,1);
  const s=rig();s.cue('missing',{viewer:'m',name:'小小',code:'DATE'});s.cue('admitted',{viewer:'m'});await s.ready(0);
  assert.deepEqual(s.cancelled,['j0']);assert.equal(s.played.length,0);
  const t=rig();t.cue('missing',{viewer:'b',name:'小小',code:'DATE'});t.advance(10001);await t.ready(0);
  assert.ok(!t.played.some(x=>x.tag.scene==='missing'));assert.deepEqual(t.cancelled,['j0']);
});
test('绑定原因录音时先点名再播指定文件；失败的报价不读假价格',async()=>{
  const r=rig();r.p.library.scenes.missing.rows=[{id:'custom',clip:'custom',reason:'DATE',text:'年份没看清'}];
  r.cue('missing',{viewer:'u',name:'小林',code:'DATE'});assert.equal(r.jobs[0].text,'小林老板，');
  await r.ready(0);r.advance(9600);await turn();r.advance(1500);assert.equal(r.played.at(-1).bytes,'custom');
  assert.equal(r.played.at(-1).tag.prefixBytes.toString(),'wav 0');
  await r.end();r.quote(4);r.jobs[1].reject(Error('模型失败'));await turn();
  assert.equal(r.played.filter(x=>x.tag.scene==='quote').length,0);
});

test('主卡和音频都就绪才打断欢迎；失效回调不影响报价，下一轮欢迎照常',async()=>{
  for(const audioFirst of [true,false]){
    const r=rig(()=>.8);r.advance(60000);await turn();
    const welcome=r.played[0];assert.equal(welcome.tag.scene,'welcome');
    r.prep(1);
    if(audioFirst)await r.ready(0);else r.show(1);
    assert.ok(!welcome.stopped);
    if(audioFirst)r.show(1);else await r.ready(0);
    await turn();assert.equal(welcome.handoff,true);
    assert.deepEqual(r.played.map(x=>x.tag.scene),['welcome','quote']);
    welcome.done('过期回调');await turn();
    assert.equal(r.p.current.slot.quoteId,1);assert.equal(r.releases.length,0);
    await r.end();assert.deepEqual(r.releases,[{id:1,room:'room'}]);
    assert.equal(r.p.current.scene,'intro');await r.end();
    r.advance(60000);await turn();assert.equal(r.played.at(-1).tag.scene,'welcome');
  }
});
test('欢迎点名或正文中途切给关键词回复，不补播被切掉的半句',async()=>{
  for(const atName of [true,false]){
    const r=rig();r.cue('welcome',{name:'小张'});r.advance(60000);await r.ready(0);
    if(!atName)await r.end();
    const greeting=r.played.at(-1);assert.equal(!!greeting.tag.nameOnly,atName);
    askFixed(r,81);await turn();
    assert.equal(greeting.handoff,true);assert.equal(r.p.welcomeTask,null);
    assert.equal(r.played.at(-1).tag.comment.request.id,81);
    greeting.done();await turn();assert.equal(r.p.current.scene,'comment');
    await r.end();r.advance(10);await turn();assert.equal(r.p.current,null);
    assert.equal(r.played.length,atName?2:3);
  }
});
test('豆包等待和语音合成都不抢播，成音立即接管欢迎；播出的回复不被报价打断',async()=>{
  const r=rig(()=>.8);r.advance(60000);await turn();
  const welcome=r.played[0];let answer;
  r.p.setReplyHandler(()=>new Promise(resolve=>{answer=resolve}));
  r.p.comment({room:'room',id:90,name:'老李',text:'买来通勤怎么样'});
  await turn();assert.ok(!welcome.stopped);assert.equal(r.jobs.length,0);
  answer({ok:true,reply:'老李老板，先看你每天要开多远。'});await turn();
  assert.equal(r.jobs[0].scene,'reply');assert.ok(!welcome.stopped);
  await r.ready(0);assert.equal(welcome.handoff,true);
  const reply=r.played.at(-1);assert.equal(reply.tag.comment.request.id,90);
  r.quote(3);await r.ready(1);assert.ok(!reply.stopped);
  await r.end();assert.equal(r.p.current.slot.quoteId,3);await r.end();
  assert.deepEqual(r.played.map(x=>x.tag.scene),['welcome','comment','quote','intro']);
});
test('固定话术等称呼就绪后接管欢迎，称呼合成失败不截断欢迎',async()=>{
  for(const ok of [true,false]){
    const r=rig();r.advance(60000);await turn();
    const welcome=r.played[0];
    const commentRule=require('../app/voice-keywords').configure({keywords:'能收吗',readName:true});
    r.p.library.scenes.reply={enabled:true,rows:[{id:'a',clip:'a',text:'可以收',commentRule}]};
    r.p.comment({room:'room',id:91,name:'小陈',text:'能收吗'});await turn();
    assert.equal(r.jobs[0].text,'小陈');assert.ok(!welcome.stopped);
    if(ok){
      await r.ready(0);assert.equal(welcome.handoff,true);
      assert.equal(r.played.at(-1).tag.prefixBytes.toString(),'wav 0');
    }else{
      r.jobs[0].reject(Error('合成失败'));await turn();
      assert.ok(!welcome.stopped);assert.equal(r.p.current.scene,'welcome');
    }
    r.p.live('');
  }
});
test('欢迎还在异步读取时也能直接切到观众回复，迟到的文件不再出声',async()=>{
  const r=rig(),load=r.p.load;let finish;
  r.p.load=(key,item)=>key.startsWith('welcome')?new Promise(resolve=>{finish=resolve}):load(key,item);
  r.advance(60000);await turn();assert.equal(r.played.length,0);
  askFixed(r,92);await turn();finish('旧欢迎语');await turn();
  assert.deepEqual(r.played.map(x=>x.tag.scene),['comment']);await r.end();
});
test('只有主卡参与 3 秒静等；后台生成不压住到点介绍，失败释放主卡',async()=>{
  const r=rig();r.advance(2850);r.prep(2);r.advance(150);await turn();
  assert.equal(r.played.at(-1).tag.scene,'intro');r.show(2);r.jobs[0].reject(Error('模型异常'));await turn();
  assert.equal(r.releases[0].id,2);assert.equal(r.traces.at(-1).stage,'合成失败');
});
test('零进场零评论也定时欢迎；关闭或断线不播，重新开启从新周期计时',async()=>{
  const r=rig(()=>.8);
  // Remove other scenes to measure welcome without a playing intro masking the exact boundary.
  r.p.library.scenes.intro.rows=[];r.advance(59999);await turn();assert.equal(r.played.length,0);
  r.advance(1);await turn();assert.deepEqual(r.played.map(x=>x.tag.scene),['welcome']);await r.end();
  r.advance(59999);await turn();assert.equal(r.played.length,1);r.advance(1);await turn();assert.equal(r.played.length,2);
  r.p.setAuto(false);r.advance(180000);await turn();assert.equal(r.played.length,2);r.p.setAuto(true);r.p.live('');
  r.advance(180000);await turn();assert.equal(r.played.length,2);r.p.live('another-room');r.advance(59999);await turn();
  assert.equal(r.played.length,2);r.advance(1);await turn();assert.equal(r.played.length,3);
});

test('空分类、未分类、未知原因均不播；有录音时只取命中的分类，与编辑器筛选无关',async()=>{
  for(const code of Object.keys(reasonLabels)){
    const r=rig();r.p.library.scenes.missing.rows=[{id:'1',clip:'other',reason:code==='DATE'?'NO_TRIM':'DATE'},{id:'2',clip:'old'}];
    r.p.settings=()=>({reasons:{[code]:'旧版自定义文字'}});
    for(const c of [code,undefined,'UNKNOWN'])r.cue('missing',{name:'小林',code:c});
    assert.equal(r.jobs.length,0);
    r.p.library.scenes.missing.rows.push({id:'3',clip:'exact',reason:code,text:'同分类'});
    r.cue('missing',{name:'小林',code});await r.ready(0);r.advance(3000);await turn();
    assert.equal(r.jobs[0].text,'小林老板，');assert.equal(r.played.at(-1).bytes,'exact');
    assert.equal(r.played.at(-1).tag.prefixBytes.toString(),'wav 0');await r.end();
  }
});
test('移除正在等候的分类录音，取消称呼，迟到的音频也不播',async()=>{
  const r=rig();r.cue('missing',{name:'小林',code:'DATE'});
  const state=structuredClone(r.p.library);state.scenes.missing.rows=[];r.p.update(state);
  await r.ready(0);r.advance(3000);await turn();assert.deepEqual(r.cancelled,['j0']);assert.ok(r.played.every(x=>x.tag.scene!=='missing'));
});
test('后台备音直到上卡；显示时主播报错或手动接管均释放一次',async()=>{
  for(const end of [r=>r.played[0].done('坏音频'),r=>r.p.stop(false)]){
    const r=rig();r.prep(1);await r.ready(0);r.show(1);await turn();end(r);await turn();r.played[0].done();
    assert.deepEqual(r.releases,[{id:1,room:'room'}]);
  }
});

test('修改生成上限只影响后续报价，在途任务保留原截止时间和日志秒数',async()=>{
  const r=rig();let seconds=24;r.p.settings=()=>({quoteTimeoutSeconds:seconds});
  r.prep(1);seconds=5;r.prep(2);r.advance(4999);assert.deepEqual(r.cancelled,[]);
  r.advance(1);assert.deepEqual(r.cancelled,['j1']);r.advance(10000);
  assert.deepEqual(r.cancelled,['j1']);r.advance(8999);assert.deepEqual(r.cancelled,['j1']);
  r.advance(1);assert.deepEqual(r.cancelled,['j1','j0']);
  assert.deepEqual(r.traces.filter(x=>x.stage==='取消').map(x=>x.reason),['生成超过 5 秒','生成超过 24 秒']);
});

test('飞书收到的是报价合成的终态：报错、空音频和超时，正常取消不计',async()=>{
  const {quoteVoiceAlert}=require('../operational-alerts');
  const r=rig();r.prep(1);r.jobs[0].reject(Error('模型未就绪'));await turn();
  r.prep(2);r.jobs[1].resolve(null);await turn();
  r.prep(3);r.advance(60000);await r.ready(2);
  r.prep(4);r.p.stop();await r.ready(3);
  const alerts=r.traces.map(quoteVoiceAlert).filter(Boolean);
  assert.equal(alerts.length,3);
  assert.match(alerts[0],/#1.*生成失败/);assert.match(alerts[1],/#2.*未返回音频/);assert.match(alerts[2],/#3.*超过 60 秒/);
});
