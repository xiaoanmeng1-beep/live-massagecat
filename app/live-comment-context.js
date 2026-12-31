'use strict';

const OTHER_COMMENT_LIMIT=15;
const {stripZeroClaims}=require('./voice-keywords');
const {canIdentify}=require('./live-model-match');
const {spokenSeries}=require('./quote-amount');
const {focusOf}=require('./quote-conversation');
const {offerOf,priceDetail,trimInfo}=require('./live-price-dialog');
const {repeatsSeries,correctedDetail}=require('./live-trim-correction');
const clone=value=>value==null?null:structuredClone(value);
const questionKey=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s,。!?]/gu,'');
function seriesChoice(text,options){
  if(!options)return;
  const key=questionKey(text).replace(/^(?:不是[^是]+是|我说的是|说的是|我的是|是)/u,'').replace(/(?:那款|这款|的|款|啊|呀|呢|哈)+$/u,'');
  for(const name of options.choices){
    for(const prefix of [name,name.slice(options.base.length)]){
      const part=questionKey(prefix);
      if(!part||!key.startsWith(part))continue;
      const badge=key.slice(part.length);
      if(!badge||/^\d{3}(?:tsi|tfsi|thp|turbo|t)?$/u.test(badge))return {name,badge};
    }
  }
}
function withSeries(original,{base},{name,badge}){
  const at=original.indexOf(base);
  if(at<0)return original;
  const tail=original.slice(at+base.length);
  // Replacing a badge must not eat the odometer or append two badges.
  const rest=badge?tail.replace(/^\s*\d{3}(?:tsi|tfsi|thp|turbo|t)?(?![\d.]|\s*(?:公里|元|万|km))/iu,''):tail;
  return original.slice(0,at)+name+' '+badge+' '+rest;
}
const asksToSell=text=>/卖车|能卖|卖多少|收车价|卖给|收多少|还能值|还值多少|能值多少|车商给我/u.test(text);
const conditionPatterns=[
  ['airbag','气囊',/气囊/u],
  ['accident','事故',/事故|碰撞|撞过|撞到过|撞坏|撞了|追尾|撞(?:上|到)?(?:什么)?(?:政府|道路|路边|高速)?(?:防?护栏|隔离带|电线杆)/u],
  ['structure','结构件',/大梁|纵梁|[abcABC]柱|梁柱|切割|一大套/u],
  ['water-fire','水泡火烧',/水泡|泡水|火烧|自燃/u],
  ['water-ingress','进水',/进(?:了|过)?水(?!管|口|阀)|水淹|被淹/u],
  ['insurance','出险维修',/出险|维修记录|维修费|修车费|理赔/u],
  ['door','车门维修',repairOf('车门|前门|后门|门')],
  ['engine','发动机维修',repairOf('发动机')],
  ['transmission','变速箱维修',repairOf('变速箱')],
  ['bumper-lamp','保险杠大灯',repairOf('保险杠|前杠|后杠|大灯|尾灯|灯')],
  ['body','车身维修',repairOf('翼子板|叶子板|机盖|引擎盖|水箱框架|后备箱盖|尾门|后围板|盖板|前脸(?!一套)|前嘴(?!一套)')],
  ['front','前部维修',/前(?:嘴|脸)(?:换了|换过)?一(?:大)?套/u],
  ['modified','改装',/改装/u],
  ['scratch','剐蹭划痕',/[剐刮]蹭|擦碰|划痕|划伤|刮伤/u],
  ['paint','喷漆钣金',/[噴喷](?:过|了)?漆|补(?:过|了)?漆|钣金/u]
];

function repairOf(parts){
  const verb='(?:换过|换了|更换|修过|修了|维修|大修)';
  return new RegExp(verb+'.{0,8}(?:'+parts+')|(?:'+parts+')(?:都|也|有|被|曾经|刚|之前){0,2}'+verb,'u');
}
function affirmative(mention){
  const text=stripZeroClaims(mention.text)
    .replace(/(?:从来没有|从未|没有|没|无|未|不曾|不是)(?:发生过?|有过|有|过)?(?:进(?:过|了)?水|被淹|水淹)/gu,'')
    .replace(/(?:没有|没|无|未|从未|零|0)(?:发生过?|有过|有|过|什么|任何|明显|大|小)*(?:[剐刮]蹭|擦碰|划痕|划伤|刮伤)(?:过)?/gu,'')
    .replace(/(?:从来没有|从未|没有|没|无|未|不曾|不是)(?:发生过?|出过|出|做过)?(?:重大?|大小|大|严重)?(?:事故|出险|理赔|追尾|碰撞|撞过|撞到过|撞坏|撞了|撞|改装|泡水|水泡|火烧|[噴喷](?:过|了)?漆|补(?:过|了)?漆|钣金|维修|大修|更换|换过|换|修过|修)(?:车|过|记录)?/gu,'')
    .replace(/(?:安全)?气囊(?:都|也)?(?:没有|没|未)(?:爆过?|弹出过?|弹过?|开过?)/gu,'');
  // A count in a trim description is equipment, not evidence of a crash.
  // Leave the full clause intact when it also describes a deployment/repair.
  if(mention.kind==='airbag'&&!/爆|炸|弹|撞|换|修|事故|开过|损坏|破了|打开/u.test(text)&&
      /(?:[零一二两三四五六七八九十双多\d]+\s*个?|配备|配有|标配|带)\s*(?:安全)?气囊/u.test(text))return false;
  return conditionPatterns.find(([kind])=>kind===mention.kind)?.[2].test(text);
}

