'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {DoubaoAppService,addressLiveReply}=require('../doubao-app-service');
const {LivePlayer}=require('../app/live-voice');
const {generationInput}=require('../app/speech-text');
const {createLiveInteractions}=require('../live-interactions');
const {isDealOffer,LiveCommentContext,routeComment}=require('../app/live-comment-context');
const {createCommentClassifier}=require('../app/live-comment-intent');
const {ReplyKnowledge}=require('../app/reply-knowledge');
const {makeParser}=require('../live-parser');
const {readHint,makeModelMatch,LiveModelRecovery}=require('../app/live-model-match');
const {plan}=require('../app/quote-conversation');
function temporary(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'live-release-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('手动连接不增加豆包窗口；每次新建对话并只发一次初始化，连接直播沿用对话',async t=>{
  let opened=0;const sent=[];
  const service=new DoubaoAppService({directory:temporary(t),
    runtime:{discover:async()=>'C:/Test/Doubao.exe',connect:async()=>{}},
    direct:{newWindow:async()=>{opened++},status:async()=>({ok:true}),
      ask:async request=>{sent.push(request);return {ok:true,conversationId:String(12345678901200+sent.length),reply:'就绪'}}}});
  for(let i=1;i<=2;i++){
    service.settings.conversationId='12345678901234';
    const result=await service.open({confirmed:true});
    assert.equal(service.connected,true);
    assert.equal(result.initialPromptSent,true);
    assert.equal(opened,0);
    assert.equal(service.settings.conversationId,String(12345678901200+i));
    assert.equal((await service.open({confirmed:true,reuseConnected:true})).reused,true);
    assert.equal(sent.length,i);
    assert.equal(sent.at(-1).conversationId,'');
    assert.equal(sent.at(-1).prompt,service.settings.initialPrompt);
  }
});
test('原文允许多余空格，东风580须由目录确认，拒绝其他车系和歧义',async t=>{
  const db=new DatabaseSync(path.join(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
  t.after(()=>db.close());
  const parse=makeParser(db),match=makeModelMatch(db,parse);
  const event={room:'test',id:1,userId:'u1',name:'小王',text:'东风580。自动挡到17年的11万多公里。'};
  const hint=readHint('{"原文":"东风 580","品牌":"东风风光","车系":"580"}'),failure=parse(event);
  const context=new LiveCommentContext({classify:createCommentClassifier({
    catalog:db.prepare("SELECT DISTINCT s.name,b.name brand FROM series s JOIN brands b ON s.category=b.category AND s.brand_id=b.id WHERE s.category='passenger'").all(),
    places:db.prepare('select name from cities union select name from provinces').all().map(r=>r.name)
  })});
  context.session(event.room);
  event.intent=routeComment(event,context.observe(event,failure),failure,parse);
  assert.equal(event.intent.route,'quote');
  const {job}=match(event,hint,failure);
  assert.equal(job.seriesName,'风光580');
  assert.equal(job.input.registration,'2017-01');
  assert.equal(job.input.mileage,11);
  assert.match(job.car,/CVT/);
  for(const name of ['东风580Pro','东风580新能源','东风S580','东风580和东风580']){
    assert.equal(match({...event,text:event.text.replace('东风580',name)},hint,failure),null);
  }
  let complete,admitted=0;
  const recovery=new LiveModelRecovery({db,parse,context,progress(){},log(){},
    recognizer:()=>()=>new Promise(resolve=>{complete=resolve})});
  for(const ok of [true,false]){
    let finished=false;
    const pending=recovery.resolve(event,failure,()=>{admitted++;return {ok:true}})
      .then(result=>{finished=true;return result});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(finished,false);
    // identifyModel returns MODEL_UNKNOWN for a verified empty {} reply.
    // A failed request with no status is a technical error, not that reply.
    complete(ok?{ok,hint}:{ok,code:'MODEL_UNKNOWN'});
    const result=await pending;
    assert.equal(result.ok,ok);
    if(!ok)assert.equal(result.code,failure.code);
  }
  assert.equal(admitted,1);
});
test('每辆首报包含可读昵称、车型及价格，各自只念一次',()=>{
  const recent=[],lines=[];
  for(let i=0;i<10;i++)lines.push(plan({series:'风光580',year:2017,mileage:11},
    '三到四万','小王',recent,()=>0.6,x=>x).text);
  assert.ok(new Set(lines).size>=2);
  for(const line of lines)for(const word of ['小王','风光580','三万到四万'])assert.equal(line.split(word).length,2,line);
});
test('每三次成功报价追加一条估车报价录音，按组内顺序，失败不计',()=>{
  const p=new LivePlayer({report(){},load(){},play(){}});
  Object.assign(p,{auto:true,room:'test',library:{scenes:{quote:{enabled:true,mode:'sequence',
    rows:[{id:'A',clip:'1'},{id:'B',clip:'2'}]}}}});
  const clips=[];p.speak=row=>clips.push(row.clip);
  for(let i=0;i<=6;i++){
    p.playbackFinished({scene:'quote',slot:{quoteId:i+1,voice:{}}},i===0?'失败':null);
    if(p.afterDue)p.drain('quote');
    assert.equal(clips.length,Math.floor(i/3));
  }
  assert.deepEqual(clips,['1','2']);
});
test('关注事件和已关注留言都在合成前按真实可读昵称道谢',async()=>{
  for(const [name,expected] of [['小王','感谢小王的关注。'],['阿*****','感谢阿的关注。'],
    ['独****','感谢独的关注。'],['🌻****','感谢关注。'],['直播观众','感谢关注。'],['123','感谢一二三的关注。']]){
    for(const type of ['follow','comment']){
      const sent=[];
      const p=new LivePlayer({synth:async(text,key,scene,x,y,z,voice)=>{
        sent.push(generationInput(text,scene,voice.viewerName,()=>false).text);
        return Buffer.from('mock');
      },load:async(id,r)=>r.bytes,play:()=>()=>{},report(){},abort(){}});
      p.library={scenes:Object.fromEntries(['reply','welcome','intro','quote','missing'].map(k=>[k,{rows:[]}]))};
      p.setAuto(true);p.live('T');
      const send=createLiveInteractions({session:()=>({active:true,connected:true,room:'T'}),
        emit(){},follow:(r,e)=>p.cue('fanThanks',r,e)});
      if(type==='comment')p.comment({type,room:'T',id:71,text:'已关注',name,intent:{route:'reply'}});
      else send({type,name,room:'T'});
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(sent,[expected]);
    }
  }
});
test('豆包回复点名或复述一次，保留附带问题的答案',()=>{
  const q={name:'小王',prompt:'这两台怎么选'};
  assert.equal(addressLiveReply(q,'我选第二台。'),'小王，我选第二台。');
  for(const text of ['小王，我选第二台。','这两台怎么选？我选第二台。'])assert.equal(addressLiveReply(q,text),text);
  q.prompt='已经关注了';
  assert.equal(addressLiveReply(q,'收到，感谢关注，有车子要估价直接发车型年份里程和车况。'),'感谢小王的关注。');
  q.prompt='已关注，能上门吗？';
  for(const text of ['感谢小王的关注。可以预约。','收到，感谢关注，可以预约。','小王，感谢关注。可以预约。'])
    assert.equal(addressLiveReply(q,text),'感谢小王的关注。可以预约。');
});
test('直接出价邀请私信，预算咨询和拒绝交易不触发',()=>{
  for(const text of ['5个买给你','5 个卖给你','这车5万你收吗','我想卖给你'])assert.ok(isDealOffer(text),text);
  for(const text of ['5万能买什么车','5万买这个车值不值','能卖多少钱','车商给5万，卖不卖','不卖给你'])assert.ok(!isDealOffer(text),text);
  const p=new LivePlayer({report(){},load(){},play(){}});
  Object.assign(p,{auto:true,room:'test',library:{},drain(){}});
  p.comment({room:'test',id:5,name:'阿',intent:{route:'reply',dealOffer:true},text:'5个买给你'});
  assert.equal(p.commentQueue.at(-1).row.text,'阿，点我头像私信我，咱们详细聊聊价格。');
});
test('旧知识库只补一次新规则，保留编辑、删除和空库',t=>{
  const dir=temporary(t),file=path.join(dir,'reply-knowledge.json');
  const rows=new ReplyKnowledge(dir).snapshot().rows.filter(r=>r.id!=='P6');
  rows[0].content='自定义回答';
  fs.writeFileSync(file,JSON.stringify({revision:9,rows,damageRulesUpdated:true}));
  const store=new ReplyKnowledge(dir);
  assert.equal(store.snapshot().rows[0].content,'自定义回答');
  assert.ok(store.match('5个买给你').some(r=>r.id==='P6'));
  store.edit({op:'remove',revision:store.snapshot().revision,id:'P6'});
  assert.ok(!new ReplyKnowledge(dir).snapshot().rows.some(r=>r.id==='P6'));
  fs.writeFileSync(file,JSON.stringify({revision:11,rows:[]}));
  assert.deepEqual(new ReplyKnowledge(dir).snapshot().rows,[]);
});
test('车型识别和自动回复分开，连接前的旧留言、断线后的结果不回填',async()=>{
  const handlers={},wc={mainFrame:{}},event={sender:wc,senderFrame:wc.mainFrame};
  const calls=[];
  const client={
    connected:false,
    async open(){this.connected=true;return {connected:true}},
    async close(){this.connected=false;return {connected:false}},
    async identifyModel(text,current,id){calls.push(id);return {ok:current()}}
  };
  const feature=require('../doubao-feature').registerDoubao({
    ipcMain:{handle:(key,fn)=>{handlers[key]=fn}},getWindow:()=>({webContents:wc}),
    latestCommentId:()=>10,createClient:()=>client
  });
  assert.equal(feature.recognizer(),null);
  await handlers['doubao:open'](event,{confirmed:true});
  await handlers['doubao:live'](event,false);
  const recognize=feature.recognizer();
  assert.equal((await recognize('旧问题',()=>true,10)).code,'BEFORE_LIVE_ENABLED');
  assert.equal((await recognize('东风580',()=>true,11)).ok,true);
  await handlers['doubao:close'](event);
  assert.equal((await recognize('其他车',()=>true,12)).code,'LIVE_CANCELLED');
  assert.equal(feature.recognizer(),null);
  assert.deepEqual(calls,[11]);
});
