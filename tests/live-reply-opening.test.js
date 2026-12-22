'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DEFAULT_INITIAL_PROMPT}=require('../app/doubao-prompts');
const {DoubaoAppService}=require('../doubao-app-service');
const {LivePlayer,addressLiveReply,replyInput}=require('../app/live-voice');
const {generationInput}=require('../app/speech-text');
const recapLabel='先复述问题再答，不叫名，复述以问号收尾，不带呢、啊、啦、呀';
function fixture(t,raw){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'doubao-prompts-test-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  if(raw)fs.writeFileSync(path.join(directory,'doubao-app-settings.json'),JSON.stringify(raw));
  const sent=[];
  const runtime={assertChannel(){},disconnect:async()=>({closed:true})};
  const direct={ask:async input=>{sent.push(input);return {ok:true,attempted:true,reply:'正文',conversationId:input.conversationId||'1234567890123456'};},close:async()=>({closed:true})};
  const make=()=>new DoubaoAppService({directory,runtime,direct});
  const service=make();service.connected=true;return {directory,sent,direct,service,make};
}
test('反问新问题不是复述；已有复述、称呼或已答过的追问都不二次点名',()=>{
  const q={name:'小🎙高',prompt:'雷凌1.2T和1.5L哪款好啊？'};
  for(const text of ['我更喜欢前者。','你主要跑高速还是市区？我更喜欢前者。','两款差别不算大。你主要跑高速吗？我更喜欢前者。'])
    assert.equal(addressLiveReply(q,text),'小高，'+text);
  for(const text of ['小高，市区通勤选后者。','好，小高，市区用后者。','雷凌两种动力怎么选是吧？市区用后者。',
    '两种动力怎么选？我更喜欢前者。','你问的是雷凌这两款怎么选，市区用后者。',
    '你问雷凌这两款怎么选？市区用后者。','雷凌1.2T和1.5L哪款好？市区用后者。'])
    assert.equal(addressLiveReply(q,text),text);
  assert.equal(addressLiveReply({...q,continuation:true},'跑高速优先前者。'),'跑高速优先前者。');
  for(const name of ['', '🎙✨', '直播观众', '没有昵称', '匿名用户'])
    assert.equal(addressLiveReply({...q,name},'市区用后者。'),'市区用后者。');
  assert.equal(addressLiveReply({name:'小林',prompt:'你们在哪里有店呀？'},'你在哪个城市？咱们私信对一下。'),
    '小林，你在哪个城市？咱们私信对一下。');
  assert.equal(addressLiveReply({name:'小林',prompt:'7000元'},'7000元的话不算贵。'),'小林，7000元的话不算贵。');
  assert.equal(addressLiveReply({name:'小林',prompt:'你收车吗？'},'你收车还是卖车？我先确认一下。'),
    '小林，你收车还是卖车？我先确认一下。');
  assert.equal(addressLiveReply({name:'小林',prompt:'你们在哪'},'你们在哪个城市？点头像私信我一下。'),
    '小林，你们在哪个城市？点头像私信我一下。');
});
test('同一豆包会话：面板和已答保存原文，合成时才补一次名字，报价补充也只做一条音频',async t=>{
  const f=fixture(t),jobs=[],played=[],answers=[],results=[];
  const samples=[
    ['雷凌两种动力怎么选？','市区更适合后者。','小林一二三，市区更适合后者。'],
    ['朗逸容易烧机油吗？','小林123，得看具体是哪款。','小林一二三，得看具体是哪款。'],
    ['那高速呢？','跑高速的话前者更轻松。','跑高速的话前者更轻松。','follow'],
    ['店在哪个区？','你在哪个城市？咱们私信对一下。','小林一二三，你在哪个城市？咱们私信对一下。'],
    ['朗逸和轩逸哪个好呢？','这两款怎么选呢？后者更舒服。','这两款怎么选？后者更舒服。'],
    ['换过门少多少钱？','只换门大概少收一千左右。','小林一二三，你问的朗逸，只换门大概少收一千左右。','discount'],
    ['个人买大概多少钱？','个人买大概四万。','小林一二三，你问的朗逸，个人买大概四万。','purchase']
  ];
  let seq=0,idx=0;
  const direct=f.direct.ask;
  f.direct.ask=async input=>({...await direct(input),reply:input.conversationId?samples[idx][1]:'准备好了'});
  const p=new LivePlayer({ident:()=>String(++seq),report(){},load:(_,row)=>row.bytes,abort(){},release(){},
    answered:e=>answers.push(e.answer),play:(_b,done)=>{played.push(done);return ()=>{}},
    synth:async(text,key,scene,deadline,seconds,quoteId,voice)=>{
      assert.equal(voice.verbatim,true);
      jobs.push(generationInput(text,'doubao',voice.viewerName,()=>false).text);
      return Buffer.from('audio');
    }});
  p.update({scenes:Object.fromEntries(['intro','reply','welcome','quote','missing'].map(k=>[k,{enabled:true,rows:[]}]))});
  p.setAuto(true);p.live('room');t.after(()=>p.stop());
  p.setReplyHandler(async req=>{
    const prior=samples[idx][3]==='follow'?{continuation:true,context:'1. 观众：问动力\n   已答：市区更适合后者。'}:{};
    const result=await f.service.ask({...replyInput(req,prior),liveReply:true,liveCommentId:req.id});
    results.push(result);return result;
  });
  const tick=()=>new Promise(done=>setImmediate(done));
  for(const [i,[text,raw,speech,kind]] of samples.entries()){
    idx=i;
    const id=i+1,name='小⭐林123456',ref={viewer:'v'+id};
    if(kind==='purchase'||kind==='discount'){
      p.cue('quote','room',{id,name,series:'朗逸',low:3,high:4,
        supplement:{id,ref,text,purchase:kind==='purchase'}});
      p.cue('featured','room',{id});
    }else p.comment({id,name,userId:ref.viewer,room:'room',text,intent:{route:'reply',ref}});
    await tick();
    assert.equal(results[i]?.reply,raw,text);
    assert.equal(jobs[i],speech,text);
    assert.equal(played.length,i+1);
    played[i]();await tick();
    assert.equal(answers[i],raw,text);
  }
  assert.equal(f.sent.length,samples.length+1);
  assert.equal(f.sent.filter(r=>r.prompt===DEFAULT_INITIAL_PROMPT).length,1);
  assert.equal(results.filter(r=>r.requestPrompt.includes(recapLabel)).length,2);
  assert.equal(jobs.length,samples.length);
});
