'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {makeParser,QuoteBoard,boardVoiceLink,attemptLiveMatch}=require('../live-board');
const {LiveModelRecovery,canIdentify,makeModelMatch,readHint}=require('../app/live-model-match');
const {LiveCommentContext,routeComment}=require('../app/live-comment-context');
const {createCommentClassifier}=require('../app/live-comment-intent');
const {LivePlayer}=require('../app/live-voice');
const {DoubaoAppService}=require('../doubao-app-service');
const {registerDoubao}=require('../doubao-feature');
const db=new DatabaseSync(path.resolve(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
after(()=>db.close());
const parse=makeParser(db,{today:()=>new Date(2026,11,17)});
const match=makeModelMatch(db,parse);
const classify=createCommentClassifier({catalog:db.prepare("select s.name,b.name brand from series s join brands b on s.brand_id=b.id and s.category=b.category where s.category='passenger'").all()});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const event=(text,id=1,userId='u1')=>({text,id,eventId:'msg-'+id,name:'小🍀林看车123',room:'room',userId});
const mazda='一九年马自达三两厢十万公里4.5只多右手吗？';
const hint={source:'马自达三',brand:'马自达',series:'昂克赛拉'};
const price={ok:true,prices:{good:{low:2.4,high:3.1}}};
function session(){
  const ctx=new LiveCommentContext({classify});ctx.session('room');
  function receive(e){
    const local=parse(e),analysis=ctx.observe(e,local);
    const {parsed,...intent}=routeComment(e,analysis,local,parse);
    e.intent={...intent,vehicleComparison:analysis.vehicleComparison};
    return parsed;
  }
  return {ctx,receive};
}
function recovery(context,identify){
  return new LiveModelRecovery({db,parse,context,recognizer:()=>identify,progress(){},log(){}});
}
function player(){
  const played=[],jobs=[],answers=[],cancelled=[],released=[];
  let n=0;
  const p=new LivePlayer({ident:()=>String(++n),release:e=>released.push(e),rng:()=>0,
    synth:async(text,id,scene,deadline,seconds,quoteId,v)=>{
      jobs.push({text,id,scene,quoteId,gender:v.gender});return Buffer.from('test-'+id);
    },load:(_,row)=>row.bytes,play:(bytes,done,tag)=>{
      p.playing(tag);played.push({bytes,done,tag});return ()=>{};
    },abort:id=>cancelled.push(id),report:()=>{},answered:r=>answers.push(r)});
  p.update({scenes:Object.fromEntries(['intro','quote','reply','welcome','missing'].map(k=>[k,{enabled:true,rows:[]}]))});
  p.setAuto(true);p.live('room');
  return {p,played,jobs,answers,cancelled,released};
}
test('识别只接受原文车名和本地目录，数字、报价、ID、无关内容都不进估价参数',()=>{
  const raw='{"原文":"马自达三","品牌":"马自达","车系":"昂克赛拉","modelId":"BAD","low":88,"价格":"八十八万","里程":500}';
  assert.deepEqual(readHint(raw),hint);
  assert.deepEqual(readHint('\x60\x60\x60json\n'+raw+'\n\x60\x60\x60'),hint);
  for(const r of ['口播：这台车能卖八万','{}','{"品牌":"马自达","车系":"昂克赛拉"}','null','[]'])
    assert.equal(readHint(r),null,r);
  const e=event(mazda),job=match(e,readHint(raw)).job;
  assert.match(job.car,/2019款.*昂克赛拉.*两厢/);
  assert.equal(job.input.mileage,10);assert.equal(job.input.registration,'2019-01');
  assert.notEqual(job.input.modelId,'BAD');
  assert(!('low' in job)&&!('high' in job)&&!('conditionQuestion' in job));
  assert.equal(e.text,mazda);
  const brand='大众',series='朗逸';
  for(const [text,source] of [
    ['16年上汽大众手动挡1.6排量十万公里多少钱能买','上汽大众'],
    ['16年，手动挡，1.6排量，十万公里：多少钱能买','手动挡'],
    ['16年，手动挡，1.6排量，十万公里：多少钱能买','16年'],
    ['19款21年1月上牌，开了八万多公里','开了'],
    ['18年宝马3系5万公里','宝马3系'],['18年大众宝来5万公里','宝来'],['18年朗逸','原话里没有']
  ])assert.equal(match(event(text),{source,brand,series}),null,text);
  assert.equal(match(e,{...hint,series:'昂克赛拉 28万'}),null);
});
test('只修复车型，不覆盖观众给的里程、上牌时间、城市、数字尾标',()=>{
  const a=match(event('15年525豪华版14万公里，深圳'),{source:'525',brand:'宝马',series:'宝马5系'}).job;
  assert.match(a.car,/525/);assert.equal(a.input.mileage,14);
  assert.equal(a.input.registration,'2015-01');assert.equal(a.city,'深圳');
  const b=match(event('马自达 3 昂克赛拉17款，1.5L 7万公里，3.88万元合适吗'),
    {source:'马自达 3 昂克赛拉',brand:'马自达',series:'昂克赛拉'}).job;
  assert.match(b.car,/2017款.*1\.5L/);assert.equal(b.input.mileage,7);
});
test('车型有歧义的独立买家留言仍需查价；多车比较、保养、重复不进车型识别',()=>{
  const {receive}=session();
  for(const [i,[text,expected]] of [
    ['15年525豪华版14万公里，',true],
    ['15年X3 前嘴一套爆气囊还能卖多少钱',true],
    ['马自达 3 昂克赛拉17款，1.5L 7万公里，3.88万元合适吗',false],
    ['h6 4g15e爱烧机油吗',false],['19年的凯美瑞或者雅阁多少能入手',false],
    ['18年朗逸1.6十万公里',false],['怎么联系',false]
  ].entries()){
    const e=event(text,i+1,'u'+i),parsed=receive(e);
    assert.equal(e.intent.route==='quote'&&canIdentify(parsed),expected,text);
  }
  for(const code of ['REPEAT_VIEWER_QUOTE','MULTIPLE_CARS','CHAT','AUTH_REQUIRED','RATE_LIMITED','PARSE_ERROR','20012'])
    assert.equal(canIdentify({ok:false,code}),false);
  assert(!canIdentify({ok:false,code:'AMBIGUOUS_SERIES',separateVehicles:true}));
});
test('问烧机油、保养周期和用料不走认车估价；同样车型明确问价仍进估价',()=>{
  const {receive}=session();
  let id=0;
  for(const car of ['17年东风580，11万公里，','17年朗逸，11万公里，']){
    for(const question of ['容易烧机油吗','用什么机油','正时皮带多久换','有必要换变速箱油吗','保养一次多少钱',
      '烧机油了还能卖多少钱','现在大概能卖多少','三万块能入手吗','气囊换过还能值多少']){
      const e=event(car+question,++id,'viewer'+id);
      const r=receive(e);
      const route=/还能卖|能卖多少|能入手|还能值/.test(question)?'quote':'reply';
      assert.equal(e.intent.route,route,e.text);
      if(route==='quote')assert.ok(r.ok||canIdentify(r),e.text);
    }
  }
});
test('价格和“合适吗”之间夹了里程、配置或整备说明，仍需先识别车型估价',()=>{
  const {receive}=session();
  for(const [i,text] of [
    '2.6w 08年 奔驰slk200 对方是玩车的 东西都整备了 正时链条之类的也换了 价格合适吗',
    '我朋友那有个新款570 20年的8万公里想卖给我140价格咋样',
    '主播2017款马自达3昂克赛拉舒适版三箱3.4个9万公里怎么样。',
    '24 年525 4万公里22能买吗'
  ].entries()){
    const e=event(text,i+1,'buyer'+i),result=receive(e);
    assert.equal(e.intent.route,'quote',text);
    assert.ok(result.ok||canIdentify(result),text);
    if(i===2){
      assert.match(result.job.car,/2017款.*三厢.*舒适/);
      assert.equal(result.job.input.mileage,9);
      assert.equal(result.job.conditionQuestion.purchase,true);
      assert.equal(result.job.conditionQuestion.text,text);
    }
  }
});
test('同名短码按原文品牌：保养间隔不是排量，明确货车品牌不能套乘用车',()=>{
  const {receive}=session();
  const text='主播你好24年e300时尚蓝立棕4.5万公里27.5万能买吗1.6年没有在4s店保养了';
  const e=event(text),r=receive(e);
  assert.equal(e.intent.route,'quote');
  assert.match(r.job.car,/2024款 奔驰E级 E 300 L 时尚/);
  assert.equal(r.job.input.mileage,4.5);
  assert.equal(r.job.conditionQuestion.purchase,true);
  assert.equal(r.job.conditionQuestion.text,text);
  for(const spelling of ['徐工汽车E300','徐工 E300','徐工E300','E300货车'])
    assert.match(parse(event('24年'+spelling)).job?.car||'',/徐工.*E300/,spelling);
});
test('识别共用现有豆包连接和对话，跳过口播模板及知识库，不外发观众身份',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'recognize-model-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const sent=[],chat='1234567890123456';
  const direct={async ask(req){
    sent.push(req);
    return {ok:true,attempted:true,conversationId:chat,reply:'{"原文":"马自达三","品牌":"马自达","车系":"昂克赛拉","价格":9999}'};
  }};
  const service=new DoubaoAppService({directory,runtime:{assertChannel(){}},direct});
  service.connected=true;
  service.settings.conversationId=chat;
  service.settings.requestTemplate='播报：{观众}：{留言}';
  const result=await service.identifyModel(mazda,()=>true);
  assert.deepEqual(result,{ok:true,hint});
  assert.equal(sent.length,1);assert.equal(sent[0].conversationId,chat);
  assert.match(sent[0].prompt,/只回JSON/);assert.ok(sent[0].prompt.includes(mazda));
  assert.doesNotMatch(sent[0].prompt,/小林|播报：|本条口径|用户ID/);
  assert.equal(fs.existsSync(path.join(directory,'reply-knowledge.json')),false);
  await service.ask({prompt:'你好',name:'小草'});
  assert.equal(sent[1].prompt,'播报：小草：你好');
  assert.equal((await service.identifyModel(mazda,()=>false)).code,'LIVE_CANCELLED');
  assert.equal(sent.length,2);
});
test('车型识别必须手动连接，独立于回复开关，仅限当前主窗口和当前连接',async()=>{
  const handlers=new Map(),frame={},wc={mainFrame:frame};
  const client={connected:true,status:()=>({}),open:async()=>({connected:true}),identifyModel:async()=>({ok:true,hint})};
  const f=registerDoubao({ipcMain:{handle:(k,v)=>handlers.set(k,v)},getWindow:()=>({webContents:wc}),createClient:()=>client});
  const e={sender:wc,senderFrame:frame},on=handlers.get('doubao:live');
  await handlers.get('doubao:status')(e);assert.equal(f.recognizer(),null);
  await assert.rejects(on({sender:{},senderFrame:frame},true),/INVALID_SENDER/);
  assert.equal(await on(e,true),true);assert.equal(f.recognizer(),null);
  await handlers.get('doubao:open')(e,{confirmed:true});
  assert.deepEqual(await f.recognizer()(mazda,()=>true,1),{ok:true,hint});
  await on(e,false);assert.ok(f.recognizer());
  wc.mainFrame={};assert.equal(f.recognizer(),null);wc.mainFrame=frame;
  await on(e,true);client.connected=false;assert.equal(f.recognizer(),null);
  client.connected=true;f.resetLive();assert.equal(f.recognizer(),null);
});
test('豆包开启只接新留言：迟到的平台未命中和买价/车况不补问，新追问仍可借原卡',async()=>{
  const handlers=new Map(),frame={},wc={mainFrame:frame},calls=[],log=[];
  let latest=48;
  const client={connected:true,status:()=>({}),open:async()=>({connected:true}),
    identifyModel:async(text,current,id)=>{calls.push(['model',id]);return {ok:true,hint}},
    ask:async p=>{calls.push(['say',p.liveCommentId]);return {ok:true,reply:'好'}}};
  const f=registerDoubao({ipcMain:{handle:(k,v)=>handlers.set(k,v)},getWindow:()=>({webContents:wc}),
    createClient:()=>client,latestCommentId:()=>latest,log:(tag,data)=>{if(tag==='直播豆包请求')log.push(data)}});
  const e={sender:wc,senderFrame:frame},on=v=>handlers.get('doubao:live')(e,v);
  const ask=(id,p={})=>handlers.get('doubao:ask')(e,{liveReply:true,liveCommentId:id,...p});
  await handlers.get('doubao:status')(e);
  assert.equal((await ask(48)).code,'LIVE_CANCELLED');
  await handlers.get('doubao:open')(e,{confirmed:true});
  await on(true);
  const model=f.recognizer();
  assert.equal((await model('车型',()=>true,47)).code,'BEFORE_LIVE_ENABLED');
  assert.equal((await ask(48,{purchase:true})).questionSent,false);
  latest=49;await on(true);
  assert.equal((await ask(49,{discount:true})).ok,true);
  assert.equal((await model('车型',()=>true,49)).ok,true);
  await on(false);latest=55;
  assert.equal((await model('车型',()=>true,55)).ok,true);
  await handlers.get('doubao:open')(e,{confirmed:true});await on(true);
  assert.equal((await model('车型',()=>true,56)).code,'LIVE_CANCELLED');
  assert.equal((await f.recognizer()('车型',()=>true,55)).code,'BEFORE_LIVE_ENABLED');
  assert.equal((await ask(55,{discount:true})).attempted,false);
  assert.equal((await ask(56,{purchase:true})).ok,true);
  assert.deepEqual(calls,[['say',49],['model',49],['model',55],['say',56]]);
  assert.equal(log.filter(x=>x.code==='BEFORE_LIVE_ENABLED').length,2);
});
test('本地未识别 → 车型重匹配 → 估价平台报价 → 上卡和男声，同一留言不二次向豆包要钱数',async()=>{
  const {receive,ctx}=session(),e=event(mazda),parsed=receive(e);
  const {p,jobs,played}=player();p.comment(e);
  let calls=0,spokenRequests=0;const requests=[],cards=[];
  p.setReplyHandler(async()=>{spokenRequests++;return {ok:true,reply:'我的估价为九十九万。'}});
  const resolver=recovery(ctx,async text=>{calls++;assert.equal(text,mazda);return {ok:true,hint,low:99,high:100}});
  const link=boardVoiceLink(()=>board,(scene,room,data)=>{p.cue(scene,room,data);return true});
  const board=new QuoteBoard({holdMs:0,quote:async input=>{requests.push(input);return price},
    prepareVoice:link.prepare,completed:(card,all,hold)=>{cards.push(card);link.feature(card,hold)},priced:c=>ctx.quote(c)});
  link.receive({type:'room',room:'room'});
  const result=await resolver.resolve(e,parsed,job=>board.admit(job));await tick();
  assert.equal(result.ok,true);assert.equal(calls,1);assert.equal(requests.length,1);
  assert.equal(cards.length,1);assert.equal(cards[0].low,2.4);assert.equal(cards[0].high,3.1);
  assert.equal(spokenRequests,0);assert.equal(jobs.length,1);assert.equal(jobs[0].gender,'male');
  // Even RNG 0 must speak the verified vehicle, viewer and price together.
  assert.match(cards[0].seriesName,/昂克赛拉/);
  assert.match(played[0].tag.slot.contextText,/昂克赛拉.*两万四到三万一/);
  assert.doesNotMatch(jobs[0].text,/九十九|金额|原文|品牌|昂克塞拉|\[/);
  assert.match(jobs[0].text,/小林看车1.*昂克赛拉.*两万四到三万一/);
  assert.equal(played.length,1);played[0].done();
  assert.equal(ctx.active(e.intent.ref).lastQuote.low,2.4);
  assert.equal(board.admit({...cards[0],id:3,eventId:'new'}).code,'REPEAT_VIEWER_QUOTE');
});
test('先等识别，核对真实目录后按原年份里程重新估价，上卡并播放男声，不播补资料',async()=>{
  for(const [id,ending,viewer] of [[2235,'贵吗',''],[2255,'','u2']]){
    const e=event('2020年东风风光580自动挡4万多公里有交强险2.7万'+ending,id,viewer);
    const {receive,ctx}=session(),parsed=receive(e);
    assert.equal(e.intent.route,'quote');
    assert.equal(parsed.code,'AMBIGUOUS_SERIES');
    const {p,jobs,played}=player(),cards=[],requests=[],admissions=[],steps=[];
    const link=boardVoiceLink(()=>board,(scene,room,data)=>{p.cue(scene,room,data);return true});
    const board=new QuoteBoard({holdMs:0,quote:async input=>{requests.push(input);return price},
      prepareVoice:link.prepare,completed:(c,all,hold)=>{cards.push(c);link.feature(c,hold)},priced:c=>ctx.quote(c)});
    link.receive({type:'room',room:'room'});
    p.comment(e);
    let finish;
    const resolver=recovery(ctx,(text,current,commentId)=>{
      assert.equal(text,e.text);assert.equal(commentId,id);assert.equal(current(),true);
      return new Promise(resolve=>{finish=resolve});
    });
    resolver.progress=(_,step)=>steps.push(step);
    const admit=job=>attemptLiveMatch(()=>({ok:true,job}),board,e,a=>admissions.push(a.id));
    const pending=resolver.resolve(e,parsed,admit);
    await tick();
    assert.deepEqual(steps,['豆包识别车型']);
    assert.deepEqual([requests.length,admissions.length,jobs.length,played.length],[0,0,0,0]);
    finish({ok:true,hint:readHint('{"原文":"东风风光 580","品牌":"东风风光","车系":"风光580","价格":99,"modelId":"bad"}')});
    assert.equal((await pending).ok,true);
    await tick();
    assert.deepEqual(steps,['豆包识别车型','等待估价']);
    assert.deepEqual(admissions,[id]);assert.equal(requests.length,1);
    assert.equal(requests[0].registration,'2020-01');assert.equal(requests[0].mileage,4);
    assert.notEqual(requests[0].modelId,'bad');
    assert.equal(cards.length,1);assert.equal(cards[0].id,id);
    assert.match(cards[0].car,/2020款 风光580 .*CVT/);
    assert.equal(cards[0].input.modelId,requests[0].modelId);
    assert.deepEqual([cards[0].low,cards[0].high],[2.4,3.1]);
    assert.equal(jobs.length,1);assert.equal(jobs[0].gender,'male');
    assert.match(jobs[0].text,/小林看车1.*风光580.*两万四到三万一/);
    assert.equal(played.length,1);assert.equal(played[0].tag.scene,'quote');
    played[0].done();await tick();assert.equal(played.length,1);
    if(viewer)assert.equal(ctx.active(e.intent.ref).need,undefined);
  }
});
test('包含相同前后缀的多种品牌按本地车系核价，完整写法和简称都不重复拼品牌',()=>{
  for(const [brand,model,year] of [['长安欧尚','欧尚X5',2022],['广汽传祺','传祺GS4',2019],
    ['东风风神','风神AX7',2020],['吉利银河','银河L7',2024],['东风风行','风行T5',2021]]){
    const full=brand+model.slice(2),text=year+'年'+full+'，4万公里，能卖多少';
    const e=event(text);
    for(const [source,series] of [[full,full],[model,model],[model.slice(2),model]]){
      const job=match(e,{source,brand,series},{code:'NO_MODEL'})?.job;
      assert.equal(job?.seriesName,model,source+'/'+series);
      assert.equal(job.input.registration,year+'-01');
      assert.equal(job.input.mileage,4);
    }
    assert.equal(e.text,text);
  }
});
test('品牌和车系重叠时按目录全称核对，不能擅自增加或吃掉 Pro、S 和新能源后缀',()=>{
  const e=event('2020年东风风光580自动挡4万公里多少钱');
  const identify=(source,brand,series)=>match(e,{source,brand,series});
  for(const [source,brand,series] of [
    ['东风风光580','东风风光','580'],['东风风光580','东风风光','东风风光580'],
    ['风光580','东风风光','风光580'],['东风风光580','东风','风光580']
  ])assert.equal(identify(source,brand,series)?.job?.seriesName,'风光580',source+'/'+brand+'/'+series);
  for(const text of ['20年东风５８０自动挡4万公里','20年东风风光 580自动挡4万公里']){
    const result=match(event(text),{source:'580',brand:'东风风光',series:'风光580'});
    assert.match(result?.job?.car||'',/2020款 风光580 .*CVT/,text);
  }
  for(const series of ['风光580Pro','风光S580','风光580新能源','风光'])
    assert.equal(identify('东风风光580','东风风光',series),null,series);
  for(const suffix of ['Pro','新能源',' Plus']){
    const full={...e,text:e.text.replace('580','580'+suffix)};
    assert.equal(match(full,{source:'东风风光580',brand:'东风风光',series:'风光580'}),null,suffix);
  }
});
// 13 年早于短码 C7 对应车系可上牌范围，直接进识别；15 年才会走平台后再重选。
test('短码的年份早于候选车系，不能丢掉年份改报最新车；交给识别后仍保留年份',()=>{
  const {receive}=session(),e=event('13年C7的，跑15万，要5个多'),local=receive(e);
  assert.equal(e.intent.route,'quote');
  assert.equal(canIdentify(local),true);assert.equal(local.job,undefined);
  const result=match(e,{source:'C7',brand:'奥迪',series:'A6L'});
  assert.match(result.job.car,/A6L/);assert.equal(result.job.input.registration,'2013-01');
  assert.equal(result.job.input.mileage,15);
});
test('同年同动力选常见车系，只用平台价，报价男声明确说按哪款估',async()=>{
  const {ctx,receive}=session(),e=event('22年的大众途观330的值多少？'),r=receive(e);
  assert.equal(r.job.assumedModel,'2022款途观L 330');
  assert.equal(e.intent.route,'quote');
  assert.equal(match(e,{source:'途观',brand:'大众',series:'途观(进口)'}),null);
  const {p,jobs,played}=player(),queries=[],cards=[];
  const link=boardVoiceLink(()=>board,(scene,room,data)=>{p.cue(scene,room,data);return true});
  const board=new QuoteBoard({holdMs:0,quote:async(input,options)=>{queries.push(options);return price},
    prepareVoice:link.prepare,completed:(card,all,hold)=>{cards.push(card);link.feature(card,hold)},priced:c=>ctx.quote(c)});
  link.receive({type:'room',room:'room'});
  board.add(r.job);await tick();
  assert.deepEqual(queries,[{requiredModelYear:2022}]);
  assert.match(cards[0].car,/2022款 途观L 330TSI/);
  assert.equal(jobs.length,1);assert.equal(jobs[0].gender,'male');
  assert.match(jobs[0].text,/小林看车1老板.*按2022款途观L 330.*估.*二点四到三点一万/);
  assert.doesNotMatch(jobs[0].text,/二零二二年|2022年|公里/);
  played[0].done();p.stop();ctx.spoken(e.id);
  const same=event('L',2);receive(same);assert.equal(same.intent.route,'repeat');
  const next=receive(event('不是L，是X',3));
  assert.match(next.job.car,/2022款 途观X 330TSI/);
  assert.equal(next.job.assumedModel,undefined);assert.equal(next.job.reprice.previousId,1);
  assert.equal(next.job.reprice.continuation,true);
});
test('只用之前的明确车型判断常见度；同一句刷屏只算一次，明确写车型不跟风',()=>{
  const history=new DatabaseSync(':memory:');
  try{
    history.prepare('ATTACH DATABASE ? AS seed').run('file:'+path.resolve(__dirname,'../app/catalog-seed.sqlite')+'?mode=ro');
    history.exec("CREATE TABLE live_comments(id INTEGER PRIMARY KEY,comment_text TEXT)");
    for(const [i,t] of ['途观L','途观L','途观L新能源','22年途观X 330','途观 X 380','20年途观L','21年途观L'].entries())
      history.prepare('INSERT INTO live_comments VALUES (?,?)').run(i+1,t);
    const lookup=makeParser(history,{today:()=>new Date(2026,11,17)});
    assert.equal(lookup(event('22年途观330',6)).job.assumedModel,'2022款途观X 330');
    assert.equal(lookup(event('22年途观330',8)).job.assumedModel,'2022款途观L 330');
    const direct=lookup(event('22年途观L330',6));
    assert.equal(direct.job.assumedModel,undefined);assert.match(direct.job.car,/途观L 330TSI/);
  }finally{history.close()}
});
test('后缀选择按同品牌实际目录工作，排量、座位和观众写明的款式不被问题中的常见款替代',()=>{
  const inferred=parse(event('15年森雅1.5L 7座'));
  assert.equal(inferred.job.assumedModel,'2015款森雅S80 1.5L');
  assert.match(inferred.job.car,/森雅S80 1\.5L.*7座/);
  const named=parse(event('15年森雅M80 1.5L'));
  assert.equal(named.job.assumedModel,undefined);
  assert.match(named.job.car,/森雅M80 1\.5L/);
});
test('同年同动力估价有车况时带上参照款；更正后缀要重新估算，保留原车里程车况',async()=>{
  const {ctx,receive}=session(),e=event('22年大众途观330 7万公里，换过右前门，能卖多少'),r=receive(e);
  assert.equal(r.job.assumedModel,'2022款途观L 330');
  let request;
  const link=boardVoiceLink(()=>null,(scene,room,data)=>{request=data;return true});
  link.receive({type:'room',room:'room'});link.prepare({...r.job,low:2.4,high:3.1},1);
  assert.match(request.supplement.facts,/按2022款途观L 330估.*正常收车/);
  const revision=receive(event('是途观X的',2));
  assert.match(revision.job.car,/途观X 330TSI/);assert.equal(revision.job.input.mileage,7);
  assert.equal(revision.job.reprice.previousId,1);
  assert.match(revision.job.reprice.description,/换过右前门/);
  assert.ok(revision.job.conditionQuestion);ctx.correcting(revision.job);
});
test('只有年份、没给动力时保留歧义，按同一观众的补充估价，不吃豆包猜的进口款',async()=>{
  for(const [text,reply,pattern] of [
    ['22年大众途观 7万公里，换过右前门，能卖多少','L330',/途观L 330TSI/],
    ['22年大众途观 7万公里，换过右前门，能卖多少','是途观X330的',/途观X 330TSI/],
    ['22年大众途观 7万公里，换过右前门，能卖多少','途观L 380',/途观L 380TSI/]
  ]){
    const {ctx,receive}=session(),e=event(text),r=receive(e);
    assert.equal(e.intent.route,'quote');assert.equal(r.code,'AMBIGUOUS_SERIES');
    assert.deepEqual(r.seriesOptions,{base:'途观',choices:['途观L','途观X']});
    for(const series of ['途观(进口)','途观L','途观X'])
      assert.equal(match(e,{source:'途观',brand:'大众',series}),null);
    let queries=0,admitted=0;
    const lookup=recovery(ctx,async()=>{queries++;return {ok:true,hint:{source:'途观',brand:'大众',series:'途观(进口)'}}});
    const result=await lookup.resolve(e,r,()=>{admitted++});
    assert.equal(queries,1);assert.equal(admitted,0);assert.equal(result,r);
    const {p,jobs,played}=player();
    ctx.awaitDetail(e.intent.ref,e.id,r.code,r.detailText,r.seriesOptions);
    p.cue('missing','room',{...e,code:r.code,ref:e.intent.ref,clarify:true,choices:r.seriesOptions.choices});
    await tick();assert.equal(jobs.length,1);assert.match(jobs[0].text,/小林看车1老板.*途观L还是途观X.*评论/);
    assert.doesNotMatch(jobs[0].text,/万元|进口|收车价/);played[0].done();p.stop();
    const stranger=receive(event('L',2,'other'));assert.notEqual(stranger?.job?.input?.mileage,7);
    const correct=receive(event(reply,3));assert.ok(correct?.ok,reply);
    assert.match(correct.job.car,pattern);
    assert.equal(correct.job.input.registration,'2022-01');assert.equal(correct.job.input.mileage,7);
    assert.match(correct.job.conditionQuestion.text,/换过右前门/);
  }
});
test('具体后缀与尾标不能被改掉，不从车龄、公里数凭空生出排量',()=>{
  for(const [text,expect] of [
    ['22年途观X 330',/途观X 330TSI/],['22年途观L380',/途观L 380TSI/],
    ['22年途观330 X',/途观X 330TSI/],['22年途观 330TSI X 4万公里',/途观X 330TSI/],
    ['22年途观 L330 8万公里',/途观L 330TSI/],['22年途观 280',/途观L 280TSI/],
    ['22年的大众途观330。2.0T多少',/2022款 途观L 330TSI/],['22年大众途观380TSI 2.0T',/2022款 途观L 380TSI/],
    ['22年途观1.4T',/2021款 途观L 280TSI/],
    ['19年大众途安L，14T，多少钱能卖',/途安L 280TSI/],
    ['19年大众途安L，1.4T，多少钱能卖',/途安L 280TSI/],
    ['18年昂科威20T两驱',/昂科威 20T/],
    ['20年A6，20T豪华版9万公里',/2020款 奥迪A6L 40 TFSI/],
    ['20年奥迪A6 2.0T',/2020款 奥迪A6L 40 TFSI/],
    ['20年奥迪A6 3.0T',/2020款 奥迪A6L 55 TFSI/],
    ['20年奥迪A6 2.0T 进口',/奥迪A6\(进口\)/],
    ['09年灞道2700 17万公里',/普拉多.*2\.7/],['09年霸道2700值多少',/普拉多.*2\.7/],
    ['2018年丰田普拉多 3500cc 9万公里',/普拉多.*3\.5/]
  ])assert.match(parse(event(text)).job?.car||'',expect,text);
  for(const text of ['22年途观X 280','22年途观X280','22年途观 X280','22年途观280 X','22年途观330 1.4T','22年途观330和汉兰达哪个好'])
    assert.equal(parse(event(text)).ok,false,text);
  for(const text of ['09年丰田霸道跑了2700公里','09年普拉多2700公里']){
    const r=parse(event(text));assert.equal(r.job?.input.mileage,0.27,text);
  }
});
test('指定年款传给平台映射，只有上牌年份时不当成指定年款',async()=>{
  const opts=[],board=new QuoteBoard({holdMs:0,quote:async(input,options)=>{opts.push(options);return price}});
  const a=parse(event('2019款 兰德酷路泽进口4.0L GX-R 7座',1));
  const b=parse(event('07年奥迪a6L2.0T',2));
  board.add(a.job);board.add(b.job);await tick();
  assert.deepEqual(opts,[{requiredModelYear:2019},undefined]);
});
test('平台 NO_MODEL 只允许同一事件更换一次本地车型，等待豆包不挡下一台车',async()=>{
  const {receive,ctx}=session(),e=event('15年C7的，跑15万，要5个多'),local=receive(e);
  const ids=[],shown=[],misses=[];let resolveModel,lookup,retry;
  const resolver=recovery(ctx,()=>new Promise(resolve=>{resolveModel=resolve}));
  const b=new QuoteBoard({holdMs:0,
    quote:async input=>{ids.push(input.modelId);return ids.length===1?{ok:false,code:'NO_MODEL'}:price},
    completed:c=>shown.push(c.id),quoteFailed:(job,code,again)=>{
      misses.push(code);retry=again;
      lookup=resolver.resolve(resolver.original(job),{ok:false,code},again);
    }});
  resolver.track(local.job,e);b.add(local.job);b.add(parse(event('18年朗逸1.6',2,'u2')).job);await tick();
  assert.deepEqual(shown,[2]);assert.equal(b.admit(local.job).code,'DUPLICATE_EVENT');
  resolveModel({ok:true,hint:{source:'C7',brand:'奥迪',series:'A6L'}});
  assert.equal((await lookup).ok,true);await tick();
  assert.deepEqual(shown,[2,1]);assert.equal(ids.length,3);assert.notEqual(ids[0],ids[2]);
  assert.match(b.history[0].car,/A6L/);assert.equal(b.history[0].input.mileage,15);
  assert.equal(retry(b.history[0]).ok,false);assert.deepEqual(misses,['NO_MODEL']);
});
test('平台换车型后仍然 NO_MODEL，保留原留言用于关联状态，只认车一次且不出价',async()=>{
  const {receive,ctx}=session(),e=event('15年C7的，跑15万，要5个多'),local=receive(e);
  const jobs=[],failed=[],shown=[];
  let calls=0,lookup;
  const resolver=recovery(ctx,async()=>{
    calls++;
    return {ok:true,hint:{source:'C7',brand:'奥迪',series:'A6L'}};
  });
  const board=new QuoteBoard({holdMs:0,
    quote:async input=>{jobs.push(input.modelId);return {ok:false,code:'NO_MODEL'}},
    completed:c=>shown.push(c.id),quoteFailed:(job,code,retry)=>{
      const original=resolver.original(job);
      failed.push({code,original,retry:!!retry});
      if(retry&&original)lookup=resolver.resolve(original,{ok:false,code},retry);
    }});
  resolver.track(local.job,e);board.add(local.job);
  await tick();assert.equal((await lookup).ok,true);await tick();
  assert.equal(calls,1);assert.equal(jobs.length,2);assert.notEqual(jobs[0],jobs[1]);
  assert.deepEqual(shown,[]);
  assert.equal(failed.length,2);
  assert.equal(failed[1].retry,false);
  assert.equal(failed[1].code,'NO_MODEL');
  assert.equal(failed[1].original,e);
});
test('真实平台失败处理：换到不同车型重估，再失败或核回相同车型只显示原因，不播补资料',async()=>{
  const main=fs.readFileSync(path.resolve(__dirname,'../main.js'),'utf8');
  const handlers=main.slice(main.indexOf('function quoteProgress('),main.indexOf('function handleDouyinComment('));
  for(const scenario of ['new-id','same-id','still-missing','price-error']){
    const {receive,ctx}=session(),e=event('15年C7的，跑15万，要5个多'),original=receive(e);
    const requests=[],shown=[],cues=[],callbacks=[],failed=[];
    let lookups=0;
    const resolver=recovery(ctx,async()=>{
      lookups++;
      return {ok:true,hint:scenario==='same-id'?{source:'C7',brand:'卡升',series:'卡升C7'}:{source:'C7',brand:'奥迪',series:'A6L'}};
    });
    const env={modelRecovery:resolver,boardSpeech:{eligible:()=>true},liveCommentContext:ctx,
      voiceCue:(scene,room,x)=>cues.push({scene,...x}),voiceReasonLabels:require('../app/live-voice').reasonLabels,
      douyinDM:{quoteFailed:job=>failed.push(job.id)},canIdentify,emitLog(){},dataStore:{recordMatchFailure:()=>false}};
    require('node:vm').runInNewContext(handlers,env);
    const board=new QuoteBoard({holdMs:0,quote:async input=>{
      requests.push(input);
      if(scenario==='price-error')return {ok:false,code:'20012'};
      return requests.length===2&&scenario==='new-id'?price:{ok:false,code:'NO_MODEL'};
    },completed:card=>shown.push(card),quoteFailed:(...args)=>callbacks.push(env.providerMiss(...args))});
    resolver.track(original.job,e);board.add(original.job);
    await tick();await Promise.all(callbacks);await tick();
    assert.equal(lookups,scenario==='price-error'?0:1,scenario);
    assert.equal(requests.length,['new-id','still-missing'].includes(scenario)?2:1,scenario);
    if(requests.length===2){
      assert.notEqual(requests[0].modelId,requests[1].modelId);
      assert.equal(requests[1].registration,'2015-01');assert.equal(requests[1].mileage,15);
    }
    assert.equal(ctx.active(e.intent.ref).need,undefined,scenario);
    if(scenario==='new-id'){
      assert.equal(shown.length,1);assert.match(shown[0].car,/A6L/);
      assert.deepEqual(cues,[]);assert.deepEqual(failed,[]);
    }else{
      assert.equal(shown.length,0);assert.deepEqual(failed,[e.id]);
      assert.deepEqual(cues,[{scene:'quoteState',id:e.id,stage:'估价失败',reason:scenario==='price-error'?'20012':'NO_MODEL'}]);
    }
  }
});
test('同型号、报价平台其他异常及二次 NO_MODEL 不再重试',async()=>{
  for(const code of ['NO_MODEL','20012','NETWORK']){
    const callbacks=[],b=new QuoteBoard({holdMs:0,quote:async()=>({ok:false,code}),quoteFailed:(...args)=>callbacks.push(args)});
    const j=parse(event('18年大众朗逸')).job;b.add(j);await tick();
    const retry=callbacks[0][2];
    if(code!=='NO_MODEL'){assert.equal(retry,null);continue}
    assert.equal(retry(j).ok,false);
    assert.equal(retry({...j,input:{...j.input,modelId:'different'}}).ok,true);await tick();
    assert.equal(callbacks.length,2);assert.equal(callbacks[1][2],null);
  }
});
test('等待时重复收同一留言只请求一次；切换房间再回来，迟到结果也不入队',async()=>{
  const {receive,ctx}=session(),e=event(mazda),parsed=receive(e);
  let done,calls=0,admissions=0;
  const resolver=recovery(ctx,()=>{calls++;return new Promise(r=>{done=r})});
  const run=()=>resolver.resolve(e,parsed,()=>{admissions++;return {ok:true}});
  const pending=run();assert((await run()).ignored);assert.equal(calls,1);
  ctx.session('');ctx.session('room');done({ok:true,hint});
  assert((await pending).cancelled);assert.equal(admissions,0);assert.equal(resolver.inFlight.size,0);
});
test('不同消息编号的同一句只查一次；同昵称不同 ID、新公里数、不同前文和失败后重试不拦',async()=>{
  const {ctx,receive}=session(),first=event(mazda),failure=receive(first);
  const calls=[];
  const resolver=recovery(ctx,text=>new Promise(done=>calls.push({text,done})));
  const lookup=(id,text=mazda,user='u1',detailText='')=>resolver.resolve(
    {...event(text,id,user),intent:first.intent},{...failure,detailText},()=>assert.fail('查不到车不应入队'));
  const run=lookup(1);
  assert.equal((await lookup(2,mazda+'！')).code,'REPEAT_VIEWER_QUOTE');
  const other=lookup(3,mazda,'u2'),changed=lookup(4,mazda.replace('十万','九万'));
  const detail=lookup(5,mazda,'u1','2019年，'+mazda);
  assert.equal(calls.length,4);
  for(const c of calls)c.done({ok:false,code:'MODEL_UNKNOWN'});
  await Promise.all([run,other,changed,detail]);
  assert.equal(resolver.pendingQuestions.size,0);
  const retry=lookup(6);assert.equal(calls.length,5);calls.at(-1).done({ok:false});await retry;
  assert.equal(resolver.inFlight.size,0);
});
test('同一句车型识别跨房间不互相覆盖，新房的占位只由新请求释放',async()=>{
  const {ctx,receive}=session(),e=event(mazda,1,''),failure=receive(e);
  const jobs=[],resolver=recovery(ctx,()=>new Promise(resolve=>jobs.push(resolve)));
  const go=id=>resolver.resolve({...e,id,eventId:'evt'+id},failure,()=>assert.fail());
  const old=go(1);assert.ok((await go(2)).ignored);
  ctx.session('');ctx.session('room');const next=go(3);
  assert.equal(jobs.length,2);jobs[0]({ok:false});assert.ok((await old).cancelled);
  assert.ok((await go(4)).ignored);assert.equal(jobs.length,2);
  jobs[1]({ok:false});await next;assert.equal(resolver.pendingQuestions.size,0);
});
test('无车型和年款不符：空提醒库也整句读昵称，只追问缺项，无金额，不再问豆包',async()=>{
  for(const code of ['NO_SERIES','NO_YEAR_MATCH','NO_TRIM']){
    const {p,played,jobs,answers}=player();let calls=0;
    p.setReplyHandler(async()=>{calls++});
    p.cue('missing','room',{id:15,name:'🍀小林看车123',viewer:'u1',ref:{topic:3},code,clarify:true});
    await tick();
    assert.equal(calls,0);assert.equal(jobs.length,1);assert.equal(played.length,1);
    const text=jobs[0].text;
    assert.match(text,/^小林看车1老板，.*评论区/);
    assert.match(text,code==='NO_SERIES'?/车型/:code==='NO_TRIM'?/配置名/:/上牌年份/);
    assert.doesNotMatch(text,/万|价格|公里|私信|元|城市/);
    assert.equal(played[0].tag.prefixBytes,undefined);assert.equal(answers.length,0);
    played[0].done();assert.equal(answers.length,1);
  }
});
test('同一人按要求补车型，合并之前的年份里程；其他观众或间隔 15 条后不借用',()=>{
  for(const mode of ['same','other','expired']){
    const {ctx,receive}=session(),e=event('16年，手动挡，1.6排量，十万公里：多少钱能买');
    const r=receive(e);ctx.awaitDetail(e.intent.ref,e.id,r.code);
    if(mode==='expired')for(let i=0;i<15;i++)receive(event('你好',2+i,'other'));
    const next=event('大众朗逸',20,mode==='other'?'u2':'u1'),result=receive(next);
    if(mode!=='same'){assert.notEqual(result.job?.recoveredModel,true);continue}
    assert.equal(next.intent.route,'quote');assert.equal(result.job.input.registration,'2016-01');
    assert.equal(result.job.input.mileage,10);assert.match(result.job.car,/1\.6.*手动/);
  }
});
test('年款不同不偷换；确认上牌年份后仍按原车和原里程入队',async()=>{
  const {ctx,receive}=session(),e=event('2024款马自达3，10000公里，2.0次顶值多少钱？');
  const r=receive(e),resolver=recovery(ctx,async()=>({ok:true,hint:{...hint,source:'马自达3'}}));
  const miss=await resolver.resolve(e,r,()=>assert.fail('不能用近似年款冒充明确年款'));
  assert.equal(miss.code,'NO_YEAR_MATCH');assert.ok(miss.detailText);
  ctx.awaitDetail(e.intent.ref,e.id,miss.code,miss.detailText);
  const next=event('2024年上牌',2),result=receive(next);
  assert.equal(next.intent.route,'quote');assert.match(result.job.car,/昂克赛拉/);
  assert.equal(result.job.input.registration,'2024-01');assert.equal(result.job.input.mileage,1);
});
test('观众在豆包识别期间主动补齐车型，先前请求失效，不迟到再问或重复出价',async()=>{
  const {ctx,receive}=session(),e=event('16年，手动挡，1.6排量，九万公里：多少钱能买');
  let finish;
  const rec=recovery(ctx,()=>new Promise(r=>{finish=r}));
  const task=rec.resolve(e,receive(e),()=>assert.fail('补充前的任务不再入队'));
  const answer=event('朗逸',2),r=receive(answer);
  assert.equal(answer.intent.route,'quote');assert.equal(r.job.input.mileage,9);
  assert.equal(r.job.input.registration,'2016-01');
  finish({ok:false,code:'MODEL_UNKNOWN'});
  assert.equal((await task).cancelled,true);
});
test('识别与普通回复共用两条等待额度，过期识别不发出，也不阻塞后续普通回复',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'recognize-wait-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const sent=[],chat='1234567890123456';let release,valid=true;
  const service=new DoubaoAppService({directory,runtime:{assertChannel(){}},direct:{ask:async r=>{
    sent.push(r.prompt);
    if(sent.length===1)await new Promise(done=>{release=done});
    return {ok:true,conversationId:chat,reply:'口播'};
  }}});
  service.connected=true;service.settings.conversationId=chat;
  const first=service.ask({prompt:'普通留言'});await tick();
  const old=service.identifyModel('旧车',()=>true);
  const stale=service.identifyModel('下一辆',()=>valid);
  const last=service.ask({prompt:'后面的留言'});
  assert.equal((await old).code,'QUEUE_REPLACED');
  assert.equal(service.queue.snapshot().pending,2);
  valid=false;release();
  assert.equal((await first).ok,true);assert.equal((await stale).code,'LIVE_CANCELLED');
  assert.equal((await last).ok,true);assert.equal(sent.length,2);
  assert(!sent.some(t=>t.includes('本条只做车型识别')));
});