// Store what the viewer actually wrote, including negation and hypothetical
// questions. A mention is NOT a confirmed accident, nor a price deduction.
function conditionMentions(event){
  const clauses=String(event.text||'').split(/[，,。；;！？!?\n]/u).map(s=>s.trim()).filter(Boolean);
  return clauses.flatMap(text=>conditionPatterns.filter(([, ,re])=>re.test(text))
    .map(([kind,label])=>({kind,label,text,commentId:event.id})));
}

// Do not compare the displayed title: the price provider may rename a trim.
// Compare the selection sent to the quote service. Omitted mileage/city are
// parser defaults, not a request to reprice a car with different details.
function sameSelection(job,old){
  const q=job?.input,p=old?.input;
  if(!q?.modelId||!p||q.modelId!==p.modelId||q.registration!==p.registration)return false;
  return (q.mileage===p.mileage||/未写里程/.test(job.reason))&&
    ((q.cityId===p.cityId&&q.provinceId===p.provinceId)||/未写城市/.test(job.reason));
}

class LiveCommentContext {
  constructor({classify}){
    this.classify=classify;this.room='';this.generation=0;this.serial=0;
    this.viewers=new Map();this.seen=new Set();this.recent=[];this.pendingIds=new Map();
  }
  session(room){
    room=String(room||'');
    if(room===this.room)return;
    this.room=room;this.generation++;this.viewers.clear();this.seen.clear();this.recent=[];this.pendingIds.clear();
  }
  observe(event,parsed){
    if(!event?.room||event.room!==this.room||!String(event.text||'').trim()
      ||(event.type&&event.type!=='comment')||(event.origin&&event.origin!=='live'))return null;
    const key=String(event.eventId||event.id||'');
    if(key&&this.seen.has(key))return null;
    const analysis=this.recordTurn(event,parsed);
    if(key){
      this.seen.add(key);
      if(this.seen.size>4096)this.seen.delete(this.seen.values().next().value);
    }
    return analysis;
  }
  recordTurn(event,parsed){
    const viewer=String(event.userId||'').trim();
    if(viewer)for(const [key,item] of this.pendingIds)
      if(event.id>item.event.id&&++item.intervening>=OTHER_COMMENT_LIMIT)this.pendingIds.delete(key);
    // Only a known different sender proves an "other viewer" comment. A
    // missing ID is reported as such, never guessed from a masked nickname.
    for(const [id,state] of this.viewers){
      if(!viewer||id===viewer)continue;
      if(++state.otherComments>=OTHER_COMMENT_LIMIT)this.viewers.delete(id);
    }
    if(viewer)this.recent=this.recent.filter(r=>r.viewer===viewer||++r.others<OTHER_COMMENT_LIMIT);
    let previous=viewer?this.viewers.get(viewer):null;
    let intent=this.classify(event,parsed);
    const vehicleHint=intent.evidence?.vehicleHint;
    const separate=/(?:另(?:外)?一|换了?一|还有一|再问一)(?:台|辆|个车)|朋友的车|换个车/u.test(event.text);
    // A viewer may alternate between e.g. a 1.6 and a 1.4T. Only an explicit
    // match can recall the other quote, never a name, pronoun or brand alone.
    if(!separate&&viewer&&parsed?.ok&&intent.evidence?.hasWrittenYear&&!sameSelection(parsed.job,previous?.lastQuote)){
      const hit=this.recent.find(r=>r.viewer===viewer&&sameSelection(parsed.job,r.quote));
      if(hit)previous={...hit.state,otherComments:hit.others};
    }
    const background=intent.background&&previous?.topic.category===2;
    const need=previous?.need;
    const chosen=seriesChoice(event.text,need?.seriesOptions);
    const corrected=correctedDetail(need,event.text);
    const revision=!need&&!separate&&!intent.vehicleComparison&&seriesChoice(event.text,previous?.topic.seriesOptions);
    const yearOnly=need&&/^(?:我说的|说错了|改成|上牌(?:年份)?|年份)?[，, ]*[是在]?(?:19|20)?[0-9一二三四五六七八九零〇]{2}[年款](?:\d{1,2}月)?(?:上牌)?[的啊呀哈，,。！! ]*$/u.test(event.text.trim());
    // A bare "朗逸" after asking for the missing model belongs to the
    // existing mileage/year, not a new car with today's default year.
    const completing=need&&!separate&&!intent.vehicleComparison&&!intent.serviceOnly&&(chosen||corrected||
      (['DATE','NO_YEAR_MATCH'].includes(need.code)&&yearOnly)||
      (!need.seriesOptions&&parsed?.ok&&intent.category!==2&&!intent.evidence?.hasWrittenYear&&!intent.evidence?.hasWrittenMileage)||
      (need.code==='NO_TRIM'&&intent.vehicleDetail&&!intent.evidence?.hasWrittenYear));
    const switchesCar=separate||intent.vehicleComparison===true||(!background&&previous?.topic.vehicleHint&&vehicleHint&&previous.topic.vehicleHint!==vehicleHint)
      ||(parsed?.ok&&previous?.topic.input&&intent.evidence?.hasWrittenYear&&!sameSelection(parsed.job,previous.topic));
    const samePrice=!switchesCar&&sameSelection(parsed?.job,previous?.lastQuote);
    const sameRequest=!switchesCar&&sameSelection(parsed?.job,previous?.topic);
    const hasCar=!!previous?.topic.input;
    const repeatTrim=hasCar&&vehicleHint===previous.topic.vehicleHint&&
      !intent.evidence?.hasWrittenYear&&!intent.evidence?.hasWrittenMileage&&repeatsSeries(event.text,vehicleHint);
    const continues=hasCar&&(!vehicleHint||samePrice||vehicleHint===previous.topic.vehicleHint)&&
      (intent.category!==1||samePrice||sameRequest||repeatTrim||(!parsed?.ok&&!vehicleHint&&!intent.evidence?.hasWrittenYear));
    const conversation=previous?.topic.category!==1&&intent.category===2;
    const follows=!!previous&&!intent.serviceOnly&&(!!revision||!!completing||(!switchesCar&&(intent.category===3||continues||conversation)));
    const current={id:event.id,eventId:event.eventId||'',text:String(event.text)};
    const offer=offerOf(current.text,follows&&hasCar?(previous.buyer?'buy':'sell'):null);
    // Bare offers are only meaningful for a known buyer on this exact
    // topic. Do not turn mileage corrections or a seller's price into bids.
    if(follows&&previous.buyer&&((completing&&!asksToSell(current.text))||
       /^(?:那|这个价|这价)?(?:(?:\d+(?:\.\d+)?(?:万|[wW]|千|块钱?|元)\d*|\d{4,6})(?:左右)?|贵不贵|贵吗|合适吗|值不值|值得入手吗)[呢啊呀？?。!！]*$/u.test(current.text.trim())))
      intent={...intent,purchase:true};
    if(follows&&hasCar&&offer&&!intent.vehicleComparison)
      intent={...intent,purchase:offer.kind==='buy'};
    const buyer=!!(intent.purchase||(follows&&previous.buyer&&intent.category!==1&&
      offer?.kind!=='sell'&&!asksToSell(current.text)));
    const ownMentions=conditionMentions(event);
    // A fresh complete description replaces old damage details. Only
    // fragments inherit the previous description of the same vehicle.
    const oldMentions=follows&&(revision||completing||!(intent.category===1&&parsed?.ok))?previous.conditions:[];
    // Replace the latest statement on each condition, rather than silently
    // turning an earlier hypothetical or correction into a lasting fact.
    const kinds=new Set(ownMentions.map(m=>m.kind));
    const conditions=[...oldMentions.filter(m=>!kinds.has(m.kind)),...ownMentions];
    // Keep negated mentions for corrections, but publish only the same
    // conditions that can actually trigger a price adjustment.
    const specialConditions=[...new Set(conditions.filter(affirmative).map(m=>m.label))];
    const ref={generation:this.generation,room:this.room,viewer,
      topic:follows?previous.ref.topic:++this.serial};
    const before=previous?{
      topic:clone(previous.topic),lastComment:clone(previous.lastComment),
      lastQuote:clone(previous.lastQuote),conditions:clone(previous.conditions),
      otherComments:previous.otherComments,buyer:previous.buyer,
      answered:!!previous.lastQuote?.spoken||previous.turns.some(t=>!!t.answer)
    }:null;
    const topic=follows?previous.topic:{...current,category:intent.category,vehicleHint,
      ...(intent.category===1&&parsed?.ok?{input:clone(parsed.job.input),car:parsed.job.car,
        ...(parsed.job.seriesOptions?{seriesOptions:clone(parsed.job.seriesOptions)}:{}),
        city:parsed.job.city,province:parsed.job.province}:{})};
    // An approximate spoken answer is never a lastQuote. Keep only its
    // subject so an actual value follow-up (not general chat) can use it.
    const estimateFollowup=follows&&previous.estimate&&!previous.lastQuote&&!completing&&
      !intent.vehicleComparison&&!intent.serviceOnly&&!parsed?.ok&&
      /还值|能值|值多少钱|值多少|卖多少|收多少|多少钱能买|多少钱能入|能卖|收车价|入手价|估个价|估一下|卖价|买价/u.test(current.text)
      ?{...previous.estimate,side:buyer?'buy':'sell'}:null;
    const analysis={...intent,...(completing?{fillDetail:need,chosen,corrected}:{}),samePrice:!!samePrice,knownVehicle:follows&&hasCar,
      ...(estimateFollowup?{estimateFollowup}:{}),
      relation:follows?'linked':intent.category===3?'missing-context':'new-question',
      contextStatus:!viewer?'missing-viewer-id':previous?'available':'none',
      interveningOtherComments:previous?.otherComments??null,
      contextRef:viewer?ref:null,context:before,conditions,
      ...(revision?{seriesRevision:revision}:{}),
      ...(repeatTrim&&follows?{repeatTrim:true}:{}),
      specialConditions,needsConditionExplanation:specialConditions.length>0&&
        (intent.category===1||(follows&&topic.category===1)),
      mode:'live'
    };
    const turns=follows?previous.turns.slice():[];
    // Store the transaction side and the actual offer with this turn.
    // A later message may change the side before this request is sent.
    const resetBasis=follows&&!!previous.lastQuote&&
      (trimInfo(current.text,previous.lastQuote)?.conflict||ownMentions.some(affirmative));
    turns.push({...current,buyer,purchase:!!intent.purchase,offer,resetBasis});
    if(viewer){
      // The same active topic and its short-lived car index share one state.
      // Returning to a quoted trim keeps the follow-ups, not just the first turn.
      const state=follows?previous:{};
      if(completing){state.need.filled=true;delete state.need;delete state.estimate;}
      // The 15-comment expiry counts OTHER people, not the viewer's own
      // follow-ups. Keep the opening turn (including its actual reply).
      while(turns.length>3&&turns.reduce((n,t)=>n+t.text.length+(t.answer?.length||0),0)>1600+current.text.length)
        turns.splice(1,1);
      Object.assign(state,{ref,topic,lastComment:current,conditions,turns,
        buyer,
        lastQuote:follows?previous.lastQuote:null,otherComments:0});
      this.viewers.set(viewer,state);
      const recent=this.recent.find(r=>r.viewer===viewer&&r.state.ref.topic===ref.topic);
      if(recent){recent.state=state;recent.others=0;}
    }
    if(!viewer&&event.identityPending&&event.eventId){
      // An opaque playback receipt, NOT a viewer key. There is no history
      // to read until the bridge confirms the exact original message.
      analysis.contextRef=ref;
      const {eventId,id,text,room,name}=event;
      this.pendingIds.set(eventId,{event:{eventId,id,text,room,name},parsed:clone(parsed),ref,intervening:0});
      // One poll of the bridge, also bounded if its connection disappears.
      if(this.pendingIds.size>80)this.pendingIds.delete(this.pendingIds.keys().next().value);
    }
    return clone(analysis);
  }
  bindIdentity({eventId,room,userId},onBound){
    const item=this.pendingIds.get(eventId);
    if(!item||room!==this.room)return;
    this.pendingIds.delete(eventId);
    if(!/^(?:uid:[1-9]\d*|sec:MS4w[\w-]+)$/.test(userId))return;
    const id=item.event.id;
    // A receipt arriving out of sequence must never replace a newer topic.
    if(item.intervening>=OTHER_COMMENT_LIMIT||this.viewers.get(userId)?.lastComment.id>=id)return id;
    const {contextRef:ref}=this.recordTurn({...item.event,userId},item.parsed);
    const state=this.active(ref);
    state.otherComments=item.intervening;
    const turn=state.turns.at(-1);
    turn.receipt=item.ref.topic;
    if(item.answer)turn.answer=item.answer;
    if(item.need)state.need=item.need;
    if(item.estimate)state.estimate=item.estimate;
    if(item.card)this.quote({...item.card,commentContextRef:ref});
    if(item.spoken)this.spoken(id);
    onBound?.(id,item.ref,ref);
    return id;
  }
  pending(ref,id){
    if(!ref||ref.viewer||ref.room!==this.room||ref.generation!==this.generation)return;
    return [...this.pendingIds.values()].find(p=>p.ref.topic===ref.topic&&p.event.id===id);
  }
  active(ref){
    if(!ref||ref.generation!==this.generation||ref.room!==this.room)return null;
    if(!ref.viewer){
      if(!Number.isSafeInteger(ref.topic))return null;
      const matches=s=>s.turns.some(t=>t.receipt===ref.topic);
      for(const state of this.viewers.values())if(matches(state))return state;
      return this.recent.find(r=>matches(r.state))?.state||null;
    }
    const state=this.viewers.get(ref.viewer);
    if(state?.ref.topic===ref.topic)return state;
    // An answer can finish playing after this viewer has switched cars.
    // A room/session/topic reference, never a display name, identifies its turn.
    return this.recent.find(r=>r.viewer===ref.viewer&&r.state.ref.topic===ref.topic)?.state||null;
  }
  answered({ref,id,question,answer}={}){
    const pending=this.pending(ref,id);
    if(pending&&typeof answer==='string'){pending.answer=answer.trim().slice(0,400);return;}
    const state=this.active(ref);
    if(!state||!Number.isSafeInteger(id)||typeof question!=='string'||typeof answer!=='string')return;
    const turn=state.turns.find(t=>t.id===id);
    if(!turn||!answer.trim())return;
    turn.answer=answer.trim().slice(0,400);
  }
  amended({ref,id},quoteId){
    const state=this.active(ref),quote=state?.lastQuote;
    if(!quote||quote.id!==quoteId||quote.spoken||!state.turns.some(t=>t.id===id))return;
    quote.answerId=id;
  }
  awaitDetail(ref,id,code,detailText,seriesOptions){
    const pending=this.pending(ref,id),state=this.active(ref);
    const holder=pending||(state?.lastComment.id===id&&!state.lastQuote?state:null);
    if(!holder)return;
    holder.need={id,code,text:detailText||pending?.event.text||state.lastComment.text,...(seriesOptions?{seriesOptions}:{})};
    return holder.need;
  }
  clearDetail(ref,id){
    const holder=this.pending(ref,id)||this.active(ref);
    if(holder?.need?.id===id)delete holder.need;
  }
  noteEstimate(ref,id,estimate){
    const state=this.pending(ref,id)||this.active(ref);
    if(state&&!state.lastQuote&&(state.event?.id===id||state.lastComment?.id===id))
      state.estimate=estimate;
  }
  // Resolve at send time, not admission: another answer may have finished
  // playing or the 15-comment window may have closed during the wait.
  replyContext({ref,id,discount,purchase}={}){
    const state=this.active(ref);
    if(!state||!Number.isSafeInteger(id))return {};
    const quote=state.lastQuote;
    const priced=quote&&quote.id<id;
    const turn=state.turns.find(t=>t.id===id);
    const facts=priced?quoteFacts(quote):state.changedAt&&id>state.changedAt?
      '同一台车更正了配置，新报价尚未确认，旧价不再适用。':
      state.topic.input&&state.topic.id<id?
      '已提供车型：'+(state.topic.car||state.topic.vehicleHint||'见前文')+'。':'';
    // Keep the root and the most recent complete turns, not the first 240
    // characters of a transcript. Include even unanswered viewer fragments,
    // but never mark an unsent or unplayed draft as an answer.
    const prior=state.turns.filter(t=>t.id<id);
    if(state.topic.id<id&&prior[0]?.id!==state.topic.id)prior.unshift(state.topic);
    // A numbered turn is indivisible. Consecutive questions without a
    // completed playback get no fictitious answer or mismatched next reply.
    const line=s=>s.replace(/[\r\n]+/g,' ').trim();
    const history=prior.map(t=>{
      // An amended card produces one answer, for the latest question.
      // Do not invent a second, already spoken answer for its original turn.
      const answer=t.answer||(quote?.spoken&&quote.answerId===t.id?'已播收车参考价':'');
      return '观众：'+line(t.text)+(answer?'\n   已答：'+line(answer):'');
    });
    let size=history.reduce((n,s,i)=>n+s.length+String(i+1).length+3,0);
    while(history.length>2&&size>1600){
      size-=history[1].length+String(history.length).length+3;
      history.splice(1,1);
    }
    const context=history.map((turn,i)=>(i+1)+'. '+turn).join('\n');
    // The name is part of the first complete spoken sentence. Continue only
    // after an actual answer in this viewer's active topic, not just a card,
    // a question, an unsent draft, an expired topic or a matching nickname.
    const continuation=turn&&prior.some(t=>t.answer||quote?.spoken&&quote.answerId===t.id);
    const dialogue=continuation?{context,continuation:true}:{context};
    const detail=priced&&!discount&&priceDetail({turn,prior,quote});
    if(detail){
      return {...detail,...dialogue,...(purchase?{basis:{series:spokenSeries(quote.seriesName),low:quote.low,high:quote.high}}:{})};
    }
    if((discount||purchase)&&priced){
      // Earlier speech belongs in dialogue, not in the price basis.
      return {facts:discountFacts(quote,purchase),...dialogue,
        basis:{series:spokenSeries(quote.seriesName),low:quote.low,high:quote.high}};
    }
    return {facts,...dialogue};
  }
  // Once a replacement has actually entered the board, the old trim is no
  // longer a price source. A failed request must not re-activate that price.
  invalidTrim(ref,id){
    const state=this.active(ref);
    if(!state||state.lastComment.id!==id||state.lastQuote?.id===id)return;
    state.changedAt=id;
    state.lastQuote=null;
    this.recent=this.recent.filter(r=>r.state!==state);
  }
  correcting(job){
    const change=job?.reprice,state=this.active(job?.commentContextRef);
    if(!change||!state||state.lastComment.id!==job.id)return;
    if(state.lastQuote?.id===job.id)return;
    state.topic={...state.topic,description:change.description,selectionId:job.id,
      input:clone(job.input),car:job.car,vehicleHint:job.seriesName};
    delete state.topic.seriesOptions;
    this.invalidTrim(job.commentContextRef,job.id);
  }
  quote(card){
    let ref=card?.commentContextRef;
    if(!ref||ref.generation!==this.generation||ref.room!==this.room)return false;
    if(!ref.viewer){
      const pending=this.pending(ref,card.id);
      if(pending){pending.card=card;return false;}
      ref=this.active(ref)?.ref;
      if(!ref)return false;
    }
    const state=this.viewers.get(ref.viewer);
    if(!state||state.ref.topic!==ref.topic)return false;
    if(!Number.isFinite(card.low)||!Number.isFinite(card.high))return false;
    if(state.lastQuote&&Number(card.id)<Number(state.lastQuote.id))return false;
    delete state.need;
    if(state.topic.selectionId>card.id||state.changedAt>card.id)return false;
    delete state.estimate;
    delete state.changedAt;
    if(card.input)state.topic={...state.topic,input:clone(card.input),car:card.car,vehicleHint:card.seriesName,
      city:card.city,province:card.province,selectionId:card.id,
      ...(card.seriesOptions?{seriesOptions:clone(card.seriesOptions)}:{}),
      ...(card.reprice?{description:card.reprice.description}:{})};
    if(card.reprice){
      const t=state.turns.find(t=>t.id===card.id);
      if(t){t.resetBasis=false;t.buyer=t.purchase=!!card.conditionQuestion?.purchase;}
    }
    state.lastQuote={id:card.id,answerId:card.conditionQuestion?.id??card.id,car:card.car,seriesName:card.seriesName,
      ...(card.assumedModel?{assumedModel:card.assumedModel}:{}),
      low:card.low,high:card.high,input:clone(card.input),
      question:state.turns.find(t=>t.id===card.id)?.text,
      // The existing quote board chooses prices.good. Parser defaults are
      // request inputs, not facts supplied by this viewer.
      priceBasis:'prices.good',inputSource:'existing-quote-parser',spoken:false};
    // Only one reference per topic; no persistent transcript or global feed.
    this.recent=this.recent.filter(r=>r.state.ref.topic!==ref.topic);
    this.recent.unshift({viewer:ref.viewer,others:state.otherComments,state,quote:state.lastQuote});
    this.recent.length=Math.min(this.recent.length,OTHER_COMMENT_LIMIT+1);
    return true;
  }
  spoken(quoteId){
    for(const p of this.pendingIds.values())if(p.event.id===quoteId){p.spoken=true;return true;}
    for(const state of this.viewers.values())if(state.lastQuote?.id===quoteId){
      state.lastQuote.spoken=true;return true;
    }
    return false;
  }
}

