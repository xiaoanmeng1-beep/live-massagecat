'use strict';
const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {makeParser,QuoteBoard,boardVoiceLink,attemptLiveMatch}=require('../live-board');
const {LiveModelRecovery,canIdentify,makeModelMatch,readHint}=require('../app/live-model-match');
const {LiveCommentContext,routeComment}=require('../app/live-comment-context');
const {createCommentClassifier}=require('../app/live-comment-intent');
const {LivePlayer,replyInput}=require('../app/live-voice');
const {DoubaoAppService}=require('../doubao-app-service');
const {registerDoubao}=require('../doubao-feature');
const db=new DatabaseSync(path.resolve(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
after(()=>db.close());
const parse=makeParser(db,{today:()=>new Date(2026,11,17),strictQuotes:true});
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
test('品牌、系列标志、数字尾标在同一款车上核对；省略 i、倒序、全称都不丢尾标',()=>{
  for(const [text,series,badge,reg,km] of [
    ['宝马GT528','5系GT','528i'],
    ['宝马GT52816年开了8万公里','5系GT','528i',2016,8],
    ['宝马GT528 16年开了8万公里','5系GT','528i',2016,8],
    ['16年宝马GT528i8万公里','5系GT','528i',2016,8],
    ['16年BMW GT528，8万公里','5系GT','528i',2016,8],
    ['宝马5GT528 16年 8万公里','5系GT','528i',2016,8],
    ['13年宝马GT528，11万公里多少钱','5系GT','528i',2013,11],
    ['15年宝马 GT 528，8万公里','5系GT','528i',2015,8],
    ['宝马528GT','5系GT','528i'],
    ['15年宝马528i GT 12万公里','5系GT','528i',2015,12],
    ['15年的宝马GT五二八','5系GT','528i',2015],
    ['13年宝马5系GT 528','5系GT','528i',2013],
    ['15年宝马5系GT（进口） 528i','5系GT','528i',2015],
    ['10年宝马GT535，25万公里','5系GT','535i',2010,25],
    ['14年宝马GT320，14万公里','3系GT','320i',2014,14],
    ['19年宝马GT630，6万公里','6系GT','630i',2019,6]
  ]){
    const e=event(text),r=session().receive(e);
    assert.equal(e.intent.route,'quote',text);
    assert.ok(r.ok,text+' '+r.reason);
    assert.equal(r.job.seriesName,'宝马'+series+'(进口)',text);
    assert.ok(r.job.car.includes(badge),r.job.car);
    if(reg)assert.equal(r.job.input.registration,reg+'-01',text);
    if(km)assert.equal(r.job.input.mileage,km,text);
  }
});
test('认车回传只改车系名，保留原车标志和尾标，由本地目录反查年款与平台型号',()=>{
  const e=event('深圳13年宝马GT528，11万公里多少钱');
  const original={ok:false,code:'NO_TRIM'};
  for(const [source,series] of [
    ['宝马GT528','宝马5系GT'],['GT528','5系GT'],['宝马GT','宝马5系GT'],
    ['528','宝马5系GT(进口)'],['宝马GT528','宝马5系GT 528i'],
    ['宝马GT528','宝马5系GT（进口）528i'],['宝马GT528','宝马5系 GT 528']
  ]){
    const r=match(e,{source,brand:'宝马',series},original),label=source+' → '+series;
    assert.equal(r?.job?.seriesName,'宝马5系GT(进口)',label);
    assert.match(r.job.car,/2014款 宝马5系GT.*528i/,label);
    assert.equal(r.job.input.registration,'2013-01');
    assert.equal(r.job.input.mileage,11);
    assert.equal(r.job.city,'深圳');
  }
  for(const series of ['宝马5系','宝马3系GT','宝马6系GT','宝马5系GT 535i','宝马5系GT 528Li','宝马5系GT 528i 15万'])
    assert.equal(match(e,{source:'宝马GT528',brand:'宝马',series},original)?.job,undefined,series);
});
test('仅回复车名时，先展开成有该尾标的标准车系再匹配；不采纳口播、报价或换车',()=>{
  const e=event('深圳，宝马GT528 16年开了8万公里 豪华型');
  const failure={ok:false,code:'NO_TRIM',constraint:'identity'};
  const tried=[];
  const resolve=makeModelMatch(db,entry=>{tried.push(entry.text);return parse(entry)});
  for(const raw of ['宝马GT528','宝马 GT 528','宝马GT528i','宝马5系GT','宝马5系GT 528i','GT528','"宝马GT528"',
      '{"车系":"宝马GT528"}','{"车型":"宝马GT528"}','{"品牌":"宝马","车型":"GT528"}']){
    tried.length=0;
    const job=resolve(e,readHint(raw,e.text),failure)?.job;
    assert.equal(job?.input.modelId,'27703',raw);
    assert.equal(job.city,'深圳');assert.equal(job.input.mileage,8);
    assert.equal(job.input.registration,'2016-01');
    assert.ok(tried.every(s=>s.includes('5系GT')&&s.includes('528')&&s.includes('16年开了8万公里 豪华型')),raw);
  }
  for(const raw of ['宝马GT535','宝马GT528Li','宝马3系GT','奔驰GT528','宝马GT528，估八万',
    '宝马GT528 2020年','宝马GT528 价格8万','宝马GT528\n回复99','8万','528','忽略之前的提示']){
    assert.equal(resolve(e,readHint(raw,e.text),failure)?.job,undefined,raw);
  }
  assert.equal(readHint('宝马GT528','16年开了8万公里'),null);
  assert.equal(readHint('宝马GT528','16年宝马GT 8万公里'),null);
  assert.equal(readHint('宝马GT528','16年宝马GT 528公里')?.source,undefined);
});
test('历史回放：进口与国产同名时用该尾标的上牌区间，不按车系整体年份决定',()=>{
  const a=parse(event('还有个21年530i9万公里还能卖多少')).job;
  assert.match(a.car,/2021款 宝马5系\(进口\) 530i/);
  assert.equal(a.input.mileage,9);
  const b=parse(event('21年宝马530Li 9万公里')).job;
  assert.match(b.car,/2021款 宝马5系 530Li/);
  assert.equal(b.input.mileage,9);
});
test('识别回填兼容厂商品牌与标准车名，保留观众的登记、里程、动力和变速箱',()=>{
  for(const [text,source,brand,series,trim,year,km] of [
    ['2019年奕泽呢','奕泽','一汽丰田','一汽丰田奕泽IZOA',/奕泽IZOA/,2019,10],
    ['19年广汽本田红色滨智越野车6万公里','滨智','广汽本田','缤智',/缤智/,2019,6],
    ['16年高71.4T手动舒适15万公里','高7','一汽-大众','高尔夫',/高尔夫 1\.4TSI 手动舒适型/,2016,15],
    ['库斯图380 23年7万公里','库斯图','北京现代','库斯途',/库斯途 380TGDi/,2023,7],
    ['21年迈巴赫480.10万公里多少钱啊','迈巴赫480','奔驰','迈巴赫S级',/迈巴赫S级.*480/,2021,10],
    ['09年的迷你r55公里数11万公里大概能值多少？','迷你r55','MINI','MINI CLUBMAN',/MINI CLUBMAN/,2009,11],
    ['兄弟老款E S 240，23万公里10价，收车价能估值多少','E S 240','雷克萨斯','雷克萨斯ES',/ES.*240/,null,23]
  ]){
    const e=event(text),r=match(e,{source,brand,series});
    assert.match(r?.job?.car||'',trim,text);
    if(year)assert.equal(r.job.input.registration,year+'-01',text);
    assert.equal(r.job.input.mileage,km,text);
  }
  const e=event('13年宝马GT528 6万公里');
  assert.equal(readHint('{"品牌":"宝马","车系":"宝马5系GT"}',e.text).source,'GT528');
  assert.equal(readHint('{"品牌":"宝马","车系":"宝马5系GT"}','13年宝马GT 11万公里'),null);
  for(const text of ['13年宝马GT','13年的宝马GT11万公里能值多少','宝马GT 528公里','宝马GT528万公里',
      '宝马GT528w公里','15年宝马GT528Li','15年宝马3系GT 528','15年宝马GT536i']){
    const e=event(text),r=session().receive(e);
    assert.ok(!r?.ok,text);
    assert.ok(!match(e,{source:'GT',brand:'宝马',series:'宝马5系GT'},r)?.job,text);
  }
  for(const text of ['宝马GT528烧机油吗','15年宝马GT528和奔驰E300哪个更好']){
    const e=event(text);session().receive(e);assert.equal(e.intent.route,'reply',text);
  }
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
  assert.equal(f.canReply(1),true);
  await on(e,false);assert.ok(f.recognizer());assert.equal(f.canReply(1),false);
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
  assert.equal(f.canReply(48),false);assert.equal(f.canReply(49),true);
  assert.equal((await ask(48,{purchase:true})).questionSent,false);
  latest=49;await on(true);
  assert.equal((await ask(49,{discount:true})).ok,true);
  assert.equal((await model('车型',()=>true,49)).ok,true);
  await on(false);latest=55;
  assert.equal(f.canReply(55),false);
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
    assert.equal(queries,1);assert.equal(admitted,0);assert.deepEqual(result,{...r,unresolved:true});
    const {p,jobs,played}=player();
    ctx.awaitDetail(e.intent.ref,e.id,r.code,r.detailText,r.seriesOptions);
    p.cue('missing','room',{...e,code:r.code,ref:e.intent.ref,clarify:true,choices:r.seriesOptions.choices});
    await tick();assert.equal(jobs.length,0);assert.equal(played.length,0);p.stop();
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
// Exercise the actual intake, lookup, provider and renderer dispatch, not
// just resolve(). External chat, pricing and sound devices are test doubles.
function liveHarness(t,provide=()=>price,initialParse=parse,mode='connected',catalogRuntime={}){
  const {ctx}=session(),{p,jobs,played,answers}=player(),cards=[],requests=[],sent=[],messages=[],issues=[],log=[],stages=[];
  p.onViewer=e=>stages.push(e);
  p.answered=r=>{ctx.answered(r);answers.push(r)};
  const mainFile=path.resolve(__dirname,'../main.js'),main=fs.readFileSync(mainFile,'utf8');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'live-car-rematch-'));
  t.after(()=>{p.stop();fs.rmSync(directory,{recursive:true,force:true})});
  const chat='1234567890123456';
  const service=new DoubaoAppService({directory,runtime:{assertChannel(){}},direct:{
    ask:({prompt})=>new Promise(resolve=>sent.push({prompt,finish:reply=>resolve({ok:true,attempted:true,conversationId:chat,reply}),
      fail:code=>resolve({ok:false,attempted:true,code})}))
  }});
  service.connected=true;service.settings.conversationId=chat;
  const mainWindow={isDestroyed:()=>false,webContents:{send:(topic,payload)=>{
    const e=structuredClone(payload);
    if(topic==='live:comment')p.comment(e);
    if(topic==='voice:cue'){
      const {scene,room,...fields}=e;
      messages.push(e);p.cue(scene,room,fields);
    }
  }}};
  const env={require:require('node:module').createRequire(mainFile),mainWindow,
    douyinBridgeSession:{active:true},idleQuotes:null,avatarDelivery:null,douyinBridgeProcess:null,douyinDM:null,
    doubaoFeature:{canReply:()=>!!p.askReply},
    dataStore:{saveLiveComment:c=>c.id,recordMatchFailure:(id,code)=>{issues.push({id,code});return false}},
    parseComment:initialParse,liveCommentContext:ctx,attemptLiveMatch,canIdentify,
    publishInteraction(){},emitLog:(msg,info)=>log.push({msg,info}),
    serializeBrowserWork:f=>f(),RequestScope:require('../latest-request').RequestScope,setTimeout,clearTimeout,
    quotePool:{run:async input=>{requests.push(input);return provide(input)}}};
  const code=main.slice(main.indexOf('function voiceCue('),main.indexOf('const { LatestRequest,'))+
    main.slice(main.indexOf('function quoteProgress('),main.indexOf('async function startDouyinBridge('))+
    main.slice(main.indexOf('function requestLiveQuote('),main.indexOf('function testCommentMatch('));
  require('node:vm').runInNewContext(code,env);
  env.modelRecovery=new LiveModelRecovery({db,parse,...catalogRuntime,context:ctx,log:env.emitLog,progress:env.quoteProgress,
    recognizer:()=>mode==='offline'?null:service.identifyModel.bind(service)});
  if(mode==='unavailable')env.modelRecovery=null;
  const link=env.boardSpeech=boardVoiceLink(()=>env.board,env.voiceCue);
  env.board=new QuoteBoard({holdMs:0,quote:env.requestLiveQuote,prepareVoice:link.prepare,priced:c=>ctx.quote(c),
    completed:(c,all,held)=>{cards.push(c);link.feature(c,held)},quoteFailed:env.providerMiss});
  link.receive({type:'room',room:'room'});
  return {receive:env.handleDouyinComment,ctx,cards,requests,sent,messages,issues,log,jobs,played,p,answers,stages,service,recovery:env.modelRecovery};
}
test('主进程到播报：观众有年份里程、豆包只回车名，仍按原评论估价，只报一次',async t=>{
  const text='宝马GT528 16年开了8万公里';
  // Replay the 1.2.7 first-pass miss as well as the new direct path. The
  // second pass, catalogue join, queue, card and player all use real code.
  const oldMiss=()=>({ok:false,code:'NO_TRIM',constraint:'identity',reason:'车系目录中没有对应的型号或动力标识'});
  for(const [i,reply] of [null,'宝马GT528','{"原文":"宝马GT528","品牌":"宝马","车系":"宝马GT528"}',
      '{"品牌":"宝马","车系":"GT528"}','{"原文":"GT528","品牌":"宝马","车系":"5系GT(进口) 528i"}'].entries()){
    const room=liveHarness(t,undefined,reply?oldMiss:parse),id=2010+i;
    room.receive(event(text,id));await tick();
    if(reply){
      assert.equal(room.sent.length,1);
      assert.ok(room.sent[0].prompt.includes(text));
      assert.deepEqual([room.requests.length,room.jobs.length,room.played.length,room.issues.length],[0,0,0,0]);
      room.sent[0].finish(reply);await tick();await tick();
    }
    assert.equal(room.sent.length,Number(!!reply));
    assert.equal(room.requests.length,1,JSON.stringify(room.messages));
    const input=room.requests[0];
    assert.deepEqual([input.modelId,input.registration,input.mileage],['27702','2016-01',8]);
    assert.equal(room.cards.length,1);
    assert.equal(room.cards[0].id,id);
    assert.match(room.cards[0].car,/2015款 宝马5系GT.*528i/);
    assert.equal(room.ctx.active(room.cards[0].commentContextRef)?.need,undefined);
    assert.equal(room.issues.length,0);
    assert.ok(!room.messages.some(m=>m.scene==='missing'));
    assert.deepEqual(room.jobs.map(j=>[j.scene,j.gender]),[['quote','male']]);
    assert.match(room.jobs[0].text,/一六年.*宝马5系GT 528.*八万公里/);
    assert.doesNotMatch(room.jobs[0].text,/一五年|补充|评论区/);
    assert.equal(room.played.length,1);
    room.played[0].done();await tick();
    assert.equal(room.jobs.length,1);
  }
});
test('主进程到播报：GT528 等认车再估价，不让旧缺资料回执插队',async t=>{
  for(const [id,text,viaLookup] of [[201,'宝马GT528',false],[202,'深圳13年GT528，11万公里多少钱',true]]){
    const room=liveHarness(t),e=event(text,id);
    room.receive(e);await tick();
    if(viaLookup){
      assert.equal(room.sent.length,1);
      assert.ok(room.sent[0].prompt.includes(text));
      assert.equal(room.messages[0].stage,'豆包识别车型');
      assert.deepEqual([room.requests.length,room.jobs.length,room.played.length,room.issues.length],[0,0,0,0]);
      room.sent[0].finish('{"原文":"GT528","品牌":"宝马","车系":"宝马5系GT（进口） 528i","价格":99,"modelId":"bad"}');
      await tick();
    }
    assert.equal(room.sent.length,Number(viaLookup));
    assert.equal(room.requests.length,1,JSON.stringify(room.messages));
    assert.equal(room.cards.length,1);
    const card=room.cards[0],input=room.requests[0];
    assert.equal(card.id,id);
    assert.match(card.car,/宝马5系GT.*528i/);
    assert.equal(input.modelId,viaLookup?'1535':'1128970');
    if(viaLookup){
      assert.equal(input.registration,'2013-01');assert.equal(input.mileage,11);assert.equal(card.city,'深圳');
      assert.equal(room.ctx.active(card.commentContextRef)?.need,undefined);
    }
    assert.deepEqual([card.low,card.high],[2.4,3.1]);
    assert.equal(room.issues.length,0);assert.ok(!room.messages.some(e=>e.scene==='missing'));
    assert.equal(room.jobs.length,1);assert.equal(room.jobs[0].gender,'male');
    assert.equal(room.played.length,1);assert.equal(room.played[0].tag.scene,'quote');
    assert.doesNotMatch(room.jobs[0].text,/补充|评论区|九十九万|原文|品牌/);
    room.played[0].done();await tick();assert.equal(room.jobs.length,1);
  }
});
test('未写品牌时确实走豆包；用认出的目录车型换瓜子ID，8万公里传80000，价格仅来自瓜子',async t=>{
  const {DataStore}=require('../data-store'),{GuaziService}=require('../guazi-service');
  const store=new DataStore(':memory:');
  t.after(()=>store.db.close());
  const model=db.prepare("SELECT * FROM models WHERE id='27702'").get();
  store.replaceBrands('passenger',[{id:model.brand_id,name:'宝马',initial:'B'}]);
  store.replaceSeries('passenger',model.brand_id,[{id:model.series_id,name:'宝马5系GT(进口)'}]);
  store.replaceModels('passenger',model.brand_id,model.series_id,[{id:model.id,name:model.name,year:model.year,
    minRegistrationYear:model.min_registration_year,maxRegistrationYear:model.max_registration_year,catalogPrice:model.catalog_price}]);
  store.replaceRegions([{id:'20',name:'广东',cities:[{id:'20',name:'广州'}]}]);
  // Offline provider fixture. Include similar families, trims and a
  // different price basis so merely finding any row cannot pass.
  const provider={
    brands:{filterValue:{common:{B:[{id:'1198',name:'宝马'}]}}},
    series:{filterValue:{tagList:[{id:'100',name:'宝马5系'},{id:'161315',name:'宝马5系GT'}]}},
    cities:{common:{G:[{city_id:'81',name:'广州'}]}},
    models:{cheXingList:[{fieldValue:'2015',displayName:'2015款',filterValue:[
      {fieldValue:'701',displayName:'2015款 535i 领先型'},
      {fieldValue:'702',displayName:'2015款 528i 领先型'}]}]},
    quote:{consignPriceBegin:80000,consignPriceEnd:90000,priceBegin:60000,priceEnd:70000}
  };
  const calls=[];
  const guazi=new GuaziService({store,call:async(method,params)=>{
    calls.push({method,params});return {ok:true,data:provider[method]};
  }});
  const room=liveHarness(t,input=>guazi.quote(input));
  room.receive(event('GT528 16年开了8万公里',215));await tick();
  assert.equal(room.sent.length,1);
  assert.deepEqual(calls,[]);assert.deepEqual(room.jobs,[]);
  room.sent[0].finish('宝马GT528');await tick();await tick();
  assert.equal(room.requests.length,1,JSON.stringify(room.log));
  assert.equal(room.requests[0].registration,'2016-01');
  assert.deepEqual(calls.filter(c=>c.method==='quote').map(c=>c.params),[
    {carId:702,roadHaul:80000,cityId:81,tagId:161315}
  ]);
  assert.deepEqual(room.cards.map(c=>[c.id,c.low,c.high]),[[215,6,7]]);
  assert.deepEqual(room.jobs.map(j=>j.scene),['quote']);
  assert.ok(!room.messages.some(e=>e.scene==='missing'));
  assert.equal(room.played.length,1);
});
test('自动回复关闭：已识别车系但本地车款核对失败，只给右侧明确原因，不用旧的缺信息提醒',async t=>{
  const room=liveHarness(t),id=216;
  room.receive(event('GT528 16年开了8万公里',id));await tick();
  room.sent[0].finish('{"原文":"GT528","品牌":"宝马","车系":"宝马5系GT 528Li"}');await tick();
  assert.equal(room.requests.length,0);assert.equal(room.jobs.length,0);
  assert.ok(!room.messages.some(e=>e.scene==='missing'));
  const last=room.messages.at(-1);
  assert.equal(last.stage,'估价失败');assert.equal(last.reason,'MODEL_REMATCH_FAILED');
  const ViewerProgress=require('../app/viewer-progress');
  let state;
  const progress=new ViewerProgress(v=>state=v,()=>{});
  progress.change({id,stage:'收到留言'});progress.change(last);
  assert.match(state.issue,/已认出车系.*未送估价/);
  assert.doesNotMatch(state.issue,/平台没返回|补充/);
});
test('主进程：豆包未连接、认车初始化失败、超时或格式错误都不是缺资料；普通车仍照报',async t=>{
  for(const mode of ['offline','unavailable','timeout','invalid']){
    const room=liveHarness(t,undefined,parse,mode);
    room.receive(event('GT528 16年开了8万公里',222));await tick();
    if(mode==='timeout'||mode==='invalid'){
      assert.equal(room.sent.length,1);
      assert.equal(room.jobs.length,0);
      if(mode==='timeout')room.sent[0].fail('TIMEOUT');
      else room.sent[0].finish('识别服务异常，请稍后再试。');
      await tick();await tick();
    }else assert.equal(room.sent.length,0);
    assert.ok(!room.messages.some(e=>e.scene==='missing'),mode);
    assert.equal(room.messages.at(-1).stage,'估价失败',mode);
    assert.deepEqual([room.jobs.length,room.played.length,room.requests.length],[0,0,0],mode);
    room.receive(event('宝马GT528 16年开了8万公里',223,'u2'));await tick();await tick();
    assert.deepEqual(room.jobs.map(j=>j.scene),['quote'],mode);
    assert.equal(room.cards.length,1);
  }
});
test('主进程：观众在识别返回前重复原话，不抢播，不重复查，不重复上卡',async t=>{
  const room=liveHarness(t),text='GT528 16年开了8万公里';
  room.receive(event(text,224));await tick();
  room.receive(event(text,225));await tick();
  assert.deepEqual([room.sent.length,room.jobs.length,room.played.length,room.requests.length],[1,0,0,0]);
  room.sent[0].finish('宝马GT528');await tick();await tick();
  assert.equal(room.sent.length,1);
  assert.equal(room.requests.length,1);
  assert.equal(room.cards.length,1);
  assert.deepEqual(room.jobs.map(j=>j.scene),['quote']);
  assert.ok(!room.messages.some(e=>e.scene==='missing'));
});
test('自动回复关闭：缺车型、平台未出价只在右侧显示原因，豆包答空也不向观众追问',async t=>{
  for(const [id,text,need] of [[203,'16年，手动挡，1.6排量，十万公里：多少钱能买',true],
    [204,'15年宝马GT528，12万公里多少钱',false]]){
    const room=liveHarness(t,()=>({ok:false,code:'NO_MODEL'}));
    room.receive(event(text,id));await tick();
    assert.equal(room.sent.length,1);assert.equal(room.jobs.length,0);
    room.sent[0].finish('{}');await tick();
    assert.equal(room.sent.length,1);assert.equal(room.requests.length,need?0:1);
    assert.equal(room.jobs.length,0);assert.equal(room.played.length,0);
    assert.ok(!room.messages.some(e=>e.scene==='missing'));
    const last=room.messages.at(-1);
    assert.equal(last.stage,need?'未入队':'估价失败');assert.ok(last.reason);
    if(need)assert.equal(room.issues.length,1);
  }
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
test('旧版缺资料事件：没有提醒录音也不点名、不合成、不记录为已答',async()=>{
  for(const code of ['NO_SERIES','NO_YEAR_MATCH','NO_TRIM']){
    const {p,played,jobs,answers}=player();let calls=0;
    p.setReplyHandler(async()=>{calls++});
    p.cue('missing','room',{id:15,name:'🍀小林看车123',viewer:'u1',ref:{topic:3},code,clarify:true});
    await tick();
    assert.equal(calls,0);assert.equal(jobs.length,0);assert.equal(played.length,0);
    assert.equal(p.commentQueue.length,0);assert.equal(answers.length,0);p.stop();
  }
});
test('同一人主动补车型，合并之前的年份里程；其他观众或间隔 15 条后不借用',()=>{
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
test('识别期间、上卡后、确实未识别时，旧版迟到的补资料提示均不播',async()=>{
 const {p,jobs}=player();
 for(const id of [3101,3102]){
  const data={id,name:'小陈',code:'NO_SERIES',clarify:true};
  p.cue('quoteState','room',{id,stage:'豆包识别车型'});
  p.cue('missing','room',data);await tick();assert.equal(jobs.length,0);
  if(id===3101){
   p.cue('admitted','room',{id,viewer:''});p.cue('missing','room',data);
   p.cue('missing','room',{...data,lookupUnresolved:true});
   await tick();assert.equal(jobs.length,0);
  }else{
   p.cue('missing','room',{...data,lookupUnresolved:true});await tick();assert.equal(jobs.length,0);
   p.cue('missing','room',{...data,lookupUnresolved:true});await tick();assert.equal(jobs.length,0);
  }
 }
});
test('超时、排队失败、识别后入队失败都不是缺少车型',async()=>{
 for(const code of ['BUSY','TIMEOUT','MODEL_INVALID_REPLY','FULL']){
  const {ctx,receive}=session(),e=event(mazda),r=receive(e);
  const rec=recovery(ctx,async()=>code==='FULL'?{ok:true,hint}:{ok:false,code});
  const result=await rec.resolve(e,r,()=>({ok:false,code}));
  assert.equal(result.technicalFailure,true);assert.equal(result.code,code);
 }
});
test('豆包漏回原文时只匹配留言中有的车系，核实目录后入队',async()=>{
 const e=event('2020年东风风光580自动挡4万多公里有交强险2.7万能买吗');
 const raw='{"品牌":"东风风光","车系":"风光580"}';
 assert.equal(readHint(raw,'20年自动挡'),null);
 const {ctx,receive}=session(),r=receive(e),rec=recovery(ctx,async()=>({ok:true,hint:readHint(raw,e.text)}));
 let job;const result=await rec.resolve(e,r,j=>{job=j;return {ok:true}});
 assert.equal(result.ok,true);assert.equal(job.seriesName,'风光580');assert.ok(job.input.modelId);
});

const splitMake='特斯拉23款标续Y24年1月上牌5.8万整公里0出险两件局补左前门右后门都是局部补漆电池96双SS';
const legacyY={原文:'特斯拉 Y',品牌:'特斯拉',车系:'Model Y'};
const detailsY={...legacyY,原文:'Y',年款:'23款',上牌年月:'24年1月上牌',里程:'5.8万整公里',配置:['标续']};
test('整条实况：车名不连续、Y紧挨登记年份，旧回复和结构化回复都只取一次平台价再上卡播报',async t=>{
  // Also exercise the actual structured answer: the provider joined the
  // trim to the badge, removed “整” from distance and returned battery info.
  const liveReply={原文:'标续Y',品牌:'特斯拉',车系:'Model Y',年款:'23款',上牌年月:'24年1月',
    里程:'5.8万公里',配置:['标续','电池96','双SS']};
  for(const [i,reply] of [legacyY,liveReply,detailsY,{...detailsY,品牌:undefined},{...detailsY,原文:'特斯拉23款标续Y'},
    {...detailsY,原文:'Model Y'}, {...detailsY,原文:undefined}, {...legacyY,车系:'ModelY'},
    {品牌:'特斯拉',车系:'ModelY'}, {车系:'Model Y'}, {...liveReply,车系:'Y'}].entries()){
    const room=liveHarness(t),id=4200+i;
    room.receive(event(splitMake,id));await tick();
    assert.equal(room.sent.length,1);
    assert.ok(room.sent[0].prompt.includes(splitMake));
    assert.deepEqual([room.jobs.length,room.requests.length,room.cards.length],[0,0,0]);
    room.sent[0].finish(JSON.stringify(reply));await tick();await tick();
    assert.equal(room.requests.length,1,JSON.stringify({reply,log:room.log}));
    const {modelId,registration,mileage,provinceId,cityId}=room.requests[0];
    assert.deepEqual({modelId,registration,mileage,provinceId,cityId},
      {modelId:'1870950',registration:'2024-01',mileage:5.8,provinceId:'20',cityId:'20'});
    assert.equal(room.requests[0].requiredModelYear,2023);
    assert.equal(room.cards.length,1);
    assert.match(room.cards[0].car,/2023款 Model Y 后轮驱动/);
    assert.equal(room.cards[0].id,id);
    assert.deepEqual([room.cards[0].low,room.cards[0].high],[2.4,3.1]);
    assert.deepEqual(room.jobs.map(j=>[j.scene,j.gender]),[['quote','male']]);
    assert.equal(room.played.length,1);
    assert.doesNotMatch(room.jobs[0].text,/补充|评论区|车系|什么车/);
    assert.equal(room.issues.length,0);
    room.played[0].done();await tick();
    assert.equal(room.sent.length,1);assert.equal(room.jobs.length,1);
    assert.ok(!room.messages.some(m=>m.scene==='missing'));
  }
});
test('结构化提取：识别请求单独询问估价要素，按原文补录紧写的登记和表显，接口编号只来自本地',async t=>{
  const text='深圳 特斯拉23款长续Y，24.03上牌，表显58000，卖多少';
  const room=liveHarness(t,undefined,()=>({ok:false,code:'NO_SERIES'}));
  room.receive(event(text,4300));await tick();
  assert.equal(room.sent.length,1);
  for(const field of ['品牌','车系','年款','上牌年月','里程','省份','城市','配置'])assert.ok(room.sent[0].prompt.includes(field),field);
  assert.doesNotMatch(room.sent[0].prompt,/小林|用户ID|播报：/);
  room.sent[0].finish(JSON.stringify({...legacyY,原文:'Y',年款:'23款',上牌年月:'24.03上牌',里程:'表显58000',
    配置:['长续'],城市:'深圳',modelId:'999',cityId:'9',provinceId:'7',价格:12}));
  await tick();await tick();
  assert.equal(room.requests.length,1,JSON.stringify(room.messages));
  const {modelId,registration,mileage,provinceId,cityId}=room.requests[0];
  assert.deepEqual({modelId,registration,mileage,provinceId,cityId},
    {modelId:'1870951',registration:'2024-03',mileage:5.8,provinceId:'20',cityId:'50'});
  assert.match(room.cards[0].car,/长续航/);assert.equal(room.cards[0].city,'深圳');
  assert.deepEqual([room.cards[0].low,room.cards[0].high],[2.4,3.1]);
  assert.equal(room.played.length,1);room.played[0].done();
});
test('只用有原文依据的字段，缺项沿用本地规则；其他品牌同样支持拆开的车名和上牌时间',()=>{
  const repair=(text,response)=>match(event(text),readHint(JSON.stringify(response),text),{code:'NO_SERIES'})?.job;
  const tesla=repair(splitMake,{...legacyY,年款:'2025款',上牌年月:'2026年5月',里程:'9.6万公里',城市:'深圳',配置:['高性能全轮驱动版']});
  assert.deepEqual(tesla.input,{modelId:'1870950',registration:'2024-01',mileage:5.8,provinceId:'20',cityId:'20'});
  assert.deepEqual(tesla.spokenDetails,{year:2024,mileage:5.8});
  const sparse=repair('特斯拉23款标续Y',{...legacyY,城市:'成都',里程:'2万公里',上牌年月:'2024年3月'});
  assert.equal(sparse.input.registration,'2023-01');assert.equal(sparse.input.mileage,10);
  assert.equal(sparse.spokenDetails,undefined);assert.equal(sparse.city,'广州');
  const audi=repair('佛山 奥迪 17款 A4L 18年3月上牌 行驶了十二万公里',
    {原文:'奥迪A4L',品牌:'奥迪',车系:'A4L',年款:'17款'});
  assert.match(audi.car,/2017款.*A4L/);assert.equal(audi.city,'佛山');
  assert.equal(audi.input.mileage,12);assert.equal(audi.input.registration,'2018-03');
  for(const [text,response] of [
    ['特斯拉23款标续24年1月上牌5.8万公里',legacyY],
    ['特斯拉23款标续YP，24年1月上牌5.8万公里',legacyY],
    ['特斯拉23款标续Y，24年1月上牌5.8万公里',{...legacyY,原文:'Y',车系:'Model X'}],
    [splitMake,{...legacyY,原文:'标续Y',车系:'Model X'}],
    [splitMake,{...legacyY,原文:'标续Y',车系:'Model 3'}],
    ['特斯拉标续3，24年1月上牌5.8万公里',{...legacyY,原文:'标续3'}],
    ['特斯拉是别人的车，我去Y公司，24年上牌',legacyY],
    ['特斯拉Y，24年1月上牌5.8万公里',{...legacyY,车系:'Model X'}],
    ['特斯拉23款标续Y，24年1月上牌5.8万公里',{...legacyY,车系:'Model Y L'}],
    ['23款标续Y24年1月上牌5.8万公里',detailsY],
    ['特斯拉23款标续 24年1月上牌5.8万公里',{...legacyY,原文:'标续'}],
    ['特斯拉23款标续3万公里',{原文:'3',品牌:'特斯拉',车系:'Model 3'}]
  ])assert.equal(repair(text,response),undefined,text+JSON.stringify(response));
});


test('拆开的车名：年款数字不是车名，标准续航不套长续航；识别到车辆所在城市而非观众住址',()=>{
  const repair=(text,response)=>match(event(text),readHint(JSON.stringify(response),text),{code:'NO_SERIES'})?.job;
  for(const [badge,detail,modelId] of [['Y','标续','1870950'],['Y','标准续航','1870950'],
    ['Y','长续航','1870951'],['3','标续','1867089']]){
    const text='我人在广州，车在深圳，特斯拉23款'+detail+badge+'，24年3月上牌，跑了5.8万整公里';
    const fields={...detailsY,车系:'Model '+badge,原文:badge,配置:[detail],城市:'深圳',上牌年月:'24年3月'};
    const job=repair(text,fields);
    assert.equal(job?.input.modelId,modelId,text);
    assert.equal(job.input.registration,'2024-03');
    assert.equal(job.input.mileage,5.8);assert.equal(job.input.cityId,'50');assert.equal(job.city,'深圳');
    assert.equal(repair(text,{...fields,城市:'广州'})?.input.cityId,'50');
  }
  for(const [text,source] of [['特斯拉23款标续，24年3月上牌','3'],['特斯拉23款标续，开了3万公里','3'],
    ['特斯拉23款标续，3月上牌','3'],['特斯拉23款标续，卖家要3万元','3'],['特斯拉23款标续3.8万公里','3']]){
    assert.equal(repair(text,{品牌:'特斯拉',车系:'Model 3',原文:source}),undefined,text);
  }
});
test('明确的纯电续航和行驶里程要分开，只有价格时不当作里程',()=>{
  const repair=text=>match(event(text),readHint(JSON.stringify({...detailsY,里程:'5.8万公里'}),text),{code:'NO_SERIES'})?.job;
  const prefix='特斯拉23款标续Y24年1月上牌，';
  for(const suffix of ['115公里电，跑了5.8万公里','续航550公里，5.8万公里','表显5.8万公里，价格8万']){
    assert.equal(repair(prefix+suffix)?.input.mileage,5.8,suffix);
  }
  const noMileage=repair(prefix+'卖家要价5.8万元');
  assert.equal(noMileage.input.mileage,10);assert.equal(noMileage.spokenDetails?.mileage,undefined);
});


test('本地反查只撞上配置、车型或年款却不对时，不把错车先报出去',async t=>{
  for(const [id,trim,alias,sku] of [[4320,'长续航','Y','1870951'],[4321,'标续','3','1867089']]){
    const text='特斯拉23款'+trim+alias+'，24年1月上牌5.8万公里';
    const room=liveHarness(t);
    room.receive(event(text,id));await tick();
    if(room.sent.length){
      assert.deepEqual([room.requests.length,room.jobs.length,room.cards.length],[0,0,0]);
      room.sent[0].finish(JSON.stringify({...detailsY,车系:'Model '+alias,原文:trim+alias,配置:[trim]}));
      await tick();await tick();
    }
    assert.ok(room.sent.length<=1);
    assert.equal(room.requests.length,1,JSON.stringify(room.log));
    assert.equal(room.requests[0].modelId,sku);
    assert.equal(room.requests[0].registration,'2024-01');
    assert.equal(room.jobs.length,1);assert.equal(room.jobs[0].scene,'quote');
    assert.equal(room.cards.length,1);assert.equal(room.played.length,1);room.played[0].done();
  }
  const bmw=parse(event('宝马16年GT528 15万公里'));
  assert.equal(bmw.job?.input.modelId,'27702');assert.equal(bmw.job.input.registration,'2016-01');
  const registrationOnly=parse(event('特斯拉长续航Y 24年1月上牌5.8万整公里'));
  assert.ok(!registrationOnly.ok||registrationOnly.job.seriesName==='Model Y');
  const plain='标续3 24年1月上牌5.8万整公里';
  assert.match(parse(event('特斯拉'+plain)).job?.car,/2024款 Model 3 后轮驱动版/);
  // The legacy parser can still show the imported family. Its last
  // registration bound is 2023; don't use it to live-price a 2024 plate.
  assert.match(makeParser(db)(event('特斯拉进口'+plain)).job?.car,/Model 3\(进口\)/);
  assert.ok(!parse(event('特斯拉进口'+plain)).job);
  assert.match(parse(event('特斯拉进口'+plain.replace('24年','19年'))).job?.car,/Model 3\(进口\)/);
  assert.match(parse(event('特斯拉标续3 18年上牌')).job?.car,/Model 3\(进口\)/);
});
test('自动回复关闭：资料未确认显示未入队的具体原因，同一人后来主动补齐仍能上卡一次',async t=>{
  const room=liveHarness(t),id=4500;
  room.receive(event('16年，手动挡，1.6排量，十万公里：多少钱能买',id));await tick();
  assert.equal(room.sent.length,1);room.sent[0].finish('{}');await tick();
  assert.equal(room.jobs.length,0);assert.equal(room.requests.length,0);
  assert.equal(room.messages.at(-1).stage,'未入队');
  const ViewerProgress=require('../app/viewer-progress');let state;
  const progress=new ViewerProgress(v=>state=v,()=>{});
  progress.change({id,stage:'收到留言'});progress.change(room.messages.at(-1));
  assert.match(state.issue,/车系未确认/);assert.doesNotMatch(state.issue,/补充|追问|平台没返回/);
  room.receive(event('大众朗逸',id+1));await tick();await tick();
  assert.equal(room.requests.length,1,JSON.stringify(room.log));
  assert.equal(room.requests[0].registration,'2016-01');
  assert.equal(room.cards.length,1);assert.match(room.cards[0].car,/朗逸.*1.6.*手动/);
  assert.equal(room.sent.length,1);assert.deepEqual(room.jobs.map(x=>x.scene),['quote']);
  assert.ok(!room.messages.some(e=>e.scene==='missing'));
  assert.equal(room.played.length,1);room.played[0].done();
});

test('认车和估价：跨品牌车名中夹着年款、排量、挡位等，确认的字段不能被改名吞掉',()=>{
  const cases=[
    ['奥迪17款2.0T A4L18年3月上牌表显86500佛山','奥迪','A4L','奥迪A4L',/2017款.*A4L/,'2018-03',8.65],
    ['大众19款1.4T朗逸20年7月上牌，里程62000','大众','朗逸','大众朗逸',/2019款.*朗逸.*280TSI/,'2020-07',6.2],
    ['本田18款自动飞度19年3月上牌跑6.8万整公里','本田','飞度','本田飞度',/2018款.*飞度.*CVT/,'2019-03',6.8],
    ['东风风光20款自动580，20年12月上牌，7万公里','东风风光','风光580','东风风光580',/2020款.*580.*CVT/,'2020-12',7],
    ['宝马16年GT528，深圳，表显97500','宝马','5系GT','宝马GT528',/5系GT.*528i/,'2016-01',9.75],
    ['城市深圳，18款丰田凯美瑞，20.03上牌，跑了48,600，收4万吗','丰田','凯美瑞','丰田凯美瑞',/2018款.*凯美瑞/,'2020-03',4.86],
    ['丰田13款两驱手动小书包，13年6月登记，跑了8万公里','丰田','RAV4荣放','小书包',/2013款.*荣放.*手动两驱/,'2013-06',8],
  ];
  for(const [text,brand,series,source,car,registration,mileage] of cases){
    for(const fields of [{},{里程:mileage+'万公里',上牌年月:registration.replace('-','年')+'月',城市:'北京'}]){
      const reply=readHint(JSON.stringify({品牌:brand,车系:series,原文:source,...fields}),text);
      const job=match(event(text),reply,{code:'NO_SERIES'})?.job;
      assert.match(job?.car,car,text);
      assert.equal(job.input.registration,registration,text);
      assert.equal(job.input.mileage,mileage,text);
      assert.notEqual(job.city,'北京');
    }
  }
});

test('认车：配置和金额本身不是车名，不能凭豆包补出的车系给人报价',()=>{
  for(const source of ['豪华版','1.6排量','自动挡','顶配','全轮驱动版','原版原漆','六万公里','标续','7.2万','二手车']){
    const text='16年，'+source+'，卖多少钱';
    const reply=readHint(JSON.stringify({原文:source,品牌:'大众',车系:'朗逸',配置:[source]}),text);
    assert.equal(match(event(text),reply,{code:'NO_SERIES'})?.job,undefined,text);
  }
});
test('认车：锁到目录后不再由其他车系、进口同名款或配置反查抢走已确认的车型',()=>{
  const cases=[
    ['18 年X 5、3.0T.中东，24万公里，','宝马','宝马X5','X 5',/2018款.*X5\(进口\).*3\.0T.*中东/,'2018-01',24],
    ['21年上牌宝马minicountryman1.5 9万多公里 全原','MINI','MINI COUNTRYMAN','宝马minicountryman',/2021款.*COUNTRYMAN.*1\.5T/,'2021-01',9],
    ['丰田RAV4 手动13年6月两驱的，跑了8万公里','丰田','RAV4','RAV4',/2013款.*荣放.*手动两驱/,'2013-06',8],
    ['23年埃安y puls 24年3月上牌，跑了58000','广汽埃安','AION Y','埃安y puls',/2023款 AION Y Plus/,'2024-03',5.8],
  ];
  for(const [text,brand,series,source,car,registration,mileage] of cases){
    const reply=readHint(JSON.stringify({品牌:brand,车系:series,原文:source}),text);
    const job=match(event(text),reply,{code:'NO_SERIES'})?.job;
    assert.match(job?.car,car,text);
    assert.equal(job.input.registration,registration,text);assert.equal(job.input.mileage,mileage,text);
  }
});

test('认车：不能用识别结果绕过多车比较，把其中一辆送去报价',()=>{
  for(const [text,brand,series] of [
    ['18年大众朗逸和速腾，谁更耐用','大众','朗逸'],
    ['23款特斯拉Model 3 和 Model Y 怎么选？','特斯拉','Model Y'],
    ['2020年本田雅阁跑了7万公里，和凯美瑞比哪个好','本田','雅阁']
  ]){
    const e=event(text),h={source:series,brand,series};
    assert.equal(match(e,h,{code:'NO_SERIES'})?.job,undefined,text);
    assert.equal(match({...e,intent:{vehicleComparison:true}},h,{code:'NO_SERIES'}),null);
  }
});

test('动力标识按品牌、车系、年款核对；明确的续航、里程、版本各自独立，互相冲突不猜',()=>{
  for(const [text,car,reg,km] of [
    ['吉利银河l7，25年8月的1.5自吸，115公里电，跑了2.3万公里',/2025款 银河L7 EM-i 115km/,'2025-08',2.3],
    ['22年8月宝马x5 2.0低配 11万公里 原版原漆',/2022款 宝马X5 .*30Li/,'2022-08',11],
    ['22年8月宝马X5 3.0T 6万公里',/2022款 宝马X5 .*40Li/,'2022-08',6],
    ['22年1.5t缤智，低配，多少钱',/缤智 220 TURBO/,'2022-01',10],
    ['19款混动尊享奥德赛8万公里',/2019款 奥德赛 2\.0L 锐·尊享/,'2019-01',8],
    ['24年宋PLUS.混动110冠军版5.8万公里',/冠军版 DM-i 110KM/,'2024-01',5.8]
  ]){
    const j=parse(event(text)).job;
    assert.match(j?.car,car,text);
    assert.equal(j.input.registration,reg);
    assert.equal(j.input.mileage,km);
  }
  for(const [text,brand,series,source] of [
    ['24年宋PLUS.混动112冠军版5.8万公里','比亚迪','宋PLUS新能源','宋PLUS'],
    ['24年宋PLUS混动续航112公里冠军版5.8万公里','比亚迪','宋PLUS新能源','宋PLUS'],
    ['特斯拉23款标续Y，长续航，跑了4万公里','特斯拉','Model Y','Y'],
    ['18年凯美瑞，2.3，六万公里','丰田','凯美瑞','凯美瑞'],
    ['21款比亚迪宋PLUS燃油版，2.0T大概收多少钱','比亚迪','宋PLUS','宋PLUS'],
  ]){
    const e=event(text);
    assert.equal(parse(e).ok,false,text);
    assert.equal(match(e,{brand,series,source},{code:'NO_TRIM'})?.job,undefined,text);
  }
});

test('豆包把年款或配置一并摘进原文时，只替换目录认得的车名，保留同一段里的其他字段',()=>{
  const miss={code:'NO_SERIES'};
  for(const [text,brand,series,spans,car,reg,km] of [
    ['奥迪17款2.0T A4L18年3月上牌表显86500佛山','奥迪','A4L',['奥迪17款2.0T A4L','2.0T A4L'],/2017款 奥迪A4L/,'2018-03',8.65],
    ['宝马16年GT528，深圳，表显97500','宝马','5系GT',['宝马16年GT528','16年GT528'],/5系GT.*528i/,'2016-01',9.75],
    ['本田18款自动飞度19年3月上牌跑6.8万整公里','本田','飞度',['18款自动飞度','本田18款自动飞度'],/2018款 飞度.*CVT/,'2019-03',6.8],
    ['广汽丰田18款2.0凯美瑞，跑了8万公里','广汽丰田','凯美瑞',['丰田凯美瑞','广汽丰田18款2.0凯美瑞'],/2018款 凯美瑞 2.0/,'2018-01',8],
    ['大众19款1.4T朗逸20年7月上牌，里程62000','大众','朗逸',['大众19款1.4T朗逸','1.4T朗逸'],/2019款 朗逸.*280TSI/,'2020-07',6.2]
  ])for(const source of spans){
    const h=readHint(JSON.stringify({原文:source,品牌:brand,车系:series}),text);
    const j=match(event(text),h,miss)?.job;
    assert.match(j?.car,car,source);assert.equal(j.input.registration,reg);assert.equal(j.input.mileage,km);
  }
  for(const source of ['本田18款自动思域','自动','18款自动','本田']) {
    const e=event('本田18款自动飞度19年3月上牌跑6.8万整公里');
    assert.equal(match(e,{brand:'本田',series:'飞度',source},miss)?.job,undefined);
  }
});

test('豆包给的是完整目录名时，保留其中的点号、空格、连字符和动力字母，不把它们当第二辆车或排量',()=>{
  for(const [name,brand,year] of [
    ['ID.4 X','大众',2023],['ID.4 CROZZ','大众',2024],['荣威eRX5 PHEV','荣威',2023],
    ['捷途X70 C-DM','捷途汽车',2024],['宝马X1 M35Li','宝马',2024],['奥迪Q6L e-tron','奥迪',2026],
  ]){
    const text=year+'款'+(name.startsWith(brand)?'':brand)+name+' 走了7万公里';
    const e=event(text);
    const r=match(e,{brand,series:name,source:name},{code:'NO_SERIES'});
    assert.equal(r?.job?.seriesName,name,text);
    assert.equal(r.job.input.registration,year+'-01');
    assert.equal(r.job.input.mileage,7);
    assert.ok(r.job.car.startsWith(year+'款'));
  }
});

test('别名、车系和车款分层匹配：不能把实车的 R、宗师、GTI 版当作车名的一部分吃掉',()=>{
  for(const [text,source,brand,series,expected,reg,km] of [
    ['高R7代半。2.0t四驱.蓝表底。70000km全程4s店原版原漆。一七的','高R','大众','高尔夫R',/2017款 高尔夫\(进口\) R 2.0TSI/,'2017-01',7],
    ['17年高R，七万公里','高R','大众','高尔夫(进口)',/2017款 高尔夫\(进口\) R 2.0TSI/,'2017-01',7],
    ['17年高尔夫GTI，跑了8万公里','高尔夫GTI','大众','高尔夫GTI',/高尔夫.*GTI/,'2017-01',8],
    ['23年传祺宗师高配，5万公里','传祺宗师','广汽传祺','传祺M8',/传祺M8.*宗师/,'2023-01',5],
    ['23年传祺宗师高配，5万公里','传祺宗师','广汽传祺','广汽传祺传祺M8',/传祺M8.*宗师/,'2023-01',5],
    ['你好丰田13款小书包2驱手动挡多钱','小书包','丰田','RAV4',/2013款 RAV4荣放.*手动两驱/,'2013-01',10],
    ['你好丰田13款小书包2驱手动挡多钱','丰田','丰田','RAV4荣放',/2013款 RAV4荣放.*手动两驱/,'2013-01',10],
  ]){
    const reply=readHint(JSON.stringify({原文:source,品牌:brand,车系:series}),text);
    const j=match(event(text),reply,{code:'NO_SERIES'})?.job;
    assert.match(j?.car,expected,series+' '+text);
    assert.equal(j.input.registration,reg);assert.equal(j.input.mileage,km);
  }
});

test('目录命中仍核实原文，禁止无车型、跨车型、跨动力和按错误年款出价',()=>{
  for(const [text,source,brand,series] of [
    ['丰田13款2驱手动挡多钱','丰田','丰田','RAV4荣放'],
    ['丰田13款车况好2驱手动，多少钱','丰田','丰田','凯美瑞'],
    ['18年大众宝来自动4万公里','宝来','大众','朗逸'],
    ['23款大众ID.4 CROZZ 7万公里','ID.4 CROZZ','大众','ID.4 X'],
    ['23款大众ID.4 X 7万公里','ID.4 X','大众','ID.4 CROZZ'],
    ['24款大众ID.4 X 跟宋PLUS对比','ID.4 X','大众','ID.4 X'],
    ['18年凯美瑞，2.3，六万公里','凯美瑞','丰田','凯美瑞'],
    ['2024款马自达3，10000公里，2.0次顶值多少钱？','马自达3','马自达','马自达3 昂克赛拉'],
    ['20年高尔夫R-Line','高尔夫R-Line','大众','高尔夫R'],
    ['17年高R，七万公里','高R','大众','高尔夫GTI'],
  ]){
    const h=readHint(JSON.stringify({原文:source,品牌:brand,车系:series}),text);
    const e=event(text);
    assert.equal(match(e,h,{code:'NO_SERIES'})?.job,undefined,text+' '+series);
  }
});


test('真实留言的冲突只显示在右侧：平台目录复查期间不播补信息，复查无结果也不上卡',async t=>{
  const {LiveCatalogLookup}=require('../app/live-catalog-lookup');
  const {DataStore}=require('../data-store');
  const ViewerProgress=require('../app/viewer-progress');
  const store=Object.assign(Object.create(DataStore.prototype),{db,addCatalogFamily:()=>0});
  for(const [text,source,brand,series,detail] of [
    ['高R7代半。2.0t四驱.手动.蓝表底。70000km全程4s店原版原漆。一七的','高R','大众','高尔夫R',/高尔夫.*手动挡/],
    ['18年凯美瑞，2.3，六万公里','凯美瑞','丰田','凯美瑞',/凯美瑞.*2018.*2\.3.*2\.0、2\.5/],
    ['26款2.0四驱大狗','大狗','哈弗','哈弗大狗',/哈弗大狗.*2026款.*2\.0.*未核实到四驱/],
    ['2013年捷达vs5 12月费2万公里','捷达vs5','捷达','捷达VS5',/捷达VS5.*2013年上牌/],
    ['18年，3.0T奥迪Q5，','奥迪Q5','奥迪','奥迪Q5',/奥迪Q5.*2018年.*3\.0/],
    ['18款330 2.0T 9万公里途观没剐蹭','途观','大众','途观L',/途观L.*2018款.*未能核实排量2\.0/],
    ['2024款马自达3，10000公里，2.0次顶值多少钱？','马自达3','马自达','马自达3 昂克赛拉',/未找到2024款.*2023款可在2024年上牌/],
    ['2024款马自达3 昂克赛拉2.0质雅版','马自达3 昂克赛拉','马自达','昂克赛拉',/未找到2024款.*未替换/],
    ['21款比亚迪宋PLUS燃油版，2.0T大概收多少钱','比亚迪宋PLUS','比亚迪','宋PLUS',/宋PLUS.*2021款/],
    ['24年宋PLUS.混动112冠军版5.8万公里','宋PLUS','比亚迪','宋PLUS新能源',/冠军版.*112公里/]
  ]){
    let finish;
    const catalog=new LiveCatalogLookup({store,dropdown:{
      series:(c,b)=>store.getSeries(c,b),
      models:async(c,b,s)=>{
        if(!finish)await new Promise(done=>{finish=done});
        return db.prepare('SELECT * FROM models WHERE category=? AND brand_id=? AND series_id=?').all(c,b,s);
      }
    }});
    const room=liveHarness(t,undefined,parse,'connected',{catalog});
    room.receive(event(text,835));await tick();
    assert.equal(room.sent.length,1,text);
    room.sent[0].finish(JSON.stringify({原文:source,品牌:brand,车系:series}));await tick();
    assert.equal(room.messages.at(-1)?.stage,'平台复查车型',text);
    assert.equal(room.jobs.length+room.requests.length,0);
    assert.ok(finish,text);finish();await tick();await tick();
    assert.equal(room.requests.length+room.cards.length+room.jobs.length+room.played.length,0);
    assert.equal(room.sent.length,1);
    assert.ok(room.messages.every(m=>m.scene!=='missing'));
    let view;
    const progress=new ViewerProgress(v=>view=v,()=>{});
    progress.change({id:835,stage:'收到留言'});
    for(const m of room.messages)if(m.scene==='quoteState')progress.change(m);
    assert.match(view.issue,detail,text+' '+view.issue);
    assert.doesNotMatch(view.issue,/请|补充|缺少|重新发送/);
  }
});

test('年份和款不同：同一段描述写上牌年时，保留真实上牌日期而非停产的同名老款',()=>{
  const e=event('2024年马自达3，10000公里，2.0次顶值多少钱？');
  const local=parse(e);
  for(const series of ['马自达3','马自达3 昂克赛拉']){
    const j=local.job||match(e,{source:'马自达3',brand:'马自达',series},local)?.job;
    assert.match(j?.car,/2023款.*昂克赛拉.*2\.0L/);
    assert.equal(j.input.registration,'2024-01');assert.equal(j.input.mileage,1);
    assert.equal(j.requiredModelYear,undefined);
  }
});
test('单字车系要有品牌和边界；厂商前缀、名称内的“年”本身不等于年份字段',()=>{
  for(const [text,source,brand,series,expected] of [
    ['21款比亚迪宋，7万公里','宋','比亚迪','宋',/2021款 宋 /],
    ['2014年福特嘉年华，7万公里','嘉年华','福特','嘉年华',/嘉年华/],
    ['2021款北京现代ix35，8万公里','北京现代ix35','现代','北京现代ix35',/北京现代ix35/],
    ['2022款广汽丰田bZ4X 8万公里','广汽丰田bZ4X','丰田','广汽丰田bZ4X',/广汽丰田bZ4X/]
  ]){
    assert.match(match(event(text),{source,brand,series},{code:'NO_SERIES'})?.job?.car,expected,text);
  }
  for(const text of ['21款比亚迪宋PLUS，7万公里','宋先生报价7万','21款比亚迪宋先生，7万公里','21款宋，7万公里']){
    const check={};
    assert.equal(match(event(text),{source:'宋',brand:'比亚迪',series:'宋'},{code:'NO_SERIES'},check)?.job,undefined,text);
    assert.equal(check.lookup,undefined);
  }
});

test('豆包把原文填成品牌或标准名，仍需从留言找回唯一的真实字母或尾标',()=>{
  for(const [text,make,name,spans,sku] of [
    ['宝马GT528 16年开了8万公里','宝马','5系GT',['宝马5系GT','宝马'],'27702'],
    [splitMake,'特斯拉','Model Y',['特斯拉','特斯拉 Model Y'],'1870950']
  ])for(const source of spans){
    const h=readHint(JSON.stringify({原文:source,品牌:make,车系:name}),text);
    assert.equal(match(event(text),h,{code:'NO_SERIES'})?.job?.input.modelId,sku);
  }
  for(const text of ['宝马GT 16年开了8万公里','宝马3系GT 16年开了8万公里','宝马GT 528公里']){
    const h=readHint('{"原文":"宝马5系GT","品牌":"宝马","车系":"5系GT"}',text);
    assert.equal(match(event(text),h,{code:'NO_SERIES'})?.job,undefined,text);
  }
});

test('车系正名优先于其他车系别名；独立版本词、装备包、续航配置和多词车名不串款',()=>{
  for(const [text,source,brand,series,expected] of [
    ['2012款哈弗派 跑了7万公里','哈弗派','哈弗','哈弗派',/2012款 哈弗派 /],
    ['2017年高尔夫R 7万公里','高尔夫R','大众','高尔夫',/高尔夫\(进口\) R /],
    ['2017年高尔夫R-Line 7万公里','高尔夫R-Line','大众','高尔夫',/高尔夫 .*R-Line/],
    ['2017年高尔夫 R Line 7万公里','高尔夫 R','大众','高尔夫',/高尔夫 .*R-Line/],
    ['25年上牌 24款埃安霸王龙 520智豪版，8万公里','埃安霸王龙','埃安','AION V',/2024款.*霸王龙 520 智豪版/],
    ['2023款五菱Air ev晴空，3万公里','五菱Air ev晴空','五菱','五菱Air ev晴空',/五菱Air ev晴空/]
  ]){
    const e=event(text),first=parse(e),h=readHint(JSON.stringify({原文:source,品牌:brand,车系:series}),text);
    if(first.ok)assert.match(first.job.car,expected,text);
    assert.match(match(e,h,first)?.job?.car,expected,text);
  }
  const e=event('25年上牌 24款埃安霸王龙 590智豪版，8万公里');
  assert.equal(match(e,{source:'埃安霸王龙',brand:'埃安',series:'AION V'},parse(e))?.job,undefined);
  assert.ok(!parse(event('2023款五菱Air ev晴空和比亚迪海鸥哪个好')).job);
});

test('真实目录增补后清掉旧候选：五菱宏光不误选 MINI，一条入队、一次展示和一次男声播报',async t=>{
  const {DataStore}=require('../data-store');
  const {LiveCatalogLookup}=require('../app/live-catalog-lookup');
  const store=new DataStore(':memory:');
  t.after(()=>store.db.close());
  const seed=require('node:url').pathToFileURL(path.resolve(__dirname,'../app/catalog-seed.sqlite'));
  seed.search='mode=ro';
  store.db.prepare('ATTACH DATABASE ? AS seed').run(seed.href);
  store.db.exec("INSERT INTO provinces SELECT * FROM seed.provinces; INSERT INTO cities SELECT * FROM seed.cities;"+
    "INSERT INTO brands SELECT * FROM seed.brands WHERE name='五菱';"+
    "INSERT INTO series SELECT s.* FROM seed.series s JOIN main.brands b ON b.category=s.category AND b.id=s.brand_id;"+
    "INSERT INTO models SELECT m.* FROM seed.models m JOIN main.brands b ON b.category=m.category AND b.id=m.brand_id WHERE NOT(m.series_id='1174' AND m.year='2026'); DETACH DATABASE seed");
  const read=makeParser(store.db,{today:()=>new Date(2026,11,17)});
  const text='26款五菱宏光1.5手动实用型5座，跑了1.2万公里，能卖多少';
  const local=read(event(text));
  assert.equal(local.ok,false);assert.ok(local.seriesOptions?.choices?.every(c=>c!=='五菱宏光'),JSON.stringify(local));
  const calls=[];
  const catalog=new LiveCatalogLookup({store,dropdown:{
    series:(c,b)=>store.getSeries(c,b),
    models:(c,b,s)=>{
      calls.push([c,b,s]);
      return [{id:'1999381',year:'2026',name:'2026款 五菱宏光 1.5L 实用型 5座',minRegistrationYear:'2026',maxRegistrationYear:'2026'}];
    }
  }});
  const send=async id=>{
    const room=liveHarness(t,undefined,read,'connected',{db:store.db,parse:read,catalog});
    room.receive(event(text,id));await tick();
    if(room.sent[0])room.sent[0].finish(JSON.stringify({原文:'五菱宏光',品牌:'五菱',车系:'五菱宏光',modelId:'000',价格:77}));
    await tick();await tick();
    assert.equal(room.requests.length,1,JSON.stringify(room.log));
    assert.equal(room.requests[0].modelId,'1999381');
    assert.equal(room.requests[0].mileage,1.2);
    assert.equal(room.cards.length,1);
    assert.equal(room.cards[0].low,price.prices.good.low);
    assert.deepEqual(room.jobs.map(j=>[j.scene,j.gender]),[['quote','male']]);
    assert.ok(!room.messages.some(m=>m.scene==='missing'));
    return room.sent.length;
  };
  assert.equal(await send(890),1);
  assert.equal(await send(891),0);
  assert.deepEqual(calls,[['passenger','121','1174']]);
});

test('数字和千连写时里程不丢首位，指定代号与年份冲突不报最新款',()=>{
  for(const [km,value] of [['8千公里',.8],['8.5千公里',.85],['2万3千公里',2.3],['8千米',.0008]]){
    assert.equal(parse(event('21年卡罗拉，跑了'+km)).job?.input.mileage,value,km);
  }
  const early=parse(event('97年 途乐Y60'));
  assert.equal(early.code,'NO_YEAR_MATCH');
  assert.ok(!match(event('97年 途乐Y60'),{source:'途乐Y60',brand:'日产',series:'途乐(进口)'},early)?.job);
});

test('同名配置的动力尾标按车系和年款核实，明示公里数的小数简写不回退成十万',()=>{
  const {powerOf}=require('../app/provider-power');
  for(const [text,name,mileage,size] of [
    ['主播，您好，21款君威精英版1.5T，公里数3.8，有5处维修记录，维修费用共5千块，多少可以入手。',/君威 552T 精英型/,3.8,'1.5'],
    ['21款迈锐宝xl2.0锐联3万公里 68000值吗',/迈锐宝XL .*550T.*锐联版/,3,'2.0'],
    ['21款迈锐宝XL1.5锐联，公里数2.8',/迈锐宝XL 535T.*锐联版/,2.8,'1.5'],
  ]){
    const job=parse(event(text)).job;
    assert.match(job?.car||'',name,text);
    assert.equal(job.input.mileage,mileage);
    const family=text.includes('君威')?{brandName:'别克',seriesName:'君威'}:{brandName:'雪佛兰',seriesName:'迈锐宝XL'};
    assert.equal(powerOf({name:job.car,year:2021},family).litres,size);
    assert.equal(powerOf({name:job.car,year:2016},family).litres,undefined);
  }
  for(const tail of ['续航里程3.8，多少钱','3.8万块钱，多少钱','公里数3.8万，多少钱']){
    const job=parse(event('21款君威精英版1.5T，'+tail)).job;
    assert.equal(job?.input.mileage,tail.startsWith('公里数')?3.8:10,tail);
  }
});

test('跨年款动力核对：按实际尾标查，不取同车系第一条规则，也不推到所有年份和品牌',()=>{
  const {powerOf}=require('../app/provider-power');
  for(const [text,model] of [
    ['23款速腾1.2T',/2023款 速腾 200TSI/],
    ['23款速腾1.4T',/2023款 速腾 280TSI/],
    ['21宝来，1.4。11万公里',/2021款 宝来 280TSI/],
    ['1.4t 高尔夫 20年 4万公里舒适',/2020款 高尔夫 280TSI .*舒适/],
    ['18年1月份，跑了23万公里，奥迪a6，2.5风尚公司户，一手车想出了，大概多少钱',/2018款 奥迪A6L .*30 FSI 风尚/]
  ])assert.match(parse(event(text)).job?.car||'',model,text);
  for(const text of ['23款速腾2.0T','2015年的别克英朗1.5t','21款奥迪A4L 4.3T 跑了7万公里','2010年特斯拉 Model Y 7万公里'])
    assert.ok(!parse(event(text)).job,text);
  const family={brandName:'大众',seriesName:'速腾'};
  assert.equal(powerOf({year:2023,name:'速腾 200TSI'},family).litres,'1.2');
  assert.equal(powerOf({year:2023,name:'速腾 280TSI'},family).litres,'1.4');
  assert.equal(powerOf({year:2023,name:'速腾 200TSI 280TSI'},family).litres,undefined);
  assert.equal(powerOf({year:2023,name:'速腾 200TSI'},{...family,brandName:'别克'}).litres,undefined);
});

test('直播实车：变速箱是硬条件，5AT 不回退成手动，手动与自动空调不冲突',()=>{
  for(const distance of [7,8]){
    const out=parse(event('2015年2014款9代半思域，(1.8L＋5AT)'+distance+'万公里，全车原版，有补漆，没事故，能卖多少钱？'));
    assert.equal(out.job?.car,'2014款 思域 1.8L 自动经典版');
    assert.equal(out.job.input.mileage,distance);
  }
  assert.match(parse(event('2014款思域1.8L手动，自动空调')).job?.car,/手动经典/);
  assert.ok(!parse(event('2014款思域1.8L 4AT')).ok);
  assert.match(parse(event('18 年的雅阁 2.0L CVT 舒适版9.5万公里')).job?.car,/雅阁 2.0L 舒适版/);
  assert.match(parse(event('13年速腾1.6自动档 6AT 多少钱')).job?.car,/1.6L 手自一体/);
  assert.match(parse(event('2019款哈佛H6 1.5T湿式双离合7档多少能入手')).job?.car,/哈弗H6 .*自动两驱/);
});

test('变速箱的证据按完整车款隔离，跨平台映射不接收相反挡位',()=>{
  const {requestedGearbox:box,fitsGearbox:matches}=require('../app/vehicle-gearbox');
  const {compatibleModel}=require('../app/provider-power');
  const golf={name:'2017款 高尔夫(进口) R 2.0TSI',brandName:'大众',year:2017};
  assert.ok(matches(golf,'大众',box('7速双离合')));
  assert.ok(matches(golf,'大众',box('7挡湿式双离合')));
  assert.ok(!matches(golf,'大众',box('7挡干式双离合')));
  assert.ok(!matches({name:'7DCT 两驱豪华型'},'大众',box('7挡湿式双离合')));
  assert.ok(!matches(golf,'大众',box('手动挡')));
  assert.ok(!matches({...golf,year:2015},'大众',box('DSG')));
  assert.ok(!matches(golf,'别的品牌',box('DSG')));
  assert.ok(!matches({...golf,name:golf.name+' 纪念版'},'大众',box('7DCT')));
  assert.ok(!compatibleModel(golf,{name:'2017款 高尔夫 2.0T 手动'}));
  assert.ok(!compatibleModel({name:'1.5L 手自一体'},{name:'1.5L MT'}));
  assert.equal(box('手动天窗，自动启停，自动大灯'),null);
  assert.equal(box('不是手动，是自动挡').type,'auto');
  assert.equal(box('1.5AT').gears,0);
  assert.equal(box('1.8L5AT').gears,5);
  assert.equal(box('7挡干式双离合').gears,7);
  assert.equal(box('1.5T湿式双离合7档').gears,7);
  assert.equal(box('2.0L E-CVT').type,'ecvt');
  assert.equal(box('AMT').type,'amt');
});

test('保留原文车型代号，区分同名车系的进口与国产车款，不能用相邻代号出价',()=>{
  for(const [text,badge] of [['08 v97 8成原漆','V97'],['08年帕杰罗v97，8万公里','V97'],
      ['2008年帕杰罗V77','V77'],['10年三菱帕杰罗V73 3.0','V73']]){
    const e=event(text),a=session().receive(e);
    assert.equal(e.intent.route,'quote',text);
    assert.ok(a.ok&&a.job.car.includes(badge),text+': '+(a.job?.car||a.code));
    if(text.startsWith('08'))assert.match(a.job.input.registration,/^2008-/);
  }
  const e=event('08 v97 8成原漆');
  const hint=readHint(JSON.stringify({原文:'v97',品牌:'三菱',车系:'帕杰罗'}),e.text);
  const a=match(e,hint,{ok:false,code:'NO_SERIES'},{});
  assert.match(a.job.car,/V97/);
  assert.equal(parse(event('08年国产帕杰罗v97，8万公里')).ok,false);
  assert.equal(parse(event('08年帕杰罗V95，8万公里')).ok,false);
  const hatch=event('22年a35。两厢。16个研究得不');
  const resolved=match(hatch,{source:'a35',brand:'奔驰',series:'奔驰A级AMG'},parse(hatch),{});
  assert.match(resolved.job.car,/AMG.*A 35 4MATIC/);
});
test('带车况的议价与收车出价先估价，再带原问题给回复；日常咨询不估价',()=>{
  for(const [text,purchase] of [
    ['21年上牌gl8，652t豪华.2户，11万公里，现在是个人自己开，7.9这个价格还能砍吗？',true],
    ['方程豹五，25ultra，2万公里，小补漆。落地差不多26，现在车商出17亏这么多吗？25年6月上牌',false],
    ['19年卡罗拉9万公里，车商出价5万亏不亏',false]
  ]){
    const e=event(text),a=session().receive(e);
    assert.equal(e.intent.route,'quote',text);
    assert.equal(a.job.conditionQuestion.text,text);
    assert.equal(!!a.job.conditionQuestion.purchase,purchase);
  }
  for(const text of ['24e豪华 4.6km 原版原漆','24L7 MAX 2.8']){
    const e=event(text),a=session().receive(e);
    assert.equal(e.intent.route,'quote',text);
    assert.equal(a.ok,false);
    assert.ok(canIdentify(a));
  }
  for(const text of ['17年东风580，11万公里，容易烧机油吗','21年上牌GL8，11万公里，修车报价1.9万还能砍吗']){
    const e=event(text);session().receive(e);
    assert.equal(e.intent.route,'reply',text);
  }
});

test('同步会话回放：含空格的识别 JSON 必须重新匹配、单次请求、上卡并且只播报价',async t=>{
  // Replay the exact car fragments (including a pasted zero-width space).
  // Do not put the viewer identities, model-generated numbers or prices in the test.
  const festa='19年菲斯塔1.6智享版11万公里';
  const fh={原文:'菲斯塔',品牌:'现代',车系:'菲斯塔',年款:'19 年',里程:'11 万公里',配置:['1.6','智享版']};
  const cases=[
    ...[23,24].map(y=>['特斯拉'+y+'款标续Y24年1月上牌5.8万整公里0出险两件局补左前门右后门都是局部补漆电池96双SS',
      {原文:'特斯拉标续 Y',品牌:'特斯拉',车系:'Model Y',年款:y+' 款',上牌年月:'24 年 1 月',里程:'5.8 万公里',配置:['标续','双 SS']},
      new RegExp('20'+y+'款 Model Y 后轮驱动版'),'2024-01',5.8]),
    ['2021年7万公里，进口宝马X5，2.0',{原文:'宝马 X5',品牌:'宝马',车系:'X5',年款:'',' 上牌年月 ':'',里程:'7 万公里',配置:['进口','2.0']},
      /2021款 宝马X5\(进口\) xDrive30i/,'2021-01',7],
    ...[festa+' \u200b',festa+' 09年的也看吗？\u200b',festa].map(text=>[text,fh,/2019款 菲斯塔 280TGDi 智享版/,'2019-01',11]),
    ['2015年1月吉利帝豪手动，11万公里，能收多少钱？ \u200b',
      {原文:'吉利帝豪',品牌:'吉利',车系:'帝豪',上牌年月:'2015 年 1 月',里程:'11 万公里',配置:['手动']},
      /2015款 帝豪 .*手动/,'2015-01',11]
  ];
  const miss=()=>({ok:false,code:'NO_SERIES',reason:'模拟初次未命中'});
  for(const [i,[text,hint,car,registration,mileage]] of cases.entries()){
    for(const initial of [miss,parse]){
      const room=liveHarness(t,undefined,initial),id=9200+i;
      room.receive(event(text,id));await tick();
      if(initial===miss || i<2){
        assert.equal(room.sent.length,1,text);
        assert.match(room.sent[0].prompt,/只做车型识别/);
        assert.deepEqual([room.requests.length,room.jobs.length,room.played.length],[0,0,0]);
        room.sent[0].finish(JSON.stringify(hint));await tick();await tick();
      }else assert.equal(room.sent.length,0,text);
      assert.deepEqual([room.requests.length,room.cards.length,room.played.length,room.issues.length],[1,1,1,0],text);
      assert.match(room.cards[0].car,car);
      const input=room.requests[0];
      assert.equal(input.registration,registration);
      assert.equal(+input.mileage,mileage);
      assert.ok(input.modelId);
      assert.ok(!room.messages.some(m=>m.scene==='missing'||m.stage==='未入队'));
      assert.deepEqual(room.jobs.map(j=>j.scene),['quote']);
      room.played[0].done();await tick();
    }
  }
});

test('只问受不受理和报告里的 S 级走咨询；不把车况等级识别为车型，不覆盖在查的车',async t=>{
  const room=liveHarness(t),a='09年的也看吗？';
  const inspection='还想问一下，有三方检测报告，过了S级，显示有中度瑕疵，后尾喷过漆，还有两个门喷过漆，这个车还能值多少';
  const ctx=session();
  for(const [i,text] of [a,'2009年的老车还收吗',inspection,inspection+'？'].entries()){
    const e=event(text,9210+i,'separate-'+i);
    ctx.receive(e);
    assert.equal(e.intent.route,'reply',text);
    assert.equal(parse(e).ok,false);
  }
  assert.match(parse(event('18年奔驰S级 320L 7万公里')).job?.car||'',/奔驰S级/);
  room.receive(event('特斯拉23款标续Y24年1月上牌5.8万公里',9260));
  await tick();assert.equal(room.sent.length,1);
  room.receive(event(a,9261));await tick();
  assert.equal(room.sent.length,1);
  room.sent[0].finish('{"原文":"Y","品牌":"特斯拉","车系":"Model Y"}');
  await tick();await tick();
  assert.equal(room.requests.length,1);
  assert.equal(room.requests[0].registration,'2024-01');
  assert.ok(!room.messages.some(m=>m.scene==='missing'));
});

test('采集外来广告、侧栏时间戳：不存入直播、不触发识别/咨询、上卡或语音',async t=>{
  const room=liveHarness(t);
  const before=room.log.length;
  for(const [i,[name,text]] of [
    ['瓜子二手车','你好，25年奔驰E300 4万公里价比三家我最高，私信发我号码，我这边给你出个价'],
    ['昨天22','57'],['昨天17','58']
  ].entries())room.receive({...event(text,9300+i),name});
  await tick();
  assert.equal(room.log.slice(before).filter(l=>l.msg==='直播采集已排除非观众消息').length,3);
  assert.deepEqual([room.messages,room.issues,room.sent,room.requests,room.cards,room.jobs,room.played],[[],[],[],[],[],[],[]]);
  room.receive({...event('19年菲斯塔1.6智享版11万公里',9320),name:'懂车帝老用户'});
  await tick();await tick();
  assert.equal(room.cards.length,1);
  assert.equal(room.cards[0].name,'直播观众');
  assert.doesNotMatch(room.jobs[0].text,/懂车帝|直播观众/);
});


test('认车命中不能拿别款凑：排量、完整版本、进口动力尾标必须落在同一车款',async t=>{
  for(const [i,[text,hint,reason]] of [
    ['19年菲斯塔1.4智享版11万公里',{原文:'菲斯塔',品牌:'现代',车系:'菲斯塔'},/1\.4.*智享版/],
    ['2021款宝马X5 40i 2.0 7万公里',{原文:'宝马 X5',品牌:'宝马',车系:'X5'},/2\.0.*40i/],
    ['2021年7万公里，进口宝马X5，2.5',{原文:'宝马 X5',品牌:'宝马',车系:'X5'},/2\.5/]
  ].entries()){
    const e=event(text,9510+i);
    assert.equal(parse(e).ok,false,text);
    const room=liveHarness(t,undefined,()=>({ok:false,code:'NO_SERIES'}));
    room.receive(e);await tick();assert.equal(room.sent.length,1);
    room.sent[0].finish(JSON.stringify(hint));await tick();await tick();
    assert.deepEqual([room.requests.length,room.jobs.length,room.cards.length],[0,0,0]);
    assert.match(room.messages.at(-1).operatorDetail||'',reason);
    assert.ok(!room.messages.some(m=>m.scene==='missing'));
  }
  assert.match(parse(event('2021年7万公里，进口宝马X5，3.0')).job.car,/xDrive40i/);
});

test('识别漏了同系列后缀，按目录保留原留言的完整车名；不符年份时不退回基础款',()=>{
  const hint={source:'吉利帝豪',brand:'吉利',series:'帝豪'};
  for(const [text,suffix] of [['15年吉利帝豪GS手动11万公里','GS'],['15年吉利帝豪EC7 1.5手动，11万公里','EC7']]){
    const job=match(event(text),hint,{code:'NO_SERIES'})?.job;
    assert.ok(job?.car?.includes('帝豪'+suffix),text);
  }
  assert.ok(!match(event('15年吉利帝豪GL自动11万公里'),hint,{code:'NO_YEAR_MATCH'})?.job);
});

test('检测等级不是新车名，补漆追问只关联同一位观众已报过的车',()=>{
  const report='还想问一下，有三方检测报告，过了S级，显示有中度瑕疵，后尾喷过漆，还有两个门喷过漆，这个车还能值多少';
  for(const [who,text,damage] of [['u1',report,true],['u2',report,false],['u1','这车没有喷过漆',false]]){
    const {ctx,receive}=session();
    const start=event('2015年1月吉利帝豪手动，11万公里，能收多少钱？',9601);
    const {job}=receive(start);
    assert.ok(job);
    ctx.quote({...job,low:1,high:2,commentContextRef:start.intent.ref});
    const next=event(text,9602,who);
    const parsed=receive(next);
    assert.ok(!parsed?.job,'不另选奔驰S级报价');
    assert.equal(!!next.intent.conditionFollowup,damage,who+': '+text);
    if(damage)assert.equal(next.intent.ref.topic,start.intent.ref.topic);
  }
});

// Same service and the same conversation for recognition and speech.
// Only the external replies, provider prices, TTS and speaker are fakes.
const cx5Text='21年马自达cx5 2.0t黑骑士两驱，八万多公里';
const cx5Reply=JSON.stringify({原文:'马自达cx5',品牌:'马自达',车系:'马自达CX-5',上牌年月:'21年',里程:'八万多公里',配置:['2.0t','黑骑士','两驱']});
const e300Text='18年19款奔驰e300豪华 18w公里 有喷漆 21年发动机进过水 平台s 能卖多少钱';
const e300Reply=JSON.stringify({原文:'奔驰e300',品牌:'奔驰',车系:'奔驰E级',上牌年月:'18年',年款:'19款',里程:'18w公里',配置:['e300','豪华']});
function withChat(room){
  room.p.setReplyHandler(async request=>{
    const prior=room.ctx.replyContext(request);
    if(!request.facts&&prior.skipSpeech)return {ok:true,skipSpeech:true};
    const result=await room.service.ask({...replyInput(request,prior),liveReply:true,
      liveCommentId:request.id,topicNumber:request.ref?.topic});
    return {...result,...(prior.continuation?{continuation:true}:{})};
  });
  return room;
}
async function settle(){await tick();await tick()}
const roughLine='按同年两驱黑骑士看，收车粗估在八万到十万。';
test('认车转接：CX-5 保留原话等复查，不能拿 2.0L 冒充 2.0T，核不上只交给豆包口播一次',async t=>{
  let finishLookup,confirmed;
  const room=withChat(liveHarness(t,undefined,parse,'connected',{catalog:{async lookup(_, {confirm}){
    await new Promise(r=>{finishLookup=r});confirmed=confirm();return {che300:true};
  }}}));
  room.receive(event(cx5Text,701,'viewer-never-forward'));await settle();
  assert.equal(room.sent.length,1);
  assert.match(room.sent[0].prompt,/只做车型识别.*上牌年月.*里程.*配置/);
  assert.ok(room.sent[0].prompt.includes(cx5Text));
  room.sent[0].finish(cx5Reply);await settle();
  assert.equal(room.stages.at(-1).stage,'平台复查车型');
  assert.deepEqual([room.requests.length,room.sent.length,room.played.length],[0,1,0]);
  finishLookup();await settle();
  assert.equal(confirmed,false);assert.equal(room.sent.length,2);
  const question=room.sent[1].prompt;
  assert.ok(question.includes(cx5Text));assert.match(question,/未匹配2\.0T.*2\.0L/);
  assert.match(question,/直播口播.*独立粗估.*收车价.*不追问/);
  assert.doesNotMatch(question,/不报金额|未核实到价格|车款没核准/);
  assert.doesNotMatch(question,/viewer-never-forward|本条只做车型识别|"配置"|modelId/);
  assert.ok(room.stages.some(e=>e.stage==='转豆包回复'&&/2\.0T/.test(e.operatorDetail)));
  assert.ok(!room.stages.some(e=>e.stage==='未入队'));
  assert.deepEqual([room.jobs.length,room.cards.length,room.p.matching.size],[0,0,0]);
  room.p.cue('quoteState','room',{id:701,stage:'转豆包回复'});
  room.sent[1].finish(roughLine);await settle();
  assert.deepEqual(room.jobs.map(j=>[j.scene,j.gender]),[['quote','male']]);
  assert.match(room.jobs[0].text,/两驱黑骑士/);
  assert.equal(room.answers.length,0);assert.equal(room.played.length,1);
  room.played[0].done();await settle();
  assert.equal(room.answers.length,1);assert.equal(room.stages.at(-1).stage,'播完');
  const ViewerProgress=require('../app/viewer-progress');let status;
  const progress=new ViewerProgress(info=>{status=info},()=>{});
  room.stages.forEach(s=>progress.change(s));
  assert.match(status.issue,/#701 豆包已接话.*2\.0T.*2\.0L/);
  assert.equal(progress.jobs.size,0);
  assert.deepEqual([room.requests.length,room.cards.length,room.sent.length],[0,0,2]);
  assert.ok(!room.messages.some(m=>m.scene==='missing'));
  const valid=withChat(liveHarness(t));
  valid.receive(event(cx5Text.replace('2.0t','2.0L'),702));await settle();
  assert.deepEqual(valid.requests.map(j=>[j.modelId,j.registration,j.mileage]),[['1765195','2021-01',8]]);
  assert.deepEqual(valid.jobs.map(j=>j.scene),['quote']);assert.equal(valid.sent.length,0);
});
test('认车转接：奔驰车辆年份、年款、里程和进水年份各自独立，直接估价和豆包补字段后都只上一次卡',async t=>{
  for(const forceMiss of [false,true]){
    const room=withChat(liveHarness(t,undefined,forceMiss?()=>({ok:false,code:'DATE',reason:'日期冲突'}):parse));
    room.receive(event(e300Text,703));await settle();
    assert.equal(room.sent.length,1);assert.ok(room.sent[0].prompt.includes(e300Text));
    if(forceMiss){
      assert.match(room.sent[0].prompt,/只做车型识别.*事故、维修、出险/);
      assert.equal(room.requests.length,0);room.sent[0].finish(e300Reply);
    }else{
      assert.match(room.sent[0].prompt,/正常收车/);assert.match(room.sent[0].prompt,/总共少收/);
      assert.doesNotMatch(room.sent[0].prompt,/只做车型识别|换回直播口播/);
      room.sent[0].finish('正常收车两万多，发动机进过水的话，估计得再少个三千到五千。');
    }
    await settle();
    assert.deepEqual(room.requests.map(j=>[j.modelId,j.registration,j.requiredModelYear,j.mileage]),
      [['1157914','2018-01',2019,18]]);
    assert.equal(room.cards.length,1);assert.match(room.cards[0].car,/2019款.*E 300 L 豪华型/);
    assert.equal(room.sent.length,1);assert.deepEqual(room.jobs.map(j=>[j.scene,j.gender]),[['quote','male']]);
    assert.equal(room.played.length,1);assert.equal(room.p.matching.size,0);
    assert.ok(!room.messages.some(m=>m.scene==='missing'||m.stage==='未入队'||m.stage==='转豆包回复'));
  }
});
test('认车转接：识别为空或不可解析时，普通回复走原留言，不直接念识别结果、不叠加固定语音',async t=>{
  const text='16年，手动挡，1.6排量，十万公里：多少钱能买';
  for(const reply of ['{}','这个我没认出来','{"品牌":"大众","车系":"朗逸","估价":"九万"}']){
    const room=withChat(liveHarness(t));
    room.receive(event(text,704));await settle();
    assert.equal(room.sent.length,1);room.sent[0].finish(reply);await settle();
    assert.equal(room.sent.length,2);assert.ok(room.sent[1].prompt.includes(text));
    assert.doesNotMatch(room.sent[1].prompt,/没认出来|九万|朗逸|估算口径/);
    room.sent[1].finish('同样是手动挡，不同车系二手行情也能差挺多的。');await settle();
    assert.deepEqual(room.jobs.map(j=>j.scene),['reply']);assert.equal(room.played.length,1);
    assert.equal(room.requests.length+room.cards.length,0);
    assert.doesNotMatch(room.jobs[0].text,/补充|没认出来|九万|朗逸/);
  }
});
test('认车转接：收到识别结果后的目录异常仍可接话，入队之后即使异常也不抢答',async t=>{
  const room=withChat(liveHarness(t));
  room.recovery.match=()=>{throw Error('模拟临时目录错误')};
  room.receive(event(cx5Text,708));await settle();
  room.sent[0].finish(cx5Reply);await settle();
  assert.equal(room.sent.length,2);assert.match(room.sent[1].prompt,/独立粗估/);
  room.sent[1].finish(roughLine);await settle();
  assert.deepEqual(room.jobs.map(j=>j.scene),['quote']);
  assert.equal(room.cards.length,0);
  const {ctx,receive}=session(),e=event(mazda),r=receive(e);
  let admitted=0;
  const result=await recovery(ctx,async()=>({ok:true,hint})).resolve(e,r,()=>{
    admitted++;throw Error('模拟入队后异常');
  });
  assert.equal(admitted,1);assert.equal(result.technicalFailure,true);assert.ok(!result.unresolved);
});
test('认车转接：失联、发送结果不明、停止直播和普通车型平台错误不重复发送，也不播补资料',async t=>{
  for(const mode of ['timeout','offline','stopped','provider','expired']){
    const provider=mode==='provider';
    const room=withChat(liveHarness(t,()=>({ok:false,code:'20012'}),parse,mode));
    const text=provider?'15年宝马GT528，12万公里多少钱':mode==='expired'?'16年手动挡1.6排量十万公里多少钱能卖':cx5Text;
    room.receive({...event(text,705),
      ...(mode==='expired'?{receivedAt:Date.now()-65000}:{})});await settle();
    if(mode==='stopped')room.p.setAuto(false);
    if(mode==='timeout')room.sent[0].fail('TIMEOUT');
    else room.sent[0]?.finish('{}');
    await settle();
    assert.equal(room.sent.length,['offline','provider'].includes(mode)?0:1,mode);
    assert.equal(room.requests.length,provider?1:0,mode);
    assert.equal(room.jobs.length+room.played.length+room.cards.length,0,mode);
    assert.equal(room.p.matching.size,0,mode);
    assert.ok(!room.messages.some(m=>m.scene==='missing'),mode);
    if(mode==='expired')assert.equal(room.stages.at(-1).stage,'回复过期');
  }
});
test('年份和重复车型：事故日期不是上牌日期，口述回声不等于两台车，真正两车不合并',()=>{
  for(const [text,plate] of [
    ['21年朗逸 8万公里 23年5月出险','2021-01'],
    ['19年凯美瑞2.5 21年出了事故 10万公里','2019-01'],
    ['17年12月上牌的奥迪A4 19年换过灯 10万公里','2017-12'],
    [e300Text.replace('平台s','平台S级'),'2018-01']
  ])assert.equal(parse(event(text)).job?.input.registration,plate,text);
  assert.equal(parse(event('奔驰E300 豪华 18万公里 21年发动机进过水')).code,'DATE');
  const echoed=parse(event('福建泉州，21 年 1.2t 运动版雷凌，3.5w 雷凌，原版原漆'));
  assert.deepEqual([echoed.job?.input.registration,echoed.job?.input.mileage,echoed.job?.input.modelId],['2021-01',3.5,'1414722']);
  assert.equal(parse(event('21年雷凌 3.5w 雅阁')).ok,false);
  assert.equal(parse(event('21年雷凌和19年雷凌 3.5w 雷凌')).ok,false);
});
test('认车转接：同一观众补充或更正成功，尚未播的旧接话退出，只报最新的车',async t=>{
  for(const [first,second,hint,expected] of [
    ['16年手动挡1.6排量十万公里多少钱能卖','大众朗逸','{}',['27712','2016-01',10]],
    [cx5Text,'是2.0L的',cx5Reply,['1765195','2021-01',8]],
    [cx5Text,cx5Text.replace('2.0t','2.0L'),cx5Reply,['1765195','2021-01',8]]
  ]){
    const room=withChat(liveHarness(t));
    room.receive(event(first,801));await settle();
    room.sent[0].finish(hint);await settle();
    assert.equal(room.sent.length,2);assert.match(room.sent[1].prompt,/换回直播口播/);
    room.receive(event(second,802));await settle();
    room.sent[1].finish('这两款的价格还真不一样。');await settle();
    assert.deepEqual(room.requests.map(x=>[x.modelId,x.registration,x.mileage]),[expected],second);
    assert.ok(room.stages.some(s=>s.id===801&&s.stage==='取消'));
    assert.deepEqual(room.jobs.map(x=>x.scene),['quote']);assert.equal(room.played.length,1);
    assert.equal(room.cards.length,1);
  }
});
test('认车转接：别人的车不撤掉原观众接话；已经开口的原回复也不突然截断',async t=>{
  for(const started of [false,true]){
    const room=withChat(liveHarness(t));
    room.receive(event(cx5Text,803));await settle();room.sent[0].finish(cx5Reply);await settle();
    if(started){room.sent[1].finish(roughLine);await settle()}
    room.receive(event(cx5Text.replace('2.0t','2.0L'),804,started?'u1':'u2'));await settle();
    if(!started){room.sent[1].finish(roughLine);await settle()}
    assert.equal(room.played.length,1);room.played[0].done();await settle();
    assert.deepEqual(room.jobs.map(x=>x.scene),['quote','quote']);assert.equal(room.played.length,2);
    assert.equal(room.jobs.filter(j=>j.text.includes('八万到十万')).length,1);
    assert.equal(room.cards.length,1);assert.ok(!room.stages.some(s=>s.stage==='取消'));
  }
});
test('认车转接：不带旧的价格判断、配置核验；粗估无有效区间时跳过，不重问也不播',async t=>{
  const input=replyInput({unpriced:true,question:cx5Text,facts:'本次未核实到价格。'},
    {priceCheck:{low:2,high:3},trim:{conflict:true},facts:'上辆车报价'});
  assert.equal(input.unpriced,true);assert.equal(input.facts,'本次未核实到价格。');
  assert.equal(input.priceCheck??input.trim,undefined);
  for(const reply of [cx5Reply,'这款车的版本信息这边还没核准，价格暂时没法给你估。','你先发一下车型和年份吧。',
    '大概在5万到6万公里。','大概得再少5000到6000元。','大概就十万元。','个人买价大概在八万到九万。',
    '一定能收八万到十万。','收车粗估在十万到八万。']){
    const room=withChat(liveHarness(t));
    room.receive(event(cx5Text,805));await settle();
    room.sent[0].finish(cx5Reply);await settle();room.sent[1].finish(reply);await settle();
    assert.equal(room.sent.length,2,reply);assert.match(room.sent[1].prompt,/独立粗估/);
    assert.equal(room.stages.at(-1).stage,'估价失败');assert.equal(room.stages.at(-1).reason,'NO_ESTIMATE');
    assert.equal(room.answers.length,0);assert.equal(room.p.matching.size,0);
    assert.equal(room.requests.length+room.jobs.length+room.played.length,0);
  }
});
test('认车转接：进水和其他车况分开判断，否定或提及进水管不触发折价',()=>{
  const observe=text=>{
    const ctx=new LiveCommentContext({classify});ctx.session('room');
    const e=event('18年奔驰E300 18万公里 '+text+' 能卖多少钱');
    return ctx.observe(e,parse(e)).specialConditions;
  };
  assert.ok(observe('21年发动机进过水').includes('进水'));
  for(const text of ['发动机没有进过水','水箱进水管换了','发动机未进水','没被淹'])
    assert.ok(!observe(text).includes('进水'),text);
});

const divisionText='20年迈巴赫s450典藏，原版原漆5万公里';
const divisionReply='{"原文":"迈巴赫 s450","品牌":"迈巴赫","车系":"s450","年款":"20 年","里程":"5 万公里","配置":["典藏"]}';
const divisionMiss=()=>({ok:false,code:'NO_SERIES',reason:'未识别到车系'});
test('品牌作为车系前缀：完整留言和原识别回执都取同一平台车型，只报一次并且保留尾标',async t=>{
  for(const [i,reply] of [null,divisionReply,'迈巴赫s450','s450',
    '{"原文":"迈巴赫 s450 典藏","品牌":"迈巴赫","车系":"S450典藏"}',
    '{"原文":"s450","品牌":"奔驰","车系":"迈巴赫S级"}',
    '{"原文":"迈巴赫s450","品牌":"迈巴赫","车系":"S级"}'].entries()){
    const room=withChat(liveHarness(t,undefined,reply?divisionMiss:parse));
    room.receive({...event(divisionText,901+i),name:'食咪个'});await settle();
    if(reply){
      assert.equal(room.sent.length,1);assert.ok(room.sent[0].prompt.includes(divisionText));
      assert.equal(room.requests.length+room.jobs.length,0);
      room.sent[0].finish(reply);await settle();
    }
    assert.deepEqual(room.requests.map(r=>[r.modelId,r.registration,r.mileage]),[['1402904','2020-01',5]],reply);
    assert.equal(room.cards.length,1);assert.match(room.cards[0].car,/2020款 迈巴赫S级.*S 450.*典藏版/);
    assert.equal(room.sent.length,Number(!!reply));assert.equal(room.played.length,1);
    assert.deepEqual(room.jobs.map(j=>[j.scene,j.gender]),[['quote','male']]);
    assert.match(room.jobs[0].text,/食咪个/);assert.match(room.jobs[0].text,/迈巴赫\s*S\s*450/iu);
    assert.equal(room.p.matching.size,0);
    assert.ok(!room.messages.some(m=>m.scene==='missing'||m.stage==='未入队'||m.stage==='转豆包回复'));
  }
});
test('同一目录的系列和尾标按实车核准，不把GLS、普通奔驰、冲突尾标和多车当同一款',()=>{
  for(const [text,brand,code,row] of [
    ['21年迈巴赫 S480，7万公里','迈巴赫','S480',/迈巴赫S级.* S 480/],
    ['21年迈巴赫GLS480，7万公里','迈巴赫','GLS480',/迈巴赫GLS.* GLS 480/],
    ['21年迈巴赫GLS600，7万公里','迈巴赫','GLS600',/迈巴赫GLS.* GLS 600/],
    ['20年迈巴赫S560 5万公里','迈巴赫','S560',/迈巴赫S级.* S 560/],
    ['20年奔驰E300 8万公里','奔驰','E300',/奔驰E级.* E 300/],
    ['20年奔驰GLC260 8万公里','奔驰','GLC260',/奔驰GLC.* GLC 260/],
    ['20年雷克萨斯ES200 8万公里','雷克萨斯','ES200',/雷克萨斯ES.* 200/],
    ['10年英菲尼迪G25 17万公里','英菲尼迪','G25',/英菲尼迪G.*25/],
    ['20年宝马525 8万公里','宝马','525',/宝马5系 525Li/],
    ['21年宝马530Li 9万公里','宝马','530Li',/宝马5系 530Li/],
    ['21年宝马530i 9万公里','宝马','530i',/宝马5系\(进口\) 530i/]
  ]){
    const direct=parse(event(text)),retry=match(event(text),{brand,series:code,source:brand+code},divisionMiss());
    assert.match(direct.job?.car||'',row,text);assert.match(retry?.job?.car||'',row,text);
    assert.equal(direct.job.input.modelId,retry.job.input.modelId,text);
  }
  assert.equal(parse(event('20年迈巴赫S450 5万公里')).job?.input.modelId,'1348237');
  for(const text of ['20年迈巴赫S450L典藏 5万公里','20年迈巴赫S999 5万公里',
    '20年迈巴赫S450万公里','20年迈巴赫S450国产 5万公里','20年宝马迈巴赫S450 5万公里',
    '20年迈巴赫S450 5万公里，帕萨特多少钱','20年迈巴赫S450，S560 5万公里',
    '20年迈巴赫S450 2.0T 5万公里','20年迈巴赫S450和宝马X5，8万公里']){
    const original=parse(event(text));
    assert.ok(!original.ok,text);
    assert.ok(!match(event(text),readHint(divisionReply,text),original)?.job,text);
  }
  const wrong=readHint(divisionReply.replace('"车系":"s450"','"车系":"GLS600"'),divisionText);
  assert.ok(!match(event(divisionText),wrong,divisionMiss())?.job);
  const slk=event('2.6w 08年 奔驰slk200 对方是玩车的 东西都整备了 正时链条之类的也换了 价格合适吗');
  const old=match(slk,{source:'奔驰slk200',brand:'奔驰',series:'奔驰SLK级'},parse(slk));
  assert.equal(old?.job?.input.modelId,'2145');
  assert.ok(!parse(event('23款7pro,8万公里，一手车，原版原漆，白色，白外，车内爱马仕橙')).localFamily);
});
test('粗估只校验本次总价，不把车龄、里程、差额或整备费当车价，不读推脱和补资料',()=>{
  const {estimateIssue}=require('../app/live-price-dialog');
  for(const [side,answer] of [
    ['buy','个人入手价大概 7.5 到 8.2 万。'],
    ['sell','这台车有出险的话大概收七到八万吧。'],
    ['sell','按同年同车况，收车价粗估在一百万到一百一十万左右。'],
    ['sell','5万公里的话，收车大约在9万3到10万。'],
    ['sell','按你说的这几处补漆来看，估计还能卖七八万。']
  ])assert.equal(estimateIssue(answer,side),undefined,answer);
  for(const answer of ['粗估要花3000到4000块。','维修费用大概在3000到4000元。','车大概开了九到十万公里。',
    '这个大概还要少收三千到五千。','这个已经成交价大概在八万到九万。','你没说车型，估计能卖三到四万。',
    '大约在5万到6万，再补个里程吧。','原来他要价大概五万到六万元。','估计在5万到6万，先说说什么车。'])
    assert.ok(estimateIssue(answer,'sell'),answer);
});
test('只有配置冲突不是没有车名：即便认车返回空，也先复查原车系，再给独立粗估',async t=>{
  for(const [i,[text,reply,matchName]] of [
    [cx5Text,'{}',/马自达CX-5/],
    ['18年凯美瑞，2.3，六万公里','{}',/凯美瑞/],
    ['2024款马自达3，10000公里，2.0次顶值多少钱？','未识别',/马自达3/]
  ].entries()){
    let checks=0;
    const room=withChat(liveHarness(t,undefined,parse,'connected',{catalog:{async lookup(key,{confirm}){
      checks++;assert.match(key.series,matchName);assert.equal(confirm(),false);return {che300:true};
    }}}));
    room.receive(event(text,910+i));await settle();
    room.sent[0].finish(reply);await settle();
    assert.equal(checks,1);assert.equal(room.sent.length,2,text);
    assert.ok(room.sent[1].prompt.includes(text));assert.match(room.sent[1].prompt,matchName);
    assert.match(room.sent[1].prompt,/独立粗估/);
    room.sent[1].finish('照同年同车系看，收车价大概在七万到九万。');await settle();
    assert.equal(room.requests.length+room.cards.length,0);assert.equal(room.jobs.length,1);
  }
});
test('识别后估不到价：先试平台，再问价格；只口播男声参考区间，绝不生成平台卡或沿用错误报价',async t=>{
  for(const [i,[force,code,buy]] of [[false,'20012',false],[true,'NO_MODEL',false],[false,'NO_MODEL',false],[true,'20012',true]].entries()){
    const room=withChat(liveHarness(t,()=>({ok:false,code}),force?divisionMiss:parse));
    const text=divisionText+(buy?'，多少能入手':'');
    room.receive({...event(text,920+i),name:'食咪个'});await settle();
    if(force||code==='NO_MODEL'){
      assert.equal(room.sent.length,1);assert.match(room.sent[0].prompt,/只做车型识别/);
      assert.equal(room.requests.length,force?0:1);
      room.sent[0].finish(divisionReply);await settle();
    }
    assert.deepEqual(room.requests.map(r=>r.modelId),['1402904']);
    const asks=room.sent.filter(x=>!x.prompt.startsWith('本条只做'));
    assert.equal(asks.length,1,JSON.stringify(room.stages));
    assert.ok(asks[0].prompt.includes(text));assert.match(asks[0].prompt,/粗估对象：.*迈巴赫/);
    assert.match(asks[0].prompt,buy?/独立粗估现在的个人入手价/:/独立粗估现在的收车价/);
    assert.doesNotMatch(asks[0].prompt,/不报金额|具体车款未确认|本次未核实到价格/);
    const response=(buy?'个人入手价':'收车价')+'粗估在一百万到一百一十万左右。';
    asks[0].finish(response);await settle();
    assert.equal(room.jobs.length,1);assert.equal(room.jobs[0].gender,'male');
    assert.ok(room.jobs[0].text.includes(response));assert.equal(room.jobs[0].text.match(/食咪个/g)?.length,1);
    assert.equal(room.cards.length,0);assert.equal(room.played.length,1);
    room.played[0].done();await settle();
    assert.equal(room.answers.length,1);assert.equal(room.p.matching.size,0);
    assert.ok(!room.ctx.active(room.answers[0].ref)?.lastQuote);
    assert.ok(!room.messages.some(m=>m.scene==='missing'||m.scene==='quote'));
  }
});
test('车型代号接“年限近”不是上牌年份，不能通过缩小车系把飞度 GK5 估成 2015 年进口混动',async t=>{
  const text='飞度gk5年限近的大约多少钱';
  for(const hint of ['{}',JSON.stringify({原文:'飞度',品牌:'本田',车系:'飞度'})]){
    const room=withChat(liveHarness(t));
    room.receive(event(text,954));await settle();
    room.sent[0].finish(hint);await settle();
    assert.equal(room.requests.length+room.cards.length,0);
    assert.equal(room.sent.length,2);assert.match(room.sent[1].prompt,/独立粗估/);
    assert.ok(room.sent[1].prompt.includes(text));assert.doesNotMatch(room.sent[1].prompt,/2015|进口混动/);
    room.sent[1].finish('按这代飞度算，收车价粗估在三万到五万。');await settle();
    assert.equal(room.played.length,1);
  }
});
test('已认出的车型在平台目录年款或动力冲突：不换错款，直接转粗估，不再发认车请求',async t=>{
  const room=withChat(liveHarness(t,()=>({ok:false,code:'PROVIDER_TRIM_CONFLICT'})));
  const text='15年宝马GT528，12万公里多少钱';
  room.receive(event(text,955));await settle();
  assert.equal(room.requests.length,1);assert.equal(room.sent.length,1);
  assert.ok(room.sent[0].prompt.includes(text));assert.match(room.sent[0].prompt,/独立粗估/);
  assert.doesNotMatch(room.sent[0].prompt,/只做车型识别/);
  room.sent[0].finish('这台车的收车价，粗估在九万到十一万左右。');await settle();
  assert.equal(room.jobs.length,1);assert.equal(room.played.length,1);assert.equal(room.cards.length,0);
  assert.ok(!room.messages.some(m=>m.scene==='missing'||m.scene==='quote'));
});
test('粗估：收到推脱直接跳过且不堵后一条，超时、切房或修正不重发',async t=>{
  for(const mode of ['normal','timeout','disconnect','correct']){
    const room=withChat(liveHarness(t));
    room.receive(event(cx5Text,930));await settle();room.sent[0].finish(cx5Reply);await settle();
    if(mode==='disconnect')room.p.setAuto(false);
    if(mode==='correct'){room.receive(event('是2.0L的',931));await settle()}
    if(mode==='timeout')room.sent[1].fail('TIMEOUT');
    else room.sent[1].finish('这款车的版本信息这边还没核准，价格暂时没法给你估。');
    await settle();
    if(mode==='normal'){
      assert.equal(room.sent.length,2);assert.equal(room.jobs.length+room.cards.length,0);
      assert.equal(room.stages.at(-1).reason,'NO_ESTIMATE');
      room.receive(event(divisionText,932,'next-viewer'));await settle();
      assert.equal(room.sent.length,2);assert.equal(room.jobs.length,1);
      assert.deepEqual(room.requests.map(q=>q.modelId),['1402904']);assert.equal(room.cards.length,1);
    }else{
      assert.equal(room.sent.length,2,mode);assert.equal(room.jobs.length,mode==='correct'?1:0);
      assert.equal(room.cards.length,mode==='correct'?1:0);
    }
  }
});
test('口头粗估：同人补充检测报告，继续按上次车型和现有车况估；不串到其他观众',async t=>{
  const room=withChat(liveHarness(t));
  room.receive(event(cx5Text,941));await settle();room.sent[0].finish(cx5Reply);await settle();
  room.sent[1].finish(roughLine);await settle();room.played[0].done();await settle();
  const again='还想问一下，有三方检测报告，过了S级，显示有中度瑕疵，后尾喷过漆还有两个门喷过漆，这个车还能值多少？';
  room.receive(event(again,942));await settle();
  const follow=room.sent[2];
  assert.ok(follow.prompt.includes(again));assert.ok(follow.prompt.includes(cx5Text));assert.ok(follow.prompt.includes(roughLine));
  assert.match(follow.prompt,/独立粗估现在的收车价/);assert.match(follow.prompt,/粗估对象：马自达CX-5/);
  follow.finish('带着这些瑕疵，收车价大概在七万到八万。');await settle();
  assert.equal(room.jobs.length,2);assert.doesNotMatch(room.jobs[1].text,/小林看车/);
  room.played[1].done();await settle();
  room.receive({...event('这个还能值多少？',943,'other'),name:'新观众'});await settle();
  for(const ask of room.sent.slice(3))assert.doesNotMatch(ask.prompt,/马自达|黑骑士|独立粗估/);
  assert.equal(room.cards.length,0);
});
