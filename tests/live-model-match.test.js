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
// Exercise the actual intake, lookup, provider and renderer dispatch, not
// just resolve(). External chat, pricing and sound devices are test doubles.
function liveHarness(t,provide=()=>price,initialParse=parse,mode='connected'){
  const {ctx}=session(),{p,jobs,played}=player(),cards=[],requests=[],sent=[],messages=[],issues=[],log=[];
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
    dataStore:{saveLiveComment:c=>c.id,recordMatchFailure:(id,code)=>{issues.push({id,code});return false}},
    parseComment:initialParse,liveCommentContext:ctx,attemptLiveMatch,canIdentify,
    publishInteraction(){},emitLog:(msg,info)=>log.push({msg,info}),
    voiceReasonLabels:require('../app/live-voice').reasonLabels,
    serializeBrowserWork:f=>f(),RequestScope:require('../latest-request').RequestScope,setTimeout,clearTimeout,
    quotePool:{run:async input=>{requests.push(input);return provide(input)}}};
  const code=main.slice(main.indexOf('function voiceCue('),main.indexOf('const { LatestRequest,'))+
    main.slice(main.indexOf('function quoteProgress('),main.indexOf('async function startDouyinBridge('))+
    main.slice(main.indexOf('function requestLiveQuote('),main.indexOf('function testCommentMatch('));
  require('node:vm').runInNewContext(code,env);
  env.modelRecovery=new LiveModelRecovery({db,parse,context:ctx,log:env.emitLog,progress:env.quoteProgress,
    recognizer:()=>mode==='offline'?null:service.identifyModel.bind(service)});
  if(mode==='unavailable')env.modelRecovery=null;
  const link=env.boardSpeech=boardVoiceLink(()=>env.board,env.voiceCue);
  env.board=new QuoteBoard({holdMs:0,quote:env.requestLiveQuote,prepareVoice:link.prepare,priced:c=>ctx.quote(c),
    completed:(c,all,held)=>{cards.push(c);link.feature(c,held)},quoteFailed:env.providerMiss});
  link.receive({type:'room',room:'room'});
  return {receive:env.handleDouyinComment,ctx,cards,requests,sent,messages,issues,log,jobs,played};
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
test('已识别车系但本地车款核对失败，只给右侧明确原因，不用旧的缺信息提醒',async t=>{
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
test('主进程：真正缺车型只在豆包答空后追问一次；平台未出价不能当成观众没提供车型',async t=>{
  for(const [id,text,need] of [[203,'16年，手动挡，1.6排量，十万公里：多少钱能买',true],
    [204,'15年宝马GT528，12万公里多少钱',false]]){
    const room=liveHarness(t,()=>({ok:false,code:'NO_MODEL'}));
    room.receive(event(text,id));await tick();
    assert.equal(room.sent.length,1);assert.equal(room.jobs.length,0);
    room.sent[0].finish('{}');await tick();
    assert.equal(room.sent.length,1);assert.equal(room.requests.length,need?0:1);
    assert.equal(room.jobs.length,need?1:0);
    assert.equal(room.messages.filter(e=>e.scene==='missing').length,need?1:0);
    if(need)assert.match(room.jobs[0].text,/小林看车1.*车型.*评论区/);
    else assert.equal(room.messages.at(-1).stage,'估价失败');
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
test('识别期间迟到的缺资料提示、上卡后旧提示均不播；真缺项才追问',async()=>{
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
   p.cue('missing','room',{...data,lookupUnresolved:true});await tick();assert.equal(jobs.length,1);
   p.cue('missing','room',{...data,lookupUnresolved:true});await tick();assert.equal(jobs.length,1);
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
