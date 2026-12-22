'use strict';
(function(root){
const amount=typeof module!=='undefined'&&module.exports?require('./quote-amount'):root.QuoteAmount;

// Pass an intent, never the raw comment, to the announcer. This is only used
// after routing and valuation. It cannot select a vehicle or change a price.
function focusOf(raw){
  const s=String(raw||'').replace(/\s/g,'');
  if(/收(?:车)?(?:价|多少|多钱|几万)|(?:多少(?:钱)?|多钱)收/u.test(s))return 'collect';
  if(/(?:能|想|要|打算|现在|准备|出手|还想)卖|卖(?:多少|多钱|几万|个什么价|啥价)|想出手/u.test(s))return 'sell';
  if(/值(?:多少|多钱|几万|几个)|什么行情|啥行情/u.test(s))return 'value';
  if(/多少钱|什么价|啥价|估个价|估一下/u.test(s))return 'ask';
}

function spokenYear(year){
  if(!Number.isInteger(year)||year<1900||year>=2100)return '';
  if(year===2000)return '两千年的';
  const digits=String(year),short=digits.slice(2);
  const say=year<2000||short[0]===short[1]?digits:short;
  return say.replace(/\d/g,d=>'零一二三四五六七八九'[d])+'年的';
}

// Compatible clauses rather than complete scripts. Every path binds the
// vehicle and the already-rounded amount once. A purchase is NOT a bid.
const offers=[
  ['estimate','收的话，我估计能有{价格}。','if'],
  ['about','现在收差不多{价格}。','now'],
  ['think','我看能收个{价格}。','take'],
  ['soft','我们收的话，{价格}吧。','if'],
  ['around','收车价在{价格}左右。','label'],
  ['rough','咱们这边收，大概能到{价格}。','here'],
  ['expect','要是卖给我们，能有{价格}吧。','sell'],
  ['figure','按现在的收车价算，应该在{价格}。','label'],
  ['give','我们这边估计能给到{价格}。','give'],
  ['back','要是收回来，我估计得有{价格}。','back'],
  ['more','我觉得能收{价格}这么个价。','take']
];
const figures=[
  ['soft','{价格}吧'],['think','我看能有{价格}'],['around','{价格}左右'],
  ['estimate','我估计在{价格}'],['about','差不多{价格}'],['rough','大概{价格}']
];
const shortOffers=[
  ['soft','能收个{价格}吧。','take'],
  ['around','能收{价格}左右。','now'],
  ['think','我看能收{价格}。','take'],
  ['rough','大概收{价格}。','now'],
  ['give','我们能给到{价格}吧。','give']
];
// These are examples for the editable list. Saving a custom list keeps the
// literal template contract; it does not train or rewrite the user's phrases.
const legacyTemplates=[
  ...offers.slice(0,8).map(([,offer],i)=>['{车系}，','这款{车系}，','这辆{车系}，','{车系}是吧？',
    '你问的那辆{车系}，','像这种{车系}，','{车系}，','你这辆{车系}，'][i]+offer),
  figures[0][1]+'，这是你那台{车系}的收车价。',
  figures[4][1]+'。你这辆{车系}，我说的是收车价。'
];

// Weight the actual moves, not just the index of a sentence. Keep only
// structural keys, never a previous viewer, price, car name or comment.
function pick(rows,rng){
  const eligible=rows.filter(r=>r.weight>0);
  let x=rng()*eligible.reduce((n,r)=>n+r.weight,0);
  return eligible.find(r=>(x-=r.weight)<0)||eligible.at(-1);
}
function choose(values,key,recent,rng){
  const fresh=values.filter(([id])=>!recent.slice(-2).some(r=>r[key]===id));
  const pool=fresh.length?fresh:values.filter(([id])=>recent.at(-1)?.[key]!==id);
  const options=pool.length?pool:values;
  return options[Math.min(options.length-1,Math.floor(rng()*options.length))];
}
// The same phrase can come from the start of one plan and the end of the
// next. Consider how the last turns sounded, independently of their layout.
function varied(choices,recent,rng){
  const cost=([word,,basis])=>{
    let n=0;
    for(const [i,r] of recent.entries()){
      const age=recent.length-i;
      if(word&&word===r.money)n+=age<=2?6/age:.6/age;
      if(basis&&basis===r.basis)n+=age<=2?9/age:1/age;
    }
    return n;
  };
  const best=Math.min(...choices.map(cost));
  const pool=choices.filter(c=>cost(c)===best);
  return pool[Math.min(pool.length-1,Math.floor(rng()*pool.length))];
}
function readableName(name,display){
  if(!name||['直播观众','没有昵称','匿名观众','匿名用户'].includes(name))return '';
  return name.length===1&&/[*＊]/u.test(display)?'':name;
}
// The board only forwards facts attributed to this viewer. In particular,
// do not read registration, trim or mileage from the provider's defaults.
function facts(event){
  const model=amount.spokenSeries(event.spokenSeries||event.series).replace(/^(.+?)[(（]进口[）)]$/u,'进口$1');
  const brand=event.spokenBrand&&!model.includes(event.spokenBrand)?event.spokenBrand:'';
  const registration=spokenYear(event.year);
  const modelYear=spokenYear(event.modelYear).replace(/年的$/u,'款');
  const age=registration&&modelYear&&event.year!==event.modelYear?
    modelYear+'、'+registration.replace(/年的$/u,'年上牌的'):registration||modelYear;
  const spec=event.spec&&!model.toLowerCase().includes(event.spec.toLowerCase())?event.spec:'';
  const badge=spec.replace(/^(\d)\.(\d)([TL])$/u,(_,a,b,c)=>'零一二三四五六七八九'[a]+'点'+'零一二三四五六七八九'[b]+c);
  const car=brand+model;
  const vehicle=age+(/挡$/u.test(badge)?badge+car:car+badge);
  return {vehicle,car,age,badge,model,series:amount.spokenSeries(event.series),km:amount.mileageText(event.mileage,event.approximate)};
}
const bids=[
  ['collect','我们收的话大概能给{价格}。','if'],
  ['value','我看现在能收个{价格}。','now'],
  ['about','差不多能收{价格}。','take'],
  ['around','收车价大概在{价格}左右。','label'],
  ['here','咱们这边估计能收{价格}。','here'],
  ['rough','我估计能收{价格}左右。','take'],
  ['market','按现在的行情能收个{价格}。','now'],
  ['soft','这车收回来差不多{价格}。','back'],
  ['figure','收车的话我看差不多{价格}。','if']
];
// The editor displays examples, not the generator's history. Preserve
// existing edited lists; only migrate an exact copy of the old examples.
const templates=[
  ...bids.map(([,offer],i)=>['你这台','你说的那辆','','这台','你那辆','你这辆','这辆','','你问的那台'][i]+
    '{车系}'+(i===2?'是吧？':'，')+offer),
  '你那辆{车系}现在能卖多少钱？差不多能收{价格}。'
];
function plan(event,spoken,name,recent,rng,callViewer){
  if(event.idle)return ambientPlan(event,spoken,name,recent,rng,callViewer);
  const {vehicle,km,age}=facts(event);
  const [noun,subject]=choose([['you','你这台'],['that','你那辆'],['plain',''],['say','你说的这台'],
    ['short','这辆'],['your','你这辆']], 'noun',recent,rng);
  const [verb,driven]=choose([['run','跑了'],['drive','开了'],['now','现在跑了']], 'verb',recent,rng);
  const focus={collect:'能收多少',sell:'能卖多少钱',value:'还值多少',ask:'什么价'}[event.quoteFocus];
  const ask=!recent.slice(-2).some(t=>t.question);
  const moves=[{id:'describe',weight:4},{id:'confirm',weight:ask?2:0},
    {id:'echo',weight:ask&&focus?3:0},{id:'distance',weight:km?2:0},
    {id:'look',weight:!km?2:0}];
  for(const move of moves)if(recent.at(-1)?.id===move.id)move.weight*=.2;
  const {id}=pick(moves,rng);
  const subjectCar=subject+vehicle;
  const question=id==='echo'||id==='confirm';
  let first=subjectCar+(km?driven+km:'');
  if(id==='echo')first+=focus+'？';
  else if(id==='confirm')first+=(rng()<.5?'是吧？':'对吧？');
  else if(id==='distance')first=subjectCar+(rng()<.5?'跑到':'开到')+km+'了，';
  else if(id==='look')first='我看了下你这台'+vehicle+'，';
  else first+='，';
  const [money,offer,basis]=varied(bids.filter(([key,,type])=>
    !(first.includes('现在')&&type==='now')&&!(id==='look'&&/^(?:value|figure)$/u.test(key))&&
    !(id==='echo'&&event.quoteFocus==='collect'&&type==='if')),recent,rng);
  const answer=offer.replace('{价格}',()=>amount.chatPrice(spoken));
  const call=readableName(name,event.name)?callViewer(name):'';
  const context=first+answer;
  recent.push({id,noun,verb:km?verb:null,money,basis,place:call?'lead':'none',question,year:!!age,km:!!km});
  if(recent.length>7)recent.shift();
  return {text:(call?call+'，':'')+context,context,nameAt:call?0:-1,delivery:question?'confirm':'chat'};
}

// The existing idle-cache narration has no actual comment to read back.
function ambientPlan(event,spoken,name,recent,rng,callViewer){
  const last=recent.at(-1),prior=recent.slice(-3);
  const km=amount.mileageText(event.mileage,event.approximate);
  const year=spokenYear(event.year),price=amount.chatPrice(spoken);
  const focus=event.quoteFocus;
  const question={collect:'能收多少',sell:'现在能卖多少',value:'还值多少钱',ask:'现在什么价'}[focus];
  const moves=[
    {id:'short',weight:3}, {id:'price',weight:3}, {id:'look',weight:1.7},
    {id:'car',weight:2}, {id:'basis',weight:focus==='collect'?4:1.5},
    {id:'mileage',weight:km?3:0}, {id:'driven',weight:km?1.8:0},
    {id:'sell',weight:focus==='sell'?4:0},
    {id:'echo',weight:question&&!prior.some(r=>r.question)?(focus==='ask'?2:4):0}
  ];
  for(const move of moves){
    if(last?.id===move.id)move.weight=0;
    else if(prior.some(r=>r.id===move.id))move.weight*=.18;
    // Avoid a run of car-first openings even if a different clause follows.
    if(last?.carFirst&&['short','car','driven','echo'].includes(move.id))move.weight*=.14;
    if(last?.km&&['mileage','driven'].includes(move.id))move.weight*=.22;
    if(move.id==='price'&&!prior.some(r=>r.id==='price')&&prior.length===3)move.weight*=2.2;
  }
  const {id}=pick(moves,rng);
  const withKm=id==='mileage'||id==='driven';
  const withYear=!!year&&rng()<(withKm ? .26 : last?.year ? .38 : .72);
  const brand=event.spokenBrand;
  const useBrand=brand&&!event.series.startsWith(brand)&&!withKm&&rng()<(withYear ? .38 : .7);
  // The catalogue suffix is meaningful, but parenthesized labels are not
  // a sentence. Keep the qualifier rather than treating it as a direction.
  const model=event.series.replace(/^(.+?)[(（]进口[）)]$/u,'进口$1');
  const vehicle=(withYear?year:'')+(useBrand?brand:'')+model;
  const [noun,subject]=choose([['your','这款'],['that','你那辆'],['this','这辆'],['plain','']], 'noun',recent,rng);
  const car=subject+vehicle;
  const echo=id==='echo';
  const confirm=!last?.question&&((id==='car'&&rng()<.36)||(id==='mileage'&&rng()<.5));
  const numberOnly=['price','sell','basis'].includes(id)||(echo&&focus==='collect');
  const endings=numberOnly?figures:id==='short'?shortOffers:offers.filter(([k])=>
    !(id==='look'&&['think','more'].includes(k))&&!(k==='expect'&&(echo||withKm))&&
    !(confirm&&['soft','expect'].includes(k))&&!(echo&&question.includes('现在')&&['about','figure'].includes(k)));
  const [money,phrase,source]=varied(endings,recent,rng);
  // Build *thoughts*, not fields separated by punctuation. A verb and
  // its number are one unit. A real question, a finished observation or
  // a change from price to explanation can carry a breath.
  // The editor's sample list is part of the saved-template migration
  // contract. Phrase the automatic offer as one predicate; leave that list
  // and all custom text alone.
  const offer=source==='here'?'咱们这边大概能收{价格}。':
    source==='label'&&money==='figure'?'现在的收车价应该在{价格}。':phrase;
  const spokenPrice=offer.replaceAll('，','').replace('{价格}',()=>price);
  // "我看" is a clause opener, not a suffix for "我们收下来".
  const fullEstimate=money==='think'||money==='estimate';
  const questionLead=confirm||echo;
  let first='',answer='',delivery='chat',basis=source;
  switch(id){
    case 'short':
      answer=vehicle+spokenPrice;delivery='brief';break;
    case 'price': {
      // For a price label, keep the registration year and model as one
      // noun phrase rather than nesting two successive 的 constructions.
      const priced=withYear?year.slice(0,-1)+vehicle.slice(year.length):'你那辆'+vehicle;
      const tail=varied([
        [null,'这是'+priced+'的收车价。','label'],
        [null,vehicle+'我们现在收回来也就这个数。','back'],
        [null,'你这辆'+vehicle+'卖给我们差不多就这个价。','sell'],
        [null,'你问的那台'+vehicle+'咱们这边就收这个价。','here'],
        ...(km&&!withYear?[[null,'你那台'+vehicle+'我是按'+km+'估的收车价。','label']]:[])
      ].filter(t=>t[2]!=='sell'||money!=='about'),recent,rng);
      first=spokenPrice+'，';answer=tail[1];basis=tail[2];delivery='amount';break;
    }
    case 'mileage': {
      const distance=(rng()<.5?'跑了':'开了')+km;
      if(questionLead){
        first=distance+'是吧？';
        answer=(subject==='你那辆'?'':'那')+subject+vehicle+spokenPrice;
      }else{
        // Place the mileage next to its car, not next to the caller's name.
        first=withYear?subject+vehicle+distance+'，':distance+'的'+vehicle+'，';
        answer=spokenPrice;
      }
      break;
    }
    case 'driven': {
      const distance=(rng()<.5?'跑了':'开了')+km;
      first=(subject||'你这辆')+(withYear?vehicle+distance:distance+'的'+vehicle)+'，';
      answer=spokenPrice;break;
    }
    case 'sell':
      basis=last?.basis==='sell'||(last?.basis!=='take'&&rng()<.5)?'take':'sell';
      if(basis==='take'){
        first=subject+vehicle+'要是现在出手，';
        answer=(fullEstimate?'收的话':'我们收下来')+spokenPrice+'。';
      }else{
        first=subject+vehicle+'现在卖给我们，';
        answer=spokenPrice+'。';
      }
      break;
    case 'echo':
      first=vehicle+question+'？';
      answer=spokenPrice+(numberOnly?'。':'');if(numberOnly)basis='take';
      break;
    case 'look':
      first=rng()<.5?'你问的那台'+vehicle+'我看了一下，':'我看了下你这辆'+vehicle+'，';
      answer=spokenPrice;break;
    case 'basis': {
      const intro=varied([
        [null,'咱们这边收的话','if'],
        [null,'按收车价算','label'],
        [null,'我们现在收一辆','now']
      ],recent,rng);
      basis=intro[2];
      if(basis==='now'){
        if(fullEstimate){
          first=(subject||'你这辆')+vehicle+'现在收回来，';
          answer=spokenPrice+'。';
        }else answer=intro[1]+vehicle+(money==='soft'||money==='around'?'也就':'')+spokenPrice+'。';
      }
      else{
        first=subject+vehicle+intro[1]+'，';
        answer=spokenPrice+'。';
      }
      break;
    }
    case 'car':
      if(questionLead)first=car+'是吧？';
      else if(rng()<.42)first=car+'啊，';
      // A shift in viewpoint (your car / my offer)
      // can be an actual breath. A noun followed by its verb is not one.
      else first=car+(/^(?:我|咱们)/u.test(spokenPrice)&&subject?'，':'');
      answer=spokenPrice;break;
  }
  if(questionLead)delivery='confirm';
  // Vary the position, not whether a first quote addresses its viewer.
  // Only a complete question or a complete price can precede a call-out.
  const available=readableName(name,event.name)&&!event.reprice?.continuation&&!event.supplement?.continuation;
  const middle=(questionLead||id==='price'&&answer.startsWith('你'))&&last?.place!=='middle';
  const place=!available?'none':middle?'middle':'lead';
  const label=place==='none'?'':callViewer(name)+'，';
  const nameAt=!label?-1:place==='lead'?0:first.length;
  const text=(place==='lead'?label:'')+first+(place==='middle'?label:'')+answer;
  recent.push({id,place,money,noun,km:withKm||!!(km&&answer.includes(km)),year:withYear,question:questionLead,basis,
    carFirst:place!=='lead'&&['short','car','driven','echo'].includes(id)});
  if(recent.length>7)recent.shift();
  return {text,context:first+answer,nameAt,delivery};
}
const api={plan,templates,legacyTemplates,focusOf,spokenYear,readableName,facts};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.QuoteConversation=api;
})(globalThis);
