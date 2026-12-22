'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {plan,focusOf,facts,legacyTemplates}=require('../app/quote-conversation');
const {LivePlayer,liveSpeechRequest,quoteTemplates,templates}=require('../app/live-voice');
const {generationInput}=require('../app/speech-text');
const {makeParser,boardVoiceLink}=require('../live-board');
const {createCommentClassifier}=require('../app/live-comment-intent');
const {routeComment,LiveCommentContext}=require('../app/live-comment-context');
const {DatabaseSync}=require('node:sqlite');
const random=(seed=198)=>()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);

test('只传报价侧重点和已确认的品牌，不传原留言；判断方式不改变查价入参',t=>{
  const db=new DatabaseSync(require('node:path').join(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
  t.after(()=>db.close());
  const parse=makeParser(db,{today:()=>new Date(2026,11,20)});
  const catalog=db.prepare("SELECT DISTINCT s.name,b.name brand FROM series s JOIN brands b ON s.category=b.category AND s.brand_id=b.id WHERE s.category='passenger'").all();
  const classify=createCommentClassifier({catalog});
  const board=boardVoiceLink(()=>null,(_,room,data)=>{sent=data;return true});
  board.receive({type:'room',room:'r'});
  let i=0,sent;
  for(const [text,focus,brand] of [['20年长安逸动五万公里多少钱','ask','长安'],
    ['20年大众朗逸6万公里收多少','collect','大众'],['18年的帕萨特330现在卖多少钱','sell'],
    ['24年天籁悦享版还值多少','value'],['21 年 途昂',undefined]]){
    const ctx=new LiveCommentContext({classify});ctx.session('r');
    const e={id:++i,room:'r',name:'观众',userId:'a',text};
    const parsed=parse(e),original=structuredClone(parsed.job.input);
    const r=routeComment(e,ctx.observe(e,parsed),parsed,parse);
    assert.equal(r.route,'quote',text);assert.equal(focusOf(text),focus);
    assert.deepEqual(r.parsed.job.input,original);
    assert(board.prepare({...r.parsed.job,low:2,high:3},0));
    assert.equal(sent.quoteFocus,focus);assert.equal(sent.spokenBrand,brand);
    assert.equal(sent.supplement,undefined);assert(!JSON.stringify(sent).includes(text));
  }
});

test('组句时用七次以内的结构记录，不记人车、价格或原评论，跨句不连续套同一个收车价',()=>{
  const rng=random(),recent=[],used=new Set(),lines=[];
  for(let i=0;i<480;i++){
    const focus=['value',undefined,'ask','collect','sell'][i%5];
    const event={name:'小赵',series:'逸动',spokenBrand:'长安',year:2020,quoteFocus:focus,
      ...(i%3===1?{mileage:6,approximate:true}:{})};
    const {text,context}=plan(event,'二到二点六万',event.name,recent,rng,n=>n);
    assert.equal(text.split('小赵，').length,2);
    assert.equal(text.replace('小赵，',''),context);
    assert.equal(context.split('逸动').length,2);assert.equal(context.split('两万到两万六').length,2);
    assert.doesNotMatch(text,/那你那辆|现在.{0,5}现在|是吧？.*吧。|，。|undefined|[{}]/);
    assert.equal(text.includes('公里'),!!event.mileage);
    if(event.mileage)assert(text.includes('六万多公里'));
    assert.match(text,/^小赵，.*二零年的长安逸动.*两万到两万六/);
    if(text.includes('收车价'))assert(!lines.at(-1)?.includes('收车价'));
    if(text.includes('？'))assert(text.startsWith('小赵，')&&text.indexOf('？')<text.indexOf('两万到两万六'));
    if(recent.at(-1).id==='echo'){assert.ok(focus);used.add(focus)}
    assert.ok(recent.length<=7);
    assert.doesNotMatch(JSON.stringify(recent),/小赵|逸动|长安|二零年|两万|六万/);
    lines.push(text);
  }
  assert.deepEqual(used,new Set(['value','ask','collect','sell']));
  assert(lines.every(l=>l.includes('长安逸动')));
  assert(lines.some(l=>!l.includes('大概')&&!l.includes('差不多')));
  assert(lines.every(l=>l.includes('收')));
});

test('只标准化计划好的首句称呼，车名、金额和昵称同字时不误读；昵称不写入下一轮资料',async()=>{
  const jobs=[],answers=[],rng=random(111),ref={viewer:'v'};
  const library={reference:{id:'male'},scenes:{quote:{enabled:true,rows:[]},intro:{enabled:false,rows:[]},welcome:{enabled:false,rows:[]}}};
  const p=new LivePlayer({rng,report(){},abort(){},wakeIn:()=>()=>{},ident:()=>String(jobs.length+1),
    synth:(...args)=>{jobs.push(liveSpeechRequest(library,{},...args));return new Promise(()=>{})},
    answered:v=>answers.push(v)});
  p.update(library);p.setAuto(true);p.live('r');
  for(let i=1;i<=90;i++){
    p.cue('quote','r',{id:i,ref,name:'小🙂青23',series:'宝马7系(进口)',low:1.99,high:2.83});
    const job=jobs.at(-1);
    const speech=generationInput(job.text,'quote',job.viewerName,null,job.nameAt).text;
    assert(speech.includes('进口宝马7系'));
    assert.equal(job.nameAt,0);
    assert(speech.includes('两万到两万八'));
    assert.equal(speech.includes('小青二三'),job.nameAt>=0);
    assert.equal(job.reference,'male');assert.equal(job.quoteId,i);
    if(i===90){
      p.playbackFinished({scene:'quote',slot:p.slots.get(i)});
      assert.equal(answers.length,1);
      assert.equal(answers[0].answer,job.text.replace(/小青23(?:老板)?，/u,''));
      break;
    }
  }
  assert.equal(answers.length,1);
  assert.equal(generationInput('奥迪Q3，能收个十万吧。','quote','奥迪Q3',null,-1).text,'奥迪Q三，能收个十万吧。');
});

test('旧的十句原样升级；改过、调序、删过的整套模板不换；无姓名和匿名残片也照常报价',()=>{
  const old=['你这台{车系}，咱们现在大概能收个{价格}。','{车系}是吧？这车我们收的话，差不多{价格}。',
    '大概{价格}，你这台{车系}，收回来差不多就这个数。','你问的{车系}我给你看了，收车大概在{价格}左右。',
    '要是现在卖，你这辆{车系}大概能收{价格}。','像你这款{车系}，咱们收回来，大概也就是{价格}这么个价。',
    '{车系}我这边看了下，大概能收个{价格}。','你这台{车系}，咱们说收车价的话，差不多在{价格}左右。',
    '这辆{车系}，我看差不多是{价格}，说的是收车价。','咱们这边收{车系}，现在大概能给到{价格}。'];
  assert.equal(quoteTemplates(old),templates);
  assert.equal(quoteTemplates(legacyTemplates.slice()),templates);
  const edited=legacyTemplates.with(0,'{车系}，收回来能给{价格}。');
  assert.equal(quoteTemplates(edited),edited);
  for(const t of [old.slice(0,8),old.toReversed(),old.with(4,old[4]+'自定义')])assert.equal(quoteTemplates(t),t);
  for(const [name,display] of [['','🐱'],['黄','黄*****'],['直播观众','直播观众']]){
    const recent=[],rng=random(42);
    for(let i=0;i<2;i++){
      const r=plan({name:display,series:'朗逸'},'六万',name,recent,rng,()=>assert.fail('unexpected name'));
      assert.equal(r.nameAt,-1);assert.match(r.text,/六万/);assert.match(r.context,/朗逸/);
      assert.match(r.text,/朗逸/);
    }
  }
});

test('真人首报读明确的车型、年款和里程，既不复读整段留言，也不念平台随机选中的配置',t=>{
  const db=new DatabaseSync(require('node:path').join(__dirname,'../app/catalog-seed.sqlite'),{readOnly:true});
  t.after(()=>db.close());
  const parse=makeParser(db,{today:()=>new Date(2026,11,22)});
  let packet;
  const link=boardVoiceLink(()=>null,(_,room,data)=>{packet=data;return true});
  link.receive({type:'room',room:'r'});
  const recent=[],rng=random(47);
  for(const [i,[text,expected,km]] of [
    ['17年宝来手动值多少钱','一七年的手动挡宝来',''],
    ['吉利星瑞25款1万公里','二五款吉利星瑞','一万公里'],
    ['18款19年上牌朗逸开了8万公里','一八款、一九年上牌的朗逸','八万公里'],
    ['18年奔驰E300L 8万公里','一八年的奔驰E300L','八万公里'],
    ['19的glc260黑色7万多公里13万','一九年的奔驰GLC260','七万多公里'],
    ['18年宝马320Li 3万公里','一八年的宝马320Li','三万公里'],
    ['21年宝马5系6万公里','二一年的宝马5系','六万公里'],
    ['20年帕萨特330 9万公里','二零年的帕萨特330','九万公里'],
    ['23款 别克 GL8 653T 8万公里','二三款别克GL8 653','八万公里'],
    ['17年的吉利博瑞1.8T跑了10万公里还值多少','一七年的吉利博瑞一点八T','十万公里'],
    ['18年思域自动空调8万公里','一八年的思域','八万公里']
  ].entries()){
    const {job}=parse({id:i+1,name:'小陈',text,room:'r'});assert(job,text);
    const card={...job,low:3,high:4},input=structuredClone(job.input);
    assert(link.prepare(card,0));assert.deepEqual(card.input,input);
    assert.equal(facts(packet).vehicle,expected,text);assert.equal(facts(packet).km,km,text);
    const line=plan({...packet,text:'不要读原文'},'三到四万','小陈',recent,rng,name=>name).text;
    assert(line.startsWith('小陈，'),line);assert.equal(line.split('小陈').length,2);
    assert(line.indexOf(expected)>0&&line.indexOf(expected)<line.indexOf('三万到四万'),line);
    assert.equal(line.includes('公里'),!!km,line);
    if(km)assert(line.indexOf(expected)<line.indexOf(km)&&line.indexOf(km)<line.indexOf('三万到四万'),line);
    assert.doesNotMatch(line,/不要读原文|默认|自动空调|风尚|时尚型|13万|[啊呀啦呢]$/u);
    assert(link.prepare({...card,input:{...card.input,modelId:'other'}},1,true));
    assert(!packet.modelYear&&!packet.spokenSeries&&!packet.spec,'改款后不能沿用前一辆的型号');
  }
});