function quoteFacts(card){
  const range=require('./quote-amount').parts(card.low,card.high).join('～');
  return range?(card.assumedModel?'按'+card.assumedModel:spokenSeries(card.seriesName)||'这台车')+'已估价，正常车况收车参考价 '+range+'万，未按本次特殊车况调整。':'';
}

function discountFacts(card,purchase=false){
  const values=require('./quote-amount').parts(card.low,card.high).map(Number);
  if(!values.length)return '';
  const range=purchase&&values.at(-1)<1?values.map(n=>Math.round(n*10000)).join('～')+'元':values.join('～')+'万';
  return (card.assumedModel?'按'+card.assumedModel+'估':spokenSeries(card.seriesName))+'，正常收车'+range;
}

function routeComment(event,analysis,parsed,parse){
  if(analysis.serviceOnly)return {parsed,route:'reply',ref:analysis.contextRef,conditionFollowup:false,purchaseFollowup:false};
  const linked=analysis.relation==='linked',prior=linked?analysis.context:null;
  const text=String(event.text||'').trim();
  let quote=analysis.category===1,question=text;
  // A correction is a new provider lookup, not a generic chat supplement
  // and not a new viewer/topic. Never merge it into a stale price.
  if(prior?.topic.input&&analysis.contextRef?.viewer&&!analysis.vehicleComparison&&
     (!analysis.fillDetail||analysis.fillDetail.code==='NO_TRIM')){
    let revision;
    if(analysis.seriesRevision){
      const description=withSeries(prior.topic.text,prior.topic.seriesOptions,analysis.seriesRevision);
      revision=parse({...event,text:description});
      if(revision.ok){
        if(sameSelection(revision.job,prior.topic))
          return {parsed:revision,route:'repeat',ref:analysis.contextRef,conditionFollowup:false};
        const {seriesName,car}=revision.job;
        const badge=require('./provider-power').powerOf({name:car}).badge;
        revision.corrected={description,label:seriesName+(badge?' '+badge:''),seriesChange:true};
      }
    }else revision=parse.reselectTrim?.(event,prior.topic);
    if(revision){
      const ref=analysis.contextRef;
      const previousId=prior.lastQuote?.id??prior.topic.selectionId??prior.topic.id;
      if(revision.trimMismatch){
        // The original correction is a constraint on any new catalogue row.
        // Keep it on the local parse result, never in a prompt or public card.
        revision.correction={topic:prior.topic,previousId,continuation:prior.answered};
      }
      if(revision.ok){
        const job=revision.job;
        job.commentContextRef=ref;
        job.reprice={...revision.corrected,previousId,continuation:prior.answered};
        const buying=analysis.purchase||prior.buyer&&!asksToSell(text)&&!text.includes('能收');
        const damage=analysis.conditions.some(affirmative);
        const offer=offerOf(text,buying?'buy':'sell');
        if(buying||damage||offer||analysis.saleVsScrap)job.conditionQuestion={id:event.id,room:event.room,text,ref,linked:true,
          ...(buying?{purchase:true}:{}),...(analysis.saleVsScrap?{comparison:true}:{})};
      }
      return {parsed:revision,route:'quote',ref,conditionFollowup:false,purchaseFollowup:false};
    }
    if(analysis.repeatTrim)quote=false;
  }
  if(linked&&analysis.fillDetail){
    const {code,text:original}=analysis.fillDetail;
    const base=['DATE','NO_YEAR_MATCH'].includes(code)?
      original.replace(/(?:19|20)?[0-9一二三四五六七八九零〇]{2}[年款](?:\d{1,2}月)?/gu,' '):original;
    question=analysis.corrected||(analysis.chosen?withSeries(base,analysis.fillDetail.seriesOptions,analysis.chosen):base+'，'+text);
    const filled=parse({...event,text:question});
    if(filled?.ok){
      filled.job.recoveredModel=true;
      parsed=filled;quote=true;
    }else if(filled&&!filled.ignored){
      return {parsed:{...filled,detailText:question},route:'quote',ref:analysis.contextRef,conditionFollowup:false};
    }else question=text;
  }
  // A standalone offer or a badge with year and mileage can look like a
  // follow-up only because the parser found competing series. It still
  // needs a real price, not a free-form answer to the buyer.
  if(!linked&&analysis.category===3&&canIdentify(parsed)&&
    ((analysis.purchase&&analysis.evidence?.vehicleHint)||
      (analysis.vehicleDetail&&analysis.evidence?.hasWrittenYear&&analysis.evidence?.hasWrittenMileage)))
    quote=true;
  // A concrete valuation can be filtered as chat before catalogue lookup:
  // e.g. a numeric badge with a year, or a price question missing the car.
  // Don't route those to unconstrained chat or infer the car from a name.
  if(analysis.unclearYear)parsed={ok:false,code:'DATE',unclearYear:true,reason:'具体年款不明确'};
  if(quote&&parsed?.code==='CHAT'&&analysis.unresolvedVehicle)
    parsed={ok:false,code:'NO_SERIES',reason:'有疑似车名，需识别后由车型库确认'};
  if(quote&&parsed?.code==='CHAT'&&!analysis.knownVehicle&&analysis.evidence?.hasWrittenYear&&
     /[0-9零〇一二三四五六七八九十]{2}[年款]/u.test(text)&&
     /能值|还值|卖多少|什么价|估价|收多少|多少钱|[年款]的?\s*\d{3}[?？。]*$/u.test(text))
    parsed={ok:false,code:'NO_SERIES',reason:'有年份和询价或型号线索，需确认车型'};
  if((analysis.knownVehicle&&!parsed?.ok)||parsed?.code==='CHAT')quote=false;
  // A catalogue miss is not a request for a price. Year and mileage also
  // describe cars in maintenance questions. Buyer/badge fragments are
  // handled above, using actual vehicle evidence rather than two numbers.
  if(!linked&&!analysis.vehicleComparison&&canIdentify(parsed)&&
    (analysis.category===1||analysis.unresolvedVehicle))quote=true;
  // Only combine vehicle details for the same viewer's valuation. A question
  // about the previous price or a repair isn't a second request to quote.
  if(prior?.topic.category===1&&!analysis.vehicleComparison&&!analysis.fillDetail){
    const detail=/^(?:我说的是|说错了|打错了|年份是|车是|是)?(?:[0-9一二三四五六七八九十零〇]{2,4}[年款]|\d+(?:\.\d+)?(?:万|公里|[wW])|\d\.\d[TtLl])|(?:上牌|公里数|排量|跑了|我说的是|说错了|打错了)/u;
    const followup=/值不值|贵|便宜|划算|合适|能买吗|入手|收吗|怎么|为什么|[？?]/u;
    const amountOnly=!!prior.topic.input&&/^\d+(?:\.\d+)?(?:万|[wW])\d*(?:千|块|元|左右|多)?(?:可以卖|能卖|能不能卖|卖不卖)?[吗啊呀呢？?]*$/u.test(text);
    // A bare EV badge is meaningful ONLY if the same car's catalogue
    // confirms the number. Never reinterpret it as mileage or an offer.
    const badge=text.match(/^(?:续航)?([3-9]\d{2})(?:版|公里续航)?$/u)?.[1];
    if(badge&&/\bAION\s+[\w ]+\s\d{3}\b/i.test(prior.topic.car||'')){
      const merged=prior.topic.text+'，续航'+badge;
      const candidate=parse({...event,text:merged});
      if(candidate?.ok&&candidate.job.seriesName===prior.topic.vehicleHint&&
          new RegExp('\\b'+badge+'\\b').test(candidate.job.car)){
        parsed=candidate;quote=true;question=merged;
      }
    }else if(!analysis.purchase&&!amountOnly&&!parsed?.ok&&
      !(prior.topic.input&&analysis.conditions.some(m=>m.commentId===event.id&&affirmative(m)))&&
      (detail.test(text)||(!prior.topic.input&&!prior.lastQuote&&!analysis.conditions.length&&analysis.vehicleDetail))&&!followup.test(text)){
      const merged=[...new Set([prior.topic.text,prior.lastComment.text,text])].join('，');
      const candidate=parse({...event,text:merged});
      if(candidate?.ok){parsed=candidate;quote=true;question=merged;}
    }
  }
  const ref=analysis.contextRef;
  const damage=(analysis.needsConditionExplanation||analysis.fillDetail)&&analysis.conditions.some(affirmative);
  const repeated=analysis.samePrice||sameSelection(parsed?.job,prior?.lastQuote);
  // Repeating a buy/condition question is not a new follow-up just
  // because it contains words like "入手" or "换过". Keep decimals intact.
  if(repeated&&[prior?.lastQuote?.question,prior?.lastComment?.text].some(q=>q&&questionKey(q)===questionKey(text)))
    return {parsed,route:'repeat',ref,conditionFollowup:false};
  if(repeated&&quote&&!analysis.saleVsScrap){
    if(damage||analysis.purchase||/(?:贵|便宜|入手|划算|合适|他就不卖|车商要|怎么|为什么|没听)/u.test(text))quote=false;
    else return {parsed,route:'repeat',ref,conditionFollowup:false};
  }
  const freshDamage=damage&&analysis.conditions.some(m=>m.commentId===event.id&&affirmative(m));
  const supplement={id:event.id,room:event.room,text:question,ref,linked,
    ...(analysis.purchase?{purchase:true}:{}),...(analysis.saleVsScrap?{comparison:true}:{})};
  if(quote&&parsed?.job){
    if(ref)parsed.job.commentContextRef=ref;
    if(damage||analysis.saleVsScrap||analysis.saleOffer||analysis.purchase)parsed.job.conditionQuestion=supplement;
    else {
      const focus=focusOf(text);
      if(focus)parsed.job.quoteFocus=focus;
    }
  }
  // For a waiting price, the board may still have a job but no result yet.
  // Defer identity/vehicle checks to that board, never link via chat text.
  const update=!analysis.vehicleComparison&&(freshDamage||analysis.purchase||analysis.saleVsScrap||analysis.saleOffer)
    &&((quote&&parsed?.job)||(analysis.knownVehicle&&linked))?supplement:null;
  // Only a new condition for this priced car supersedes a generic clip.
  const conditionFollowup=!!(!quote&&prior?.lastQuote&&freshDamage);
  const purchaseFollowup=!!(!quote&&prior?.lastQuote&&analysis.purchase);
  return {parsed,update,conditionFollowup,purchaseFollowup,route:quote?'quote':'reply',ref,previous:prior?.lastComment.text};
}
function isDealOffer(text){
 const s=String(text||'').normalize('NFKC').replace(/[\s，,。？！!?~～]/gu,'');
 if(/不卖|不买|别卖|能买什么|能买啥|能买哪|值不值|多少钱|怎么选|别人|车商给|他给|朋友/.test(s))return false;
 return /^(?:我|这车|那就|就|给你|我出|出|开价|想出|可以|这台|我的车)*(?:[0-9一二两三四五六七八九十百千万]+(?:[.点][0-9一二三四五六七八九]+)?(?:个|万|w|W|块|元)?)(?:就|我就|能不能|可以|直接|能)?(?:买给你|卖给你|出给你|给你了|你收吗|你收不收|你要吗|你要不要|卖不卖|能成交吗|成交|我收了|我要了|我买了)(?:们|吧|吗|啊|啦|了|行吗|可以吗|行不行|怎么样)*$/u.test(s)||
 /^(?:我|这台车|这车|我的车)?(?:想|打算|准备|要|直接|就)?(?:卖给你|出给你|买给你|找你收车|找你卖车|跟你谈价|跟你谈价格)(?:们|吧|啊|了|行吗|可以吗|怎么联系)*$/u.test(s);
}
module.exports={isDealOffer,LiveCommentContext,OTHER_COMMENT_LIMIT,conditionMentions,routeComment,quoteFacts,discountFacts,questionKey,sameSelection,asksToSell};
