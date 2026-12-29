'use strict';
(function(root){
const Base=typeof module!=='undefined'&&module.exports?require('./voice-playback'):root.VoicePlayer;
const amount=typeof module!=='undefined'&&module.exports?require('./quote-amount'):root.QuoteAmount;
const conversation=typeof module!=='undefined'&&module.exports?require('./quote-conversation'):root.QuoteConversation;
const keywords=typeof module!=='undefined'&&module.exports?require('./voice-keywords'):root.VoiceKeywords;
const topics=typeof module!=='undefined'&&module.exports?require('./live-topics'):root.LiveTopics;
const ReplyQueue=typeof module!=='undefined'&&module.exports?require('./doubao-request-queue').DoubaoRequestQueue:root.DoubaoRequestQueue;
const ReplyGuard=typeof module!=='undefined'&&module.exports?require('./live-reply-guard'):root.LiveReplyGuard;
const Progress=typeof module!=='undefined'&&module.exports?require('./viewer-progress'):root.ViewerProgress;
const segmenter=new Intl.Segmenter('zh',{granularity:'grapheme'});
function spokenNickname(raw){
  let name='',n=0;
  for(const {segment} of segmenter.segment(String(raw??''))){
    if(/[\p{Extended_Pictographic}\p{Regional_Indicator}\u20e3]/u.test(segment)||!/[\p{L}\p{N}]/u.test(segment))continue;
    name+=segment;if(++n===5)break;
  }
  return name;
}
function followThanks(raw){
  const nick=spokenNickname(raw);
  return !nick||['直播观众','没有昵称','匿名观众','匿名用户'].includes(nick)
    ?'感谢关注。':'感谢'+nick+'的关注。';
}
function isFollowOnly(value){
  const s=String(value??'').replace(/[\s，,。！!~～]+/gu,'');
  return /^(?:不回答问题)?(?:我)?(?:已(?:经)?|刚刚?)?(?:给你|给主播)?(?:点了?个?|加了?个?)?关注(?:了)?(?:你|主播|直播间)?(?:了)?[啦啊哦喽哈呀]*$/u.test(s);
}
const openingKey=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
function repeatsQuestion(prompt,line){
  // Only the opening can be a read-back. A new question ("你在哪个城市？")
  // or a question in the middle of the answer isn't one on its own.
  const questionKey=s=>openingKey(s).replace(/[呢啊啦呀嘛]+$/u,'');
  const original=questionKey(prompt);
  if(!original)return false;
  // Merely repeating a number or using the same first few words before
  // asking for more information isn't reading the question back.
  const amountOnly=/^[\d零〇一二两三四五六七八九十百千万块元点]+$/u;
  if(original.length>=4&&!amountOnly.test(original)&&questionKey(line.split(/[，,。！？!?]/u,1)[0])===original)return true;
  if(/^(?:你|您)(?:是想问|是问|想问的是|问的是|刚才问|问[：:])/u.test(line))return true;
  const intro=line.match(/^([^。！？!?]+?)(?:[？?]|(?<=是吧|对吧|对吗|是吗)[，,])\s*(?=\S)/u);
  if(!intro)return false;
  const head=questionKey(intro[1]);
  if(!head||amountOnly.test(head))return false;
  if(/^(?:你|您)(?:是|是不是)?(?:想问|问|担心|纠结)|(?:是吧|对吧|是这个意思吗)$/u.test(head))return true;
  if(original===head||head.length>=3&&original.includes(head))return true;
  // A question addressed back to the viewer may share an interrogative
  // with the original ("店在哪个区" / "你在哪个城市").
  if(/^(?:你|您)/u.test(head))return false;
  const choice=/怎么选|咋选|选哪|买哪|挑哪|哪[款个台辆].{0,4}好/u;
  if((choice.test(original)||original.includes('还是'))&&choice.test(head))return true;
  // Require shared wording for other paraphrases; a bare ? isn't enough.
  for(let i=0;i+3<=head.length;i++){
    const part=head.slice(i,i+3);
    if(!amountOnly.test(part)&&original.includes(part))return true;
  }
  return false;
}
function addressLiveReply(input,reply){
  if(input.continuation===true||typeof reply!=='string'||!reply.trim())return reply;
  const nick=spokenNickname(input.name);
  if(isFollowOnly(input.prompt))return followThanks(input.name);
  const line=reply.trim().replace(/^收到[，。,\s]+(?=.{0,8}感谢.{0,6}关注)/u,'');
  const rest=nick&&line.startsWith(nick)?line.slice(nick.length).replace(/^(?:老板)?[，,。！!\s]+/u,''):line;
  const thanks=followThanks(input.name);
  const direct=rest.startsWith(thanks.slice(0,-1))?rest.slice(thanks.length-1):null;
  if(direct!==null&&/^(?:[，,。！!\s]|$)/u.test(direct))return thanks+direct.replace(/^[，,。！!\s]+/u,'');
  if(/^(?:谢谢|感谢)(?:你|您)?的?关注(?:[，,。！!\s]|$)/u.test(rest))
    return thanks+rest.replace(/^(?:谢谢|感谢)(?:你|您)?的?关注[，,。！!\s]*/u,'');
  if(!nick||['直播观众','没有昵称','匿名观众','匿名用户'].includes(nick))return reply;
  const key=openingKey(nick);
  const called=line.split(/[\s，,。！!？?：:、]+/u).some(part=>{
    const phrase=openingKey(part);
    return phrase===key||phrase.startsWith(key+'老板')||key.length>1&&(phrase.startsWith(key)||phrase.endsWith(key));
  });
  if(called||(!input.quote&&repeatsQuestion(input.prompt,line)))return reply;
  if(input.quote&&/^(?:这位)?老板[，,：:\s]/u.test(line))
    return addressViewer(line,nick,/(老板|先生|女士|老师|师傅|哥|姐|总)$/u.test(nick)?nick:salutation(nick));
  return nick+'，'+reply.trimStart();
}
// Formatting lives only at the TTS boundary. Retrying or resuming a yielded
// task starts from the immutable raw reply, not a previous formatted take.
function speechLine(entry,req){
  if(req&&entry.voice?.verbatim&&(entry.quoteId!=null||entry.continuation&&(req.discount||req.purchase))){
    // Only the spoken copy changes. The answer, panel and history keep
    // Doubao's receipt. First quotes and follow-ups have opposite rules.
    return quoteSpeech(entry.text,req.name,entry.recap,entry.continuation);
  }
  if(!entry.liveOpening||entry.continuation||!req)return entry.text;
  return addressLiveReply({name:req.name,prompt:req.question},entry.text);
}
// For a special quote the provider may already have restated some or all
// of the car. Only complete the spoken lead-in. The UI, conversation and
// recorded reply still contain the original answer, including its numbers.
function quoteSpeech(text,name,recap,continuation){
  let body=text.trim(),prefix='';
  if(name){
    const escaped=name.replace(/[.*+?^$()|[\]\\]/g,'\\$&');
    // Use a lookahead so two adjacent salutations share the punctuation.
    const call=new RegExp('(^|[。？！，,!?]\\s*)('+escaped+'(?:老板)?)(?=[，,！!：:\\s]|[。！？!?]?$|(?:你|您)?[这那][辆台款])','gu');
    body=body.replace(call,(match,sep,label)=>{
      if(label===name&&(recap?.model===name||recap?.series===name))return match;
      if(!prefix)prefix=label+'，';
      return /^[。？!！?]/u.test(sep)?sep:'';
    });
    body=body.replace(/^[，,！!：:\s]+/u,'').replace(/([。？!！?])[，,：:\s]+/gu,'$1');
    if(!prefix&&!continuation){
      const titled=/^(?:这位)?老板[，,！!：:\s]+/u;
      prefix=(titled.test(body)&&!/(老板|先生|女士|老师|师傅|哥|姐|总)$/u.test(name)?salutation(name):name)+'，';
    }
    body=body.replace(/^(?:这位)?老板[，,！!：:\s]+/u,'');
  }
  if(continuation)return body;
  if(!recap)return prefix+body;
  const {age,car,model,series,km,vehicle}=recap;
  const hasYear=/(?:\d|[一二三四五六七八九零〇十]){2,4}(?:年|款)/u.test(body);
  const hasKm=/公里|里程|千米|\d\s*km/iu.test(body);
  const dist=km&&!hasKm?'跑了'+km:'';
  const lower=body.toLowerCase();
  const shortCode=model.match(/[a-z]+\d+[a-z]*$/iu)?.[0];
  const mention=[car,model,series,shortCode].find(v=>v&&lower.includes(v.toLowerCase()));
  if(!mention){
    const label=hasYear?vehicle.slice(age.length):vehicle;
    const generic=body.match(/^(?:你|您)?(?:这|那)(?:[辆台款])(?:车(?!价|况|型))?/u);
    if(generic&&!recap.assumedModel){
      const rest=body.slice(generic[0].length);
      return prefix+generic[0].replace(/车$/u,'')+label+dist+(/^[，,。！？]/u.test(rest)?'':'，')+rest;
    }
    const lead=recap.assumedModel?'先按'+recap.assumedModel+'估':(dist?'你这台':'你问的')+label;
    const linked=!dist&&!recap.assumedModel&&/^(?:换过|修过|爆过|气囊|收车|正常收|能卖|能收|还值)/u.test(body);
    return prefix+lead+dist+(linked?'':'，')+body;
  }
  const at=lower.indexOf(mention.toLowerCase()),end=at+mention.length;
  const before=body.slice(0,at);
  // Some replies give the amount first and only identify the car in the
  // explanation. Keep the price and reasoning intact; move the identifying
  // words ahead of it in the spoken copy. "八万公里" is not a price.
  if(/[零一二两三四五六七八九十百\d]\s*(?:元|块|[万千](?!\s*[多来]?\s*(?:公里|千米|km)))/iu.test(before)){
    const lead=recap.assumedModel?'我先按'+recap.assumedModel+'估':'你这台'+vehicle;
    const rest=/[这那][台辆款]$/u.test(before)?before+'车'+body.slice(end):body;
    return prefix+lead+dist+'，'+rest;
  }
  // Do not split a badge ("宝马5系 530Li"), an existing mileage or a
  // damage clause. A missing mileage can be a short introductory phrase.
  const head=before+(hasYear?'':age)+body.slice(at,end);
  const rest=body.slice(end);
  if(!dist)return prefix+head+rest;
  if(!rest||/^[，,。！？]|^(?:正常收|收车价|现在能卖)/u.test(rest))
    return prefix+head+dist+(/^[，,。！？]/u.test(rest)||!rest?'':'，')+rest;
  return prefix+dist+'，'+head+rest;
}
function salutation(raw){
  const name=spokenNickname(raw);
  return name.endsWith('老板')?name:name+'老板';
}
// Local quotes and offline fallbacks only. Never edit a Doubao reply here.
function addressViewer(text,raw,call=spokenNickname(raw)){
  const name=spokenNickname(raw);
  if(!name||!call||!text)return text;
  const title=name.endsWith('老板')?name:name+'老板';
  let body=text.trim();
  for(;;){
    const lead=body.startsWith(title)?title:body.startsWith(name)&&/^[，,！!：:\s]/u.test(body.slice(name.length))?name:'';
    if(!lead)break;
    body=body.slice(lead.length).replace(/^[，,！!：:\s]+/u,'');
  }
  return call+'，'+body.replace(/^(?:老板|这位老板)[，,！!：:\s]+/u,'');
}
function answerContext(text,name){
  if(!name||!text.startsWith(name))return text;
  const rest=text.slice(name.length);
  return /^(?:老板)?[，, ]/u.test(rest)?rest.replace(/^(?:老板)?[，, ]+/u,''):text;
}
// The panel, queue and next turn all keep the original reply.
function spokenResponse(raw){
  return typeof raw==='string'&&raw.trim()?raw:'';
}
// The live UI and offline review feed the exact same request to make-live.
function liveSpeechRequest(library,profile,text,id,scene,deadline,quoteTimeoutSeconds,quoteId,voice){
  if(voice?.verbatim&&['quote','reply'].includes(scene)&&typeof text==='string'){
    // Suppress written laughter only in the spoken copy. Keep place names like 哈尔滨.
    text=text.replace(/(?:哈(?!尔滨|弗|密|士奇|雷|萨克|罗|佛)[\s，,！!~～]*){2,}/gu,(v,i)=>i&&!/[，,。！？!？\s]/u.test(text[i-1])?'，':'').trim();
  }
  const source=voice?.gender==='female'?library?.references?.female:library?.reference;
  if(voice&&!source)throw Error('请先设置'+(voice.gender==='female'?'女':'男')+'声来源');
  return {...profile,...(voice?{engine:'base'}:{}),reference:source?.id,refText:source?.refText,
    question:scene==='reply'?voice?.question:undefined,viewerName:voice?.viewerName,verbatim:voice?.verbatim===true,
    ...(scene==='quote'&&voice?.quoteDelivery?{quoteDelivery:voice.quoteDelivery,nameAt:voice.nameAt}:{}),
    viewerReply:['comment','reply','missing'].includes(scene),replyStartBy:voice?.replyStartBy,
    text,id,scene,deadline,quoteTimeoutSeconds,quoteId};
}
function revisedLine(event,name,spoken,call){
  const price=amount.chatPrice(spoken);
  if(!event.reprice.continuation){
    const {age,km}=conversation.facts(event);
    if(age||km){
      const label=event.reprice.label.includes(event.series)?event.reprice.label:event.series+event.reprice.label;
      return addressViewer(age+label+(km?'跑了'+km:'')+'，按这个配置收大概在'+price+'左右。',name,call);
    }
  }
  const line=event.reprice.seriesChange?'那我改按'+event.reprice.label+'估，收车大概在'+price+'左右。':
    event.series+'是'+event.reprice.label+'啊，那收车大概在'+price+'左右。';
  return event.reprice.continuation?line:addressViewer(line,name,call);
}
function normalLine(name,{series,low,high},call){
  return addressViewer('这台'+series+'，正常收的话，大概在'+amount.conversational(low,high)+'左右。',name,call);
}
function purchaseFallback(name,{series,low,high},call){
  return addressViewer('这台'+series+'，我这边拿到的是收车价，大概在'+amount.conversational(low,high)+'左右，不是个人买入价。',name,call);
}
const reasonLabels=Object.freeze({MULTIPLE_CARS:'不止一辆车',DATE:'年份不清',AMBIGUOUS_SERIES:'多个可能车型',MODEL_CONFLICT:'车名与型号矛盾',NO_SERIES:'车系未识别',NO_TRIM:'配置不匹配',NO_YEAR_MATCH:'年份无对应车款'});
function rowsForReason(rows,code){return Object.hasOwn(reasonLabels,code)?rows.filter(row=>row.reason===code):[]}
function clarification(code,choices){
  if(choices?.length===2)return '是'+choices[0]+'还是'+choices[1]+'？在评论区说一下就行。';
  if(code==='DATE'||code==='NO_YEAR_MATCH')return '这台车是哪年上的牌呀？上牌年份补在评论区就行。';
  if(code==='NO_TRIM')return '具体是哪一款呀？把配置名发评论区就行。';
  return '什么车型呀？麻烦在评论区补一下品牌和车系。';
}
// Exact previous factory list. Both an imported catalogue and local preferences
// can still contain it. Never replace a reordered, shortened or edited list.
const previousTemplates=[
  '你这台{车系}，现在收的话大概在{价格}左右。',
  '这台{车系}，我这边看下来收车大概是{价格}。',
  '{车系}是吧？现在收这台车，差不多是{价格}。',
  '你这个{车系}呢，收车价大概是在{价格}。',
  '按你说的这个情况，{车系}收车大概能到{价格}。',
  '你问的这台{车系}，现在大概能收{价格}。',
  '这辆{车系}现在什么价呢？收车大概是{价格}。',
  '{车系}这款，收车的话差不多在{价格}左右。'
];
const previousChatTemplates=[
  '你这台{车系}，咱们现在大概能收个{价格}。',
  '{车系}是吧？这车我们收的话，差不多{价格}。',
  '大概{价格}，你这台{车系}，收回来差不多就这个数。',
  '你问的{车系}我给你看了，收车大概在{价格}左右。',
  '要是现在卖，你这辆{车系}大概能收{价格}。',
  '像你这款{车系}，咱们收回来，大概也就是{价格}这么个价。',
  '{车系}我这边看了下，大概能收个{价格}。',
  '你这台{车系}，咱们说收车价的话，差不多在{价格}左右。',
  '这辆{车系}，我看差不多是{价格}，说的是收车价。',
  '咱们这边收{车系}，现在大概能给到{价格}。'
];
const {templates}=conversation;
function quoteTemplates(list){
  if(!list?.length||list===templates)return templates;
  return [previousTemplates,previousChatTemplates,conversation.legacyTemplates,templates].some(stock=>stock.length===list.length&&stock.every((s,i)=>s===list[i]))?templates:list;
}
function customLine(at,event,spoken){
  const {vehicle,km}=conversation.facts(event);
  const recap=event.idle?event.series:vehicle+(km?'跑了'+km:'');
  const carIndex=at.text.indexOf('{车系}'),amountIndex=at.text.indexOf('{价格}');
  const priceFirst=!event.idle&&amountIndex>=0&&amountIndex<carIndex;
  const text=at.text.replaceAll('{车系}',(_,pos,s)=>{
    if(priceFirst)return /[台辆款]$/u.test(s.slice(0,pos))?'车':'这台车';
    if(pos!==carIndex)return event.series;
    return recap+(!event.idle&&km&&!/^[，。,？！!?\s]/u.test(s.slice(pos+4))?'，':'');
  }).replace(/\{价格\}(?:\s*万)?/gu,()=>spoken);
  // Older imports may predate the editor's mandatory vehicle placeholder.
  return carIndex>=0&&!priceFirst?text:recap+'，'+text;
}
const WELCOME_INTERVAL_MS=60000,QUOTE_GRACE_MS=3000;
// A long intro cannot be cut by a price. Allow one short handoff at the
// end of a price, but never wait for a lookup, an AI answer or a new job.
const PRICE_HANDOFF_MS=1500;
const STOCK_HANDOFF_MS=550;
const PRICE_CHECK_MS=800;
// Leave the first part of an ordinary breath open for IPC receipts. The
// audio clock only adds the remainder; this is not an extra clip delay.
const STOCK_RECEIPT_MS=80;
// Shared cadence for worker admission and playback. Only played prices count
// on air: a retry, cancelled clip or cached idle car is not another viewer.
const QUOTES_PER_REPLY=2;
const QUOTES_PER_TAIL=3;
// A freshness limit on *starting* an ordinary reply, not a TTS timeout.
const REPLY_WAIT_MS=60000;
function expiredReply(req,now){return Number.isFinite(req.startBy)&&now>req.startBy}
function byArrival(a,b){return a.request.startBy-b.request.startBy||a.request.id-b.request.id}
// Same comment window as LiveCommentContext, plus an idle bound in quiet rooms.
const NAME_OTHER_COMMENTS=15,NAME_IDLE_MS=120000;
// Playback-only view: do not leak the temporary voice or virtual clip IDs
// into saved keyword rules, voice selection, or manual auditions.
function broadcastLibrary(state){
  if(!state.liveMaleOnly)return state;
  const scenes={};
  for(const [key,bank] of Object.entries(state.scenes)){
    scenes[key]={...bank,rows:bank.rows.map(row=>{
      if(row.voiceGender!=='female'&&row.commentRule?.gender!=='female')return row;
      const replace=(row.voiceGender||row.commentRule?.gender)==='female';
      return {...row,voiceGender:'male',clip:replace?'live-male:'+row.clip:row.clip,
        ...(row.commentRule?{commentRule:{...row.commentRule,gender:'male'}}:{})};
    })};
  }
  return {...state,scenes};
}
const quoteTimeout=Object.freeze({defaultSeconds:60,min:1,max:360});
function validQuoteSeconds(n){return Number.isInteger(n)&&n>=quoteTimeout.min&&n<=quoteTimeout.max}
function specialQuoteSeconds(n){return quoteSeconds(n)}
function quoteSeconds(n){return validQuoteSeconds(n)?n:quoteTimeout.defaultSeconds}
class LivePlayer extends Base{
  constructor(opts){
    super(opts);this.synth=opts.synth;this.abort=opts.abort;this.ident=opts.ident||(()=>crypto.randomUUID());
    this.wakeIn=opts.wakeIn||((ms,fn)=>{const t=setTimeout(fn,ms);t.unref?.();return ()=>clearTimeout(t)});
    this.settings=opts.settings||(()=>({}));this.trace=opts.trace||(()=>{});this.slots=new Map();this.release=opts.release||(()=>{});this.featured=null;
    this.welcomeDue=null;this.idle=this.now();this.lastMissing=-Infinity;
    this.commentQueue=[];this.commentEvents=new Set();this.modelLookups=new Map();this.quoteRun=0;
    this.afterCount=0;this.afterDue=false;this.quoteTail=null;
    this.replyJobs=new Set();
    this.recentTakes=[];
    this.quoteClock=opts.quoteClock===true;
    this.laneTimes=[];
    this.prime=opts.prime;
    this.audioClock={};
    this.introReads=new Map();this.clipLengths=new Map();
    this.topicHistory=[];this.nextTopic=null;
    this.guard=new ReplyGuard(this.now);
    // Only the native queue knows when a real job actually owns a synthesis slot.
    this.engineTimesQuotes=opts.engineTimesQuotes===true;
    this.replyWidth=opts.replyWidth||(()=>1);
    this.yieldWaitingReply=opts.yieldWaitingReply;
    this.names=new Map();this.answered=opts.answered||(()=>{});
    this.cacheProfile=opts.cacheProfile||(()=>null);
    this.onViewer=opts.onViewer||(()=>{});
    this.readReplyContext=opts.readReplyContext;
    this.setPlayback(opts);
  }
  setPlayback({continuousPlayback,playbackGapMs}){
    const enabled=continuousPlayback!==false;
    const gap=Number.isInteger(playbackGapMs)&&playbackGapMs>=200&&playbackGapMs<=3000&&playbackGapMs%100===0
      ?playbackGapMs:null;
    if(this.continuousPlayback===enabled&&this.playbackGapMs===gap)return;
    const was=this.continuousPlayback;
    this.continuousPlayback=enabled;
    this.playbackGapMs=gap;
    // Change only the next transition. Never stop a voice, release its card,
    // consume a reserved line, or restart synthesis to apply a timing change.
    if(!enabled)this.clearReads();
    else if(was===false&&this.current?.scene&&!this.current.preview)this.warmIntro();
    if(this.handoff||this.stockWait){
      const scene=this.handoff?.afterPrice?'quote':'intro';
      this.clearHandoff();
      this.drain(scene);
    }
  }
  clearReads(){
    this.introReads.clear();this.clipLengths.clear();this.welcomeRead=null;
  }
  viewer(id,stage,data={}){
    if(!Number.isSafeInteger(id)||id<=0)return;
    // Only playbackFinished can confirm that the viewer heard an answer.
    if(Progress.finished(stage))this.guard.finish(id,false);
    this.onViewer({id,stage,...data});
  }
  playing(tag){
    if(tag.flow)tag.flow.unheard=null;
    if(tag.introPick){tag.introPick.take();tag.introPick=null}
    if(tag.scene==='intro'&&!tag.preview)this.heardIntro(tag);
    if(tag.scene&&!tag.preview)this.warmIntro();
    if(tag.scene==='quote'){
      if(tag.slot.dead)return;
      tag.slot.audible=true;this.mark(tag.slot,'开始播放');
    }
    if(tag.scene==='welcome'||tag.scene==='intro')this.trace({scene:tag.scene,stage:'开始播放'});
    const r=tag.comment;
    if(!r||r.dead||r.playing)return;
    r.playing=true;
    this.viewer(r.request.id,'开始播放',{gender:r.voice?.gender});
    this.prepareComment();
  }
  mark(entry,stage,reason,terminal=false,reasonCode){
    if(entry?.quoteId==null||entry.terminal)return;
    if(terminal)entry.terminal=true;
    this.viewer(entry.quoteId,stage,{gender:'male',reason});
    this.trace({stage,quoteId:entry.quoteId,elapsedMs:this.now()-entry.started,...(reason?{reason:String(reason)}:{}),...(reasonCode?{reasonCode}:{})});
  }
  settle(entry,stage,reason,reasonCode){
    if(!entry||this.slots.get(entry.quoteId)!==entry)return;
    this.mark(entry,stage,reason,true,reasonCode);
    entry.cancelTimeout?.();entry.cancelGrace?.();entry.cancelExtra?.();entry.bytes=null;
    this.slots.delete(entry.quoteId);
    this.release({id:entry.quoteId,room:entry.room});
    // A reset clears all entries synchronously. Never revive one mid-reset.
    if(this.engineTimesQuotes&&this.slots.size)queueMicrotask(()=>this.prepareAhead());
  }
  prepareAhead(){
    // Limit synthesized prices, not the text work that can be done while
    // the engine is busy. Keep later price cards editable until their turn.
    const width=this.replyWidth()===2?2:1;
    let left=1+width;
    for(const slot of this.slots.values()){
      if(slot.idle)continue;
      if(--left<0)break;
      if(slot.deferred&&!slot.dead){
        slot.deferred=false;
        void this.prepare(slot,'quote');
      }
    }
  }
  prefetchQuoteAnswer(){
    // Use an idle sender for one priced car at a time. Do not submit the
    // entire board to the shared conversation or occupy a TTS lane here.
    if(!this.engineTimesQuotes||!this.askReply||this.askingReply||this.replyQueue?.running||this.prefetching)return;
    let next;
    for(const slot of this.slots.values()){
      if(slot.cancelExtra)return;
      if(!next&&slot.deferred&&slot.supplement&&!slot.dead&&!slot.quoteAnswer&&
          !this.waitingForAnswer(slot.supplement,slot))next=slot;
    }
    if(!next)return;
    const answer=this.estimate(next);
    if(!answer)return;
    this.prefetching=answer;
    const release=()=>{
      if(this.prefetching!==answer)return;
      this.prefetching=null;void this.replyQueue?.pump();
    };
    answer.then(release,release);
  }
  playbackFinished(tag,err){
    // A bad file shouldn't pin the rotation. Cancelling an unheard
    // reservation, in contrast, must leave that sentence in the rotation.
    tag.introPick?.take();
    if(!err&&tag.scene==='intro'&&!tag.preview){
      this.heardIntro(tag);
      // Extend only this viewer's spoken context, never the model's raw reply.
      const receipt=tag.topicTail?.receipt;
      if(receipt?.ref)this.answered({...receipt,answer:receipt.answer+' '+tag.words});
    }
    if(tag.scene==='comment'){
      const entry=tag.comment;
      this.nextTopic=!err&&!entry.dead?tag.topicPlan:null;
      if(!err)this.quoteRun=0;
      this.replyJobs.delete(entry);
      this.commentQueue=this.commentQueue.filter(r=>r!==entry);
      if(!err)this.guard.finish(entry.request.id,true);
      this.viewer(entry.request.id,err?'播放失败':'播完',{gender:entry.voice?.gender,reason:err});
      if(!err&&entry.request.ref)this.answered({...entry.request,answer:entry.answer||entry.row.text});
    }
    if(tag.scene==='welcome'&&tag.nameOnly&&this.welcomeTask===tag.welcome){
      tag.welcome.follow=true;
      // A failed name clip still leaves the existing welcome recording available.
    }
    if(!err&&(tag.scene==='intro'||tag.scene==='welcome'))this.trace({scene:tag.scene,stage:'播完'});
    if(tag.scene==='quote'){
      const s=tag.slot;
      if(!err&&!s.dead){
        if(++this.afterCount===QUOTES_PER_TAIL){this.afterDue=true;this.afterCount=0}
      }
      if(!err&&!s.idle){
        this.quoteRun=Math.min(QUOTES_PER_REPLY,this.quoteRun+1);
        this.guard.finish(s.quoteId,true,s.voice.verbatim?s.supplement?.id:s.quoteId);
      }
      if(!err&&s.supplement?.ref)this.answered({...s.supplement,answer:s.answer});
      else if(!err&&s.ref)this.answered({ref:s.ref,id:s.quoteId,question:'',answer:s.contextText??answerContext(s.text,s.voice.viewerName)});
      this.settle(s,err?'播放失败':'播完',err);
    }
    if(err)return;
    if(tag.scene==='missing'&&this.miss===tag.miss){
      const {ref,id,custom}=tag.miss;
      if(ref)this.answered({ref,id,question:'',answer:custom.text});
      this.miss=null;
    }
  }
  choose(key,rows){return this.draw(key,rows)?.take()??null}
  draw(key,rows,budget=Infinity){
    if(!rows.length)return null;
    const ids=rows.map(r=>r.id),signature=JSON.stringify(ids);
    const state=this.rotation[key]??={};
    if(state.signature!==signature||!state.bag?.length){
      state.signature=signature;state.bag=ids.slice();
      for(let i=ids.length-1;i>0;i--){const j=Math.floor(this.rng()*(i+1));[state.bag[i],state.bag[j]]=[state.bag[j],state.bag[i]]}
      const n=ids.length-1;if(n&&state.bag[n]===state.last)[state.bag[0],state.bag[n]]=[state.bag[n],state.bag[0]];
    }
    let index=state.bag.length-1;
    // Only choose between unused scripts. Never reorder lines within a group,
    // repeat the last script across rounds or favour a two-voice script.
    if(Number.isFinite(budget)&&index>0){
      const byId=new Map(rows.map(r=>[r.id,r]));
      let best=Infinity;
      for(let i=index;i>=0;i--){
        const item=byId.get(state.bag[i]);
        if(item.id===state.last)continue;
        const r=item.rows?.[0]||item;
        const ms=this.clipLengths.get(r.clip)||r.durationMs||
          Math.max(2000,Array.from((r.text||'').replace(/[^\p{L}\p{N}]/gu,'')).length*200);
        // Include the breath. A slightly short recording can force a whole
        // second intro just before a price is ready; favour a close finish.
        const diff=ms+(this.playbackGapMs??400)-budget,score=diff<0?-diff*2:diff;
        if(score<best){best=score;index=i}
      }
    }
    const id=state.bag[index],row=rows.find(r=>r.id===id);
    let taken=false;
    return {row,take(){
      if(!taken){taken=true;state.bag.splice(index,1);state.last=id}
      return row;
    }};
  }
  callViewer(name){
    if(!name)return '';
    // Plain names are the norm. Leave a few calls between extra titles, even
    // on a streak of lucky draws. Never guess a gender or double a title.
    const titled=/(?:老板|先生|女士|同学|老师|师傅|师父|大佬|阿姨|哥|姐|叔|姨|爷|总|老)$/u.test(name);
    const gap=this.last.bossGap||0;
    const add=!gap&&!titled&&!/^(?:用户|游客)?\d+$/u.test(name)&&this.rng()<(name.length===1 ? .65 : .22);
    this.last.bossGap=add||name.endsWith('老板')?3:Math.max(0,gap-1);
    return add?salutation(name):name;
  }
  nextIntro(){return this.introPick()?.take()??null}
  introPick(budget){
    if(this.library.scenes.intro?.enabled===false)return null;
    const all=this.library.scenes.intro?.rows.filter(r=>r.topicLink?.rotate!==false);
    if(!all?.length)return null;
    let pick=this.drawIntro(all,budget);
    // A linked recording may also be in the daily rotation (even in a
    // different voice). Consume that reservation, not a second identical read.
    if(this.lastTailText&&pick?.row.text===this.lastTailText){
      if(!all.some(r=>r.text!==this.lastTailText))return pick;
      for(let i=0;i<all.length&&pick?.row.text===this.lastTailText;i++){
        pick.take();pick=this.drawIntro(all,budget);
      }
    }
    return pick;
  }
  drawIntro(all,budget){
    if(!this.opening){
      this.opening=all.filter(r=>r.groupId==='intro-female-v1')
        .sort((a,b)=>a.groupOrder-b.groupOrder).map(r=>r.id);
    }
    while(this.opening.length){
      const list=this.opening,row=all.find(r=>r.id===list[0]);
      if(row)return {row,take(){if(list[0]===row.id)list.shift();return row}};
      list.shift();
    }
    const rotation=all.filter(r=>r.groupId!=='intro-female-v1');
    const rows=rotation.length?rotation:all;
    // Old and individually imported recordings retain their existing shuffle.
    if(!rows.some(r=>typeof r.groupId==='string'&&r.groupId)){
      this.introSequence=null;return this.draw('intro-stock',rows,budget);
    }
    const signature=JSON.stringify(rows.map(r=>[r.id,r.clip,r.groupId,r.groupOrder,r.groupMode]));
    if(this.introSequence?.signature!==signature)this.introSequence={signature,pending:[],variants:new Map()};
    const state=this.introSequence;
    if(!state.pending.length){
      const groups=new Map();
      for(const row of rows){
        const key=typeof row.groupId==='string'&&row.groupId?'group:'+row.groupId:'row:'+row.id;
        if(!groups.has(key))groups.set(key,{id:key,rows:[]});
        groups.get(key).rows.push(row);
      }
      const draw=this.draw('intro-groups',Array.from(groups.values()),budget),group=draw.row;
      // Two full recordings of the same script are alternatives, not consecutive lines.
      // Draw the script first so a two-voice script has the same weight as a single take.
      if(group.rows[0].groupMode==='variants'){
        if(!state.variants.has(group.id))state.variants.set(group.id,group.rows.length===1?0:Math.floor(this.rng()*group.rows.length));
        const row=group.rows[state.variants.get(group.id)];
        return {row,take(){draw.take();state.variants.delete(group.id);return row}};
      }
      const [row,...rest]=group.rows.slice().sort((a,b)=>(a.groupOrder||0)-(b.groupOrder||0));
      let taken=false;
      return {row,take(){
        if(!taken){taken=true;draw.take();state.pending=rest.map(r=>r.id)}
        return row;
      }};
    }
    const row=rows.find(r=>r.id===state.pending[0]);
    return {row,take(){if(state.pending[0]===row.id)state.pending.shift();return row}};
  }
  kill(r,why='停止或离开房间',reasonCode){
    if(!r||r.dead)return;
    if(r.request)this.viewer(r.request.id,'取消',{reason:why});
    r.dead=true;r.bytes=null;
    this.replyJobs.delete(r);
    if(r.pending)this.abort(r.key);
    this.settle(r,'取消',why,reasonCode);
  }
  stop(clear=true){
    this.clearHandoff();
    if(clear){
      this.topicHistory=[];this.lastTailText=null;this.nextTopic=null;
      this.audioClock={};this.clearReads();
      this.recentTakes.length=0;this.lastTakeAt=null;
      this.laneTimes.length=0;
      this.fanTimes?.clear();this.afterCount=0;this.afterDue=false;this.quoteTail=null;
      this.quoteRun=0;this.names.clear();this.cancelConsults();
      for(const entry of this.commentQueue)this.kill(entry);
      this.commentQueue=[];this.commentEvents.clear();this.modelLookups.clear();this.guard.reset();
    }
    else if(this.current?.comment&&this.commentQueue.includes(this.current.comment)){
      this.kill(this.current.comment);this.commentQueue=this.commentQueue.filter(r=>r!==this.current.comment);
    }
    if(this.current?.scene==='quote')this.settle(this.current.slot,'取消','当前报价播放已停止');
    if(this.current?.nameOnly&&this.current.scene==='welcome'&&!this.welcomeTask?.follow){this.kill(this.welcomeTask);this.welcomeTask=null}
    if(clear){this.introSequence=null;this.opening=null;for(const s of this.slots.values())this.kill(s);this.featured=null;this.kill(this.miss);this.miss=null;this.welcomeDue=null;
      this.kill(this.welcomeTask);this.welcomeTask=null;this.welcomeViewer=null}
    this.idle=this.now();super.stop(clear);
  }
  armWelcome(){
    this.welcomeDue=this.auto&&this.room?this.now()+WELCOME_INTERVAL_MS:null;this.welcomeWaiting=false;
  }
  setAuto(on){super.setAuto(on);this.armWelcome()}
  live(room){if(this.room===room)return;this.stop();super.live(room);this.lastMissing=-Infinity;this.armWelcome()}
  update(state){
    state=broadcastLibrary(state);
    this.library=state;
    const valid=new Set(state.scenes.intro?.rows?.filter(r=>r.topicLink?.rotate!==false).map(r=>r.clip));
    for(const map of [this.introReads,this.clipLengths])for(const key of map.keys())if(!valid.has(key))map.delete(key);
    if(this.welcomeRead&&!state.scenes.welcome.rows.some(r=>r.clip===this.welcomeRead.clip))this.welcomeRead=null;
    const cur=this.current;
    if(cur?.introPick&&cur.flow.unheard?.()&&(!valid.has(cur.clip)||state.scenes.intro?.enabled===false))this.stop(false);
    if(cur?.topicTail&&!this.validTopic(cur.topicTail))this.stop(false);
    this.commentQueue=this.commentQueue.filter(entry=>{
      if(entry.generated||entry.clarify||entry.warning)return true;
      const bank=state.scenes[entry.bank],row=bank?.rows.find(r=>r.id===entry.row.id);
      if(bank?.enabled!==false&&row&&keywords.signature(row)===entry.signature)return true;
      if(this.current?.comment===entry)this.stop(false);
      this.kill(entry);return false;
    });
    const greeting=this.welcomeTask;
    if(greeting&&!state.scenes.welcome.rows.some(row=>row.id===greeting.custom.id&&row.clip===greeting.custom.clip)){
      if(this.current?.welcome===greeting)this.stop(false);
      this.kill(greeting);this.welcomeTask=null;
    }
    const r=this.miss;
    if(r&&!rowsForReason(state.scenes.missing.rows,r.code).some(x=>x.id===r.custom.id&&x.clip===r.custom.clip)){
      if(this.current?.miss===r)this.stop(false);
      this.kill(r);this.miss=null;
    }
  }
  expire(entry){
    if(!entry.pending||entry.dead)return;
    this.kill(entry,`生成超过 ${entry.timeoutSeconds} 秒`,'SYNTH_TIMEOUT');this.drain();
  }
  estimate(entry){
    if(entry.quoteAnswer)return entry.quoteAnswer;
    const ask=this.askReply;
    if(!ask||!entry.supplement)return null;
    const expiresAt=(this.engineTimesQuotes?this.now():entry.started)+entry.timeoutSeconds*500;
    if(this.now()>=expiresAt)return null;
    entry.askUntil=expiresAt;
    this.viewer(entry.quoteId,'等待豆包',{gender:'male'});
    const answer=new Promise(resolve=>{
      let active=true;
      const valid=()=>active&&!entry.dead&&this.askReply===ask&&this.now()<expiresAt;
      const finish=text=>{
        if(!active)return;
        active=false;entry.cancelExtra=null;cancelTimer();resolve(text);
      };
      entry.cancelExtra=()=>finish(null);
      const cancelTimer=this.wakeIn(expiresAt-this.now(),entry.cancelExtra);
      Promise.resolve().then(async()=>{
        if(!valid())return null;
        const compare=entry.supplement.comparison===true||entry.supplement.purchase===true;
        const question={...entry.supplement,discount:!compare,expiresAt};
        let result=await ask(entry.deferred?{...question,ifIdle:true}:question,valid);
        if(result?.code==='PREFETCH_BUSY'&&valid()){
          // No question was queued/sent. The card remains editable. If the
          // price has advanced to a real TTS slot in the meantime, ask now.
          if(entry.deferred){
            entry.quoteAnswer=null;this.viewer(entry.quoteId,'等待播报',{gender:'male'});return null;
          }
          result=await ask(question,valid);
        }
        if(!valid())return null;
        entry.continuation=entry.continuation||result?.continuation===true;
        if(!result?.ok||!result.reply?.trim())return null;
        entry.liveOpening=result.liveOpening;
        return result.reply;
      }).then(finish,()=>finish(null));
    }).then(script=>{
      if(!entry.dead&&entry.quoteAnswer===answer)this.viewer(entry.quoteId,script?'豆包已回复':'改播正常报价',{gender:'male'});
      return script;
    });
    entry.quoteAnswer=answer;
    return answer;
  }
  async prepare(entry,scene){
    entry.pending=true;
    if(scene==='quote'&&Number.isFinite(entry.deadline)){
      const remaining=entry.deadline-this.now();
      if(remaining<=0){this.expire(entry);return}
      entry.cancelTimeout=this.wakeIn(remaining,()=>this.expire(entry));
    }
    try{
      // Only one TTS job: use the complete answer or the normal quote on failure.
      const estimate=this.estimate(entry);
      if(estimate){
        const script=await estimate;
        if(entry.dead)return;
        if(script){
          entry.text=entry.answer=script;
          entry.voice.verbatim=true;
        }else if(entry.continuation&&entry.answer){
          entry.text=entry.answer;
        }
      }
      entry.synthAt=this.now();
      this.mark(entry,'开始合成');
      const b=await this.synth(speechLine(entry,entry.supplement),entry.key,scene,entry.deadline,entry.timeoutSeconds,entry.quoteId,entry.voice);
      if(entry.dead)return;
      if(scene==='quote'&&(b?.timedOut===true||this.now()>=entry.deadline)){this.expire(entry);return}
      if(!b?.length)throw Error('未返回音频');
      if(scene==='quote'&&!entry.idle)this.recordTake(entry);
      entry.bytes=b;this.mark(entry,'音频就绪');
      if(scene!=='missing')this.warmAudio(b);
    }catch(e){if(!entry.dead){this.settle(entry,'合成失败',e.message);this.report('已跳过本条播报：'+e.message)}}
    finally{entry.cancelTimeout?.();entry.pending=false;if(!entry.dead)this.drain()}
  }
  expireNames(viewer){
    const now=this.now();
    for(const [owner,slot] of this.names){
      if(now-slot.last>=NAME_IDLE_MS){this.names.delete(owner);continue}
      if(viewer===undefined)continue;
      if(owner===viewer){slot.last=now;slot.others=0}
      else if(++slot.others>=NAME_OTHER_COMMENTS)this.names.delete(owner);
    }
  }
  clearIdle(){
    // Cancelling the timer alone leaves the old synthetic quote occupying
    // the only TTS worker and its board hold. Never interrupt another viewer.
    for(const s of this.slots.values())if(s.idle){
      if(this.current?.slot===s){
        this.stop(false);
        const token=this.token;
        queueMicrotask(()=>{if(this.continuousPlayback&&token===this.token&&!this.current)this.drain('interrupted')});
      }
      this.kill(s,'真人留言优先');
    }
  }
  suppressMuted(){
    // Don't stop a clip mid-sentence. Drop only this viewer's unplayed
    // ordinary answers and fixed clips, never prices or price supplements.
    const muted=req=>this.guard.muted(req.id);
    this.replyQueue?.discard(muted,'REPLY_MUTED');
    const pending=new Set([...this.replyJobs,...this.commentQueue]);
    if(this.askingReply)pending.add(this.askingReply);
    for(const r of pending){
      if(r.dead||r.started||!muted(r.request))continue;
      r.dead=true;this.replyJobs.delete(r);
      if(r.pending&&r.request.startBy)this.yieldWaitingReply?.([r.key]);
      this.viewer(r.request.id,'刷屏暂停');
    }
    this.commentQueue=this.commentQueue.filter(r=>!r.dead);
    this.drain();
  }
  repeatAction(id,action){
    if(!action)return false;
    if(action==='warn'){
      const name=spokenNickname(this.guard.name(id));
      const gender=this.library.liveMaleOnly?'male':'female',key=this.ident();
      const text=addressViewer('老板，这条刚刚回过啦，别刷屏哈。',name,this.callViewer(name));
      this.viewer(id,'刷屏提醒',{gender});
      // Local announcement: no extra Doubao turn and no entry in the
      // viewer's answer history. Its own successful end arms the pause.
      this.commentQueue.push({key,warning:true,dynamic:true,request:{id,name},
        row:{clip:key,text},voice:{gender,viewerName:name}});
      this.drain();
    }else{
      this.viewer(id,action==='quiet'?'刷屏暂停':'重复留言');
      if(action==='quiet')this.suppressMuted();
    }
    return true;
  }
  recentInteraction(event,deal){
    // Follow events and "已关注" comments can arrive in either order.
    // A five-character pronunciation is never an identity. Use the full
    // display name (including emoji) only when one side lacks an account.
    const raw=String(event.userId||event.intent?.ref?.viewer||'').trim();
    const account=raw==='0'?'':raw;
    const display=String(event.name||'').trim();
    const full=['直播观众','没有昵称','匿名观众','匿名用户'].includes(display)?'':display;
    const seen=this.fanTimes??=new Set(),now=this.now();
    for(const item of seen){
      if(now-item.at>60000){seen.delete(item);continue}
      if(item.deal!==deal)continue;
      if(account&&item.account ? account===item.account : full&&full===item.full){
        if(account&&!item.account)item.account=account;
        return true;
      }
    }
    if(account||full)seen.add({at:now,account,full,deal});
    return false;
  }
  thankFan(event,deal=false){
    const id=event.id;
    if(this.recentInteraction(event,deal)){this.viewer(id,'重复留言');return}
    const name=spokenNickname(event.name);
    const text=deal?(name&&name!=='直播观众'?name+'，':'')+'点我头像私信我，咱们详细聊聊价格。':followThanks(event.name);
    const key=this.ident();
    this.commentQueue.push({key,clarify:true,dynamic:true,request:{id,name},row:{clip:key,text},voice:{gender:'male',viewerName:name}});
    this.drain();
  }
  comment(event={}){
    if(event.autoAtReceipt===false||!this.auto||!this.room||event.room!==this.room||!this.library)return;
    // Bridge redelivery may add a platform ID after the local receipt.
    // Keep the two namespaces separate; never dedupe by spoken nickname.
    const ids=[];
    if(event.eventId)ids.push('event:'+event.eventId);
    if(Number.isSafeInteger(event.id)&&event.id>0)ids.push('local:'+event.id);
    const duplicate=ids.some(key=>this.commentEvents.has(key));
    for(const key of ids)this.commentEvents.add(key);
    while(this.commentEvents.size>2000)this.commentEvents.delete(this.commentEvents.values().next().value);
    if(duplicate)return;
    this.clearIdle();
    const name=spokenNickname(event.name);
    this.viewer(event.id,'收到留言',{name:event.name,text:event.text});
    const viewer=event.userId?'id:'+event.userId:'name:'+name;
    this.expireNames(viewer);
    if(event.intent?.dealOffer){this.thankFan(event,true);return}
    if(event.intent?.route==='merged'){
      this.guard.revise(event);
      this.viewer(event.id,'已并入报价',{mergedInto:event.intent.mergedInto});
      return;
    }
    if(event.intent?.route==='repeat'){
      if(!this.repeatAction(event.id,this.guard.begin(event,'repeat')))this.viewer(event.id,'重复询价');
      return;
    }
    if(event.intent?.route==='quote'||(!event.intent?.route&&event.intent?.category===1)){
      this.guard.begin(event,'quote');
      this.viewer(event.id,'等待估价');return;
    }
    if(isFollowOnly(event.text)){this.thankFan(event);return}
    if(keywords.justThanks(event.text||'')){this.viewer(event.id,'道谢收尾');return}
    const priced=event.intent?.purchaseFollowup||event.intent?.conditionFollowup;
    if(this.repeatAction(event.id,this.guard.begin(event,priced?'supplement':'reply')))return;
    const request={id:event.id,name,ref:event.intent?.ref,question:event.text,receivedAt:event.receivedAt,previous:event.intent?.previous,
      linked:event.intent?.relation==='linked'};
    if(event.intent?.vehicleComparison){this.consult(request);return}
    if(event.intent?.purchaseFollowup){
      this.consult({...request,purchase:true});return;
    }
    if(event.intent?.conditionFollowup&&this.askReply){
      this.consult({...request,discount:true});return;
    }
    const hits=keywords.matches(this.library,event.text,event.intent);
    if(!hits.length){this.consult(request);return}
    const {scene,row}=hits.length===1?hits[0]:hits[Math.floor(this.rng()*hits.length)];
    const rule=row.commentRule,dynamic=rule.readName===true&&!!name;
    this.viewer(event.id,'已匹配话术',{gender:rule.gender||row.voiceGender||'male'});
    if(dynamic&&!this.names.has(viewer))this.names.set(viewer,{last:this.now(),others:0});
    this.commentQueue.push({key:this.ident(),bank:scene,row,signature:keywords.signature(row),
      request,text:name,voice:{gender:rule.gender||row.voiceGender||'male'},dynamic,viewer});
    this.drain();
  }
  setReplyHandler(ask){
    if(ask===this.askReply)return;
    // A lost connection can clear the handler while the IPC call is
    // resolving. Cancel that call; a buyer still gets the local price.
    const pending=!ask&&this.readReplyContext&&this.askingReply?.request;
    this.cancelConsults();this.askReply=ask;
    if(pending?.purchase)this.consult(pending);
  }
  cancelConsults(){
    this.prefetching=null;
    for(const entry of this.slots.values()){
      entry.cancelExtra?.();
      if(entry.deferred)entry.quoteAnswer=null;
    }
    this.replyQueue?.stop();this.replyQueue=null;
    if(this.askingReply)this.kill(this.askingReply);
    this.askingReply=null;
    for(const job of this.replyJobs)this.kill(job);
    this.replyJobs.clear();
    if(this.current?.comment?.generated)this.stop(false);
    this.commentQueue=this.commentQueue.filter(entry=>{
      if(!entry.generated)return true;
      this.kill(entry);return false;
    });
  }
  waitingForAnswer(req,ownSlot){
    // An answer enters the transcript only after it has been spoken. A
    // follow-up waits for its own topic, never for a different viewer.
    const ref=req?.ref;
    if(!req?.linked||!ref?.viewer)return false;
    const earlier=(id,other)=>id<req.id&&ref.viewer===other?.viewer&&
      ref.topic===other.topic&&ref.generation===other.generation;
    for(const s of this.slots.values()){
      if(s!==ownSlot&&!s.dead&&!s.terminal&&!s.idle&&earlier(s.quoteId,s.supplement?.ref||s.ref))return true;
    }
    const pending=r=>!r.dead&&earlier(r.request.id,r.request.ref);
    if(this.askingReply&&pending(this.askingReply))return true;
    if(this.replyQueue?.pending.some(({input})=>earlier(input.id,input.ref)))return true;
    for(const r of this.replyJobs)if(pending(r))return true;
    return this.commentQueue.some(pending);
  }
  consult(request){
    if((!this.askReply&&!(request.purchase&&this.readReplyContext))||!this.room||!this.auto){this.viewer(request.id,'豆包未启用');return}
    const now=this.now();
    if(!request.purchase&&!request.discount){
      const received=Number.isSafeInteger(request.receivedAt)?Math.min(now,request.receivedAt):now;
      request={...request,startBy:received+REPLY_WAIT_MS};
      if(expiredReply(request,now)){this.viewer(request.id,'回复过期',{reason:'EXPIRED_AT_INTAKE'});return}
    }
    this.replyQueue?.discard(req=>expiredReply(req,now),'REPLY_EXPIRED');
    const replyGender=req=>this.library.liveMaleOnly||req.discount||req.purchase?'male':'female';
    this.viewer(request.id,'等待回复',{gender:replyGender(request)});
    // The sender owns one question and at most two unsent ones. Once the
    // text arrives it belongs to the speech scheduler, not the sender.
    this.replyQueue??=new ReplyQueue(async req=>{
      const gender=replyGender(req);
      const entry=this.askingReply={request:req,key:this.ident(),generated:true,voice:{gender}};
      try{
        if(expiredReply(req,this.now())){this.viewer(req.id,'回复过期',{reason:'EXPIRED_BEFORE_SEND'});return}
        let result;
        if(this.askReply){
          this.viewer(req.id,'等待豆包',{gender});
          try{result=await this.askReply(req,()=>!entry.dead&&!expiredReply(req,this.now()));}
          catch(error){if(!req.purchase||!this.readReplyContext)throw error;}
        }
        if(!entry.dead&&(expiredReply(req,this.now())||result?.code==='REPLY_EXPIRED')){
          this.viewer(req.id,'回复过期',{reason:result?.questionSent===false?'EXPIRED_BEFORE_SEND':'EXPIRED_WAITING_DOUBAO'});return
        }
        if(!entry.dead&&!req.purchase&&!req.discount&&result?.code==='QUEUE_REPLACED'){this.viewer(req.id,'新留言替换');return}
        if(!entry.dead&&result?.skipSpeech){this.viewer(req.id,'仅记录补充');return}
        if(req.purchase&&!entry.dead&&!result?.basis&&this.readReplyContext){
          const prior=await this.readReplyContext({id:req.id,ref:req.ref,purchase:true});
          result={...result,basis:prior?.basis,continuation:prior?.continuation};
        }
        if(entry.dead)return;
        if(result?.ok)this.viewer(req.id,'豆包已回复',{gender});
        let text=result?.ok?spokenResponse(result.reply):'';
        if(text){
          entry.answer=text;
          entry.liveOpening=result.liveOpening;
          entry.continuation=result.continuation===true;
          entry.voice.verbatim=true;
        }else if(req.discount||req.purchase){
          // Offline / timed out: the previous explicit trade-in fallback.
          if(!result?.basis){this.viewer(req.id,'缺少报价参考');return}
          const call=result.continuation?req.name:this.callViewer(req.name);
          text=req.purchase?purchaseFallback(req.name,result.basis,call):normalLine(req.name,result.basis,call);
          entry.answer=answerContext(text,req.name);
          if(result.continuation&&entry.answer)text=entry.answer;
        }else throw Error(result?.failureReason||result?.code||'豆包未返回正文');
        entry.text=text;
        this.replyJobs.add(entry);
        // If the previous text was already submitted but is still waiting
        // behind a price, return it to the text pool. Only the main process
        // can tell a queued job from an active synthesis / quality retry.
        if(req.startBy&&this.yieldWaitingReply){
          const pending=[...this.replyJobs].filter(r=>r.pending);
          const older=pending.filter(r=>r.request.startBy&&byArrival(r,entry)<0);
          if(older.length&&pending.length>=this.replyWidth())this.yieldWaitingReply(older.map(r=>r.key));
        }
        this.prepareComment();
      }catch(e){if(!entry.dead){
        this.viewer(req.id,'豆包失败',{reason:e.message,gender});
        this.report('豆包回复：'+e.message)
      }}
      finally{
        if(this.askingReply===entry)this.askingReply=null;
        // A skipped/failed question also unblocks a related fixed clip.
        if(!entry.dead&&!entry.text&&this.commentQueue.length)this.drain();
      }
    },req=>expiredReply(req,this.now())||(!this.prefetching&&!this.waitingForAnswer(req)));
    const sender=this.replyQueue;
    void sender.submit(request).then(result=>{
      if(result?.code==='QUEUE_REPLACED'){
        this.viewer(request.id,'新留言替换');
        if(sender===this.replyQueue)this.drain();
      }
      if(result?.code==='QUEUE_CLOSED')this.viewer(request.id,'取消');
      if(result?.code==='REPLY_MUTED')this.viewer(request.id,'刷屏暂停');
      if(result?.code==='REPLY_EXPIRED')this.viewer(request.id,'回复过期',{
        reason:this.waitingForAnswer(request)?'EXPIRED_WAITING_PREVIOUS':'EXPIRED_BEFORE_SEND'});
    });
  }
  async renderReply(entry){
    const text=entry.text;
    const req=entry.request,gender=entry.voice.gender;
    try{
      entry.pending=true;
      this.viewer(req.id,'开始合成',{gender});
      entry.synthAt=this.now();
      const bytes=await this.synth(speechLine(entry,req),entry.key,req.discount||req.purchase?'quote':'reply',undefined,
        req.discount||req.purchase?specialQuoteSeconds(this.settings().quoteTimeoutSeconds):undefined,undefined,
        {...entry.voice,question:req.question,viewerName:req.name,replyStartBy:req.startBy});
      if(entry.dead)return;
      if(bytes?.expiredReply){this.replyJobs.delete(entry);this.viewer(req.id,'回复过期',{reason:'EXPIRED_IN_TTS_QUEUE'});return}
      if(bytes?.yieldedReply){this.viewer(req.id,'等待播报',{gender});return}
      if(bytes?.timedOut)throw Error('报价语音生成超时');
      if(!bytes?.length)throw Error('语音生成失败');
      this.recordTake(entry);
      this.viewer(req.id,'音频就绪',{gender});
      entry.row={clip:entry.key,text,bytes};
      this.warmAudio(bytes);
      this.commentQueue.push(entry);
    }catch(e){if(!entry.dead){
      this.replyJobs.delete(entry);
      this.viewer(req.id,'合成失败',{reason:e.message,gender});
      this.report('评论语音：'+e.message);
    }}finally{
      entry.pending=false;
      queueMicrotask(()=>{if(!entry.dead)this.drain()});
    }
  }
  nicknameKey(entry){
    const gender=entry.voice.gender,source=this.library.references?.[gender];
    return JSON.stringify([entry.text,gender,source?.id,source?.refText,this.cacheProfile()]);
  }
  async nickname(entry){
    const key=this.nicknameKey(entry);
    const slot=this.names.get(entry.viewer);
    if(slot?.key===key)return slot.bytes;
    const bytes=await this.synth(entry.text,entry.key,entry.missing?'missing':'comment',undefined,undefined,undefined,entry.voice);
    if(!entry.dead&&bytes?.length&&slot&&this.names.get(entry.viewer)===slot){
      slot.key=key;slot.bytes=bytes;
    }
    return bytes;
  }
  prepareComment(){
    if(!this.room||!this.auto)return;
    const width=this.replyWidth()===2?2:1;
    this.prepareReplies(width);
    this.preparePrefixes(width);
  }
  prepareReplies(width){
    // Keep waiting answers as text. Submit up to the configured width and
    // prime the next take as soon as one finishes, not when playback starts.
    // Prefixes and replies feed the same bounded native pool independently.
    let jobs=width,space=width+1;
    const waiting=[],now=this.now();
    for(const r of this.replyJobs){
      if(r.dead||r.playing)continue;
      if(r.pending)jobs--;
      if(r.pending||r.row){space--;continue}
      if(expiredReply(r.request,now)){
        this.replyJobs.delete(r);this.viewer(r.request.id,'回复过期',{reason:'EXPIRED_BEFORE_TTS'});continue;
      }
      waiting.push(r);
    }
    // Reorder ordinary texts only. Don't move a price follow-up, a job
    // already running, or a completed waveform behind newer messages.
    const recent=waiting.filter(r=>r.request.startBy).sort(byArrival);
    for(const original of waiting){
      if(jobs<=0||space<=0)break;
      const r=original.request.startBy?recent.pop():original;
      jobs--;space--;void this.renderReply(r);
    }
  }
  preparePrefixes(width){
    let jobs=width,space=width+1;
    const owners=new Set();
    for(const r of this.commentQueue){
      if(r.dead||r.playing||(!r.dynamic&&!r.clarify&&!r.warning))continue;
      if(r.pending){jobs--;if(r.viewer)owners.add(r.viewer)}
      if(r.pending||r.bytes||r.row.bytes)space--;
    }
    for(const r of this.commentQueue){
      if(space<=0)break;
      if(!r.dynamic||r.pending||r.bytes||r.dead||r.started)continue;
      // A cached name is already playable even if every TTS lane is busy.
      const slot=r.viewer&&this.names.get(r.viewer);
      if(slot?.bytes&&slot.key===this.nicknameKey(r)){
        r.bytes=slot.bytes;space--;
        this.viewer(r.request.id,'音频就绪',{gender:r.voice.gender});continue;
      }
      if(jobs<=0||owners.has(r.viewer))continue;
      if(r.viewer)owners.add(r.viewer);
      jobs--;space--;this.preparePrefix(r);
    }
  }
  preparePrefix(entry){
    entry.pending=true;
    const whole=entry.clarify||entry.warning;
    this.viewer(entry.request.id,whole?'开始合成':'生成称呼',{gender:entry.voice.gender});
    Promise.resolve().then(()=>entry.dead?null:whole?
      this.synth(entry.row.text,entry.key,'reply',undefined,undefined,undefined,entry.voice):this.nickname(entry))
      .then(bytes=>{if(entry.dead)return;if(!bytes?.length)throw Error('未返回音频');
        if(whole){entry.row.bytes=bytes;entry.dynamic=false}
        else entry.bytes=bytes;
        if(whole)this.warmAudio(bytes);
        this.viewer(entry.request.id,'音频就绪',{gender:entry.voice.gender});})
      .catch(error=>{if(entry.dead)return;this.commentQueue=this.commentQueue.filter(r=>r!==entry);
        this.viewer(entry.request.id,'合成失败',{reason:error.message});this.report('评论话术生成失败：'+error.message);})
      .finally(()=>{entry.pending=false;if(!entry.dead)this.drain()});
  }
  async readComment(entry){
    // Keep a slow IPC/disk read out of the single playback slot. Store the
    // bytes on this ticket only, never on a row from the shared library.
    entry.loading=true;
    try{
      const bytes=await this.load(entry.row.clip,entry.row);
      if(entry.dead)return;
      if(!bytes?.length)throw Error('未返回音频');
      entry.body=bytes;
      this.warmAudio(bytes,entry.dynamic?entry.bytes:undefined);
    }catch(error){
      if(entry.dead)return;
      this.commentQueue=this.commentQueue.filter(r=>r!==entry);
      this.viewer(entry.request.id,'播放失败',{reason:error.message});
      this.report('评论话术读取失败：'+error.message);
    }finally{
      entry.loading=false;
      queueMicrotask(()=>{if(!entry.dead)this.drain()});
    }
  }
  readyComment(){
    let reading=0;
    for(const r of this.commentQueue){
      if(r.dead||r.started||(r.dynamic&&!r.bytes)||this.waitingForAnswer(r.request))continue;
      if(r.row.bytes||r.body)return r;
      if(r.loading)reading++;
      else if(reading<2){reading++;void this.readComment(r)}
    }
  }
  cue(scene,room,event={}){
    if(!this.auto||!room||room!==this.room||!this.library){
      if(scene==='quote')this.release({id:event.id,room});
      return;
    }
    const now=this.now();
    if(scene==='fanThanks'){this.thankFan(event);return}
    if(scene==='identity'){this.guard.identify(event.id,event.userId);return}
    if(scene==='withdrawQuote'){
      const old=this.slots.get(event.id);
      if(!old){this.viewer(event.id,'已并入报价');return;}
      if(old.audible||old.dead||old.idle)return;
      if(this.current?.slot===old)super.stop(false);
      old.dead=true;
      if(old.pending)this.abort(old.key);
      this.settle(old,'已并入报价');
      this.drain();return;
    }
    const revising=scene==='reviseQuote';
    if(revising){
      const old=this.slots.get(event.id);
      if(!old||old.dead||old.idle||old.audible||!event.supplement)return;
      // A slot can be selected while load()/the audio device is still
      // pending. Invalidate that read without releasing the active card.
      if(this.current?.slot===old)super.stop(false);
      // Replace in the same Map position. kill()/settle() would release
      // the board hold and let the next price appear before this one.
      old.dead=true;old.cancelExtra?.();old.cancelTimeout?.();old.cancelGrace?.();
      if(this.prefetching===old.quoteAnswer)this.prefetching=null;
      if(old.pending)this.abort(old.key);
      scene='quote';
    }
    if(scene==='welcome'){
      const name=spokenNickname(event.name);
      if(name)this.welcomeViewer={name,viewer:event.viewer};
      return;
    }
    if(scene==='featured'){
      this.featured=event.id;
      const entry=this.slots.get(event.id);
      if(entry?.pending){
        const remaining=entry.started+QUOTE_GRACE_MS-now;
        if(remaining>0)entry.cancelGrace=this.wakeIn(remaining,()=>this.drain());
      }
      this.drain();return;
    }
    // A negative lookup can authorize one clarification, never override an
    // admission, a price or a terminal error for the same live comment.
    if(event.id!=null){
      const state=this.modelLookups.get(event.id);
      if(scene==='missing'&&state&&(state!=='looking'||!event.lookupUnresolved))return;
      if(scene==='quoteState'&&event.stage==='豆包识别车型'){
        if(!state)this.modelLookups.set(event.id,'looking');
      }else if(scene==='admitted'||scene==='quote'||scene==='missing'&&event.lookupUnresolved||
          scene==='quoteState'&&['等待估价','估价失败','取消','重复询价'].includes(event.stage)){
        this.modelLookups.set(event.id,'closed');
      }
      if(this.modelLookups.size>4096)this.modelLookups.delete(this.modelLookups.keys().next().value);
    }
    if(scene==='quoteState'&&event.stage!=='豆包识别车型'){
      if(event.stage==='重复询价'&&this.repeatAction(event.id,this.guard.noPrice(event.id)))return;
      this.viewer(event.id,event.stage,{reason:event.reason});return;
    }
    if(scene==='admitted'||(scene==='quoteState'&&event.stage==='豆包识别车型')){
      const lookup=scene==='quoteState';
      if(lookup)this.viewer(event.id,event.stage,{reason:event.reason});
      this.commentQueue=this.commentQueue.filter(r=>{
        if(!r.missing||r.started)return true;
        const same=event.id!=null&&r.request?.id===event.id;
        if(!same&&(lookup||!event.viewer||r.owner!==event.viewer))return true;
        this.kill(r,lookup?'等待车型识别':'已补全车辆信息');return false;
      });
      if(lookup){this.prepareComment();return}
      if(event.viewer&&this.miss?.viewer===event.viewer){if(this.current?.miss===this.miss)this.stop(false);this.kill(this.miss);this.miss=null}
      this.prepareComment();return;
    }
    if(!this.library.scenes[scene]){if(scene==='quote')this.release({id:event.id,room});return}
    if(scene==='missing'){
      // A classified, identified comment is a direct viewer reply, not a
      // periodic generic reminder. A playing intro must not swallow it.
      if(Number.isSafeInteger(event.id)&&event.id>0){
        const clips=rowsForReason(this.library.scenes.missing.rows,event.code);
        if((clips.length||event.clarify)&&this.repeatAction(event.id,this.guard.noPrice(event.id,true)))return;
        if((!clips.length||event.choices?.length===2)&&event.clarify){
          // Local, amount-free follow-up. Say the name and the one missing
          // detail in a single take, never speak the model lookup response.
          const name=spokenNickname(event.name),answer=clarification(event.code,event.choices),key=this.ident();
          const gender='male';
          this.viewer(event.id,'补充资料',{gender,reason:event.code});
          this.commentQueue.push({key,clarify:true,missing:true,owner:event.viewer,dynamic:true,
            row:{clip:key,text:addressViewer(answer,name,this.callViewer(name))},request:{id:event.id,name,ref:event.ref,question:''},
            answer,voice:{gender,viewerName:name}});
          this.drain();return;
        }
        if(!clips.length){this.viewer(event.id,'缺少提醒录音',{reason:event.code});return}
        const row=this.choose('missing-'+event.code,clips),gender=row.voiceGender||'male';
        const name=spokenNickname(event.name);
        this.viewer(event.id,'补充资料',{gender,reason:event.code});
        this.commentQueue.push({key:this.ident(),bank:'missing',row,signature:keywords.signature(row),
          missing:true,owner:event.viewer,request:{id:event.id,name,ref:event.ref,question:''},dynamic:!!name,
          text:this.callViewer(name)+'，',voice:{gender}});
        this.drain();return;
      }
      if(now-this.lastMissing<60000||this.current||this.slots.has(this.featured))return;
      const clips=rowsForReason(this.library.scenes.missing.rows,event.code);
      if(!clips.length)return;
      this.kill(this.miss);
      const custom=this.choose('missing-'+event.code,clips);
      const entry=this.miss={key:this.ident(),id:event.id,ref:event.ref,viewer:event.viewer,code:event.code,until:now+10000,
        custom,text:(this.callViewer(spokenNickname(event.name))||'老板')+'，',voice:{gender:custom.voiceGender||'male'}};
      void this.prepare(entry,scene);return;
    }
    if(scene!=='quote'||event.id==null||(!revising&&this.slots.has(event.id)))return;
    if(event.idle&&(this.askingReply||this.replyJobs.size||this.commentQueue.length||this.slots.size)){
      this.release({id:event.id,room});return;
    }
    if(!event.idle)this.clearIdle();
    const spoken=amount.conversational(event.low,event.high);
    if(!spoken||!String(event.series||'').trim()){this.release({id:event.id,room});return}
    event={...event,series:amount.spokenSeries(event.series)};
    if(!this.slots.size)this.quoteRun=0;
    const settings=this.settings(),timeoutSeconds=event.supplement&&this.askReply
      ?specialQuoteSeconds(settings.quoteTimeoutSeconds):quoteSeconds(settings.quoteTimeoutSeconds);
    const options=quoteTemplates(settings.templates);
    const started=Number.isFinite(event.issuedAt)?Math.min(now,event.issuedAt):now;
    const name=conversation.readableName(spokenNickname(event.name),event.name);
    const continuation=!!(event.reprice?.continuation||event.supplement?.continuation);
    const plain=!event.reprice&&!event.assumedModel&&!event.supplement;
    const turns=this.last.quoteTurns??=[];
    const plan=plain&&options===templates
      ?conversation.plan(event,spoken,name,turns,this.rng,n=>this.callViewer(n)):null;
    // A real first quote has a single leading call-out. Never request a
    // second take for the name or the read-back, even for a custom voice.
    const call=plan||continuation?'':plain?name:this.callViewer(name);
    const recap=!continuation&&!event.idle&&!plan?conversation.facts(event):null;
    const detailed=recap?{...event,series:recap.vehicle+(recap.km?'跑了'+recap.km:'')}:event;
    let text=plan?plan.text:event.reprice&&!event.supplement?revisedLine(event,name,spoken,call)
      :event.assumedModel?addressViewer('这台我先按'+event.assumedModel+'给你估，'+
        (recap?.km?'跑了'+recap.km+'的话，':'')+'正常收车大概在'+spoken+'左右'+
        (event.supplement?.purchase?'，这不是个人买入价。':'。'),name,call)
      :event.recoveredModel?addressViewer(detailed.series+'，收车大概在'+amount.chatPrice(spoken)+'左右。',name,call)
      :event.supplement?.purchase?purchaseFallback(name,detailed,call)
      :event.supplement?normalLine(name,detailed,call)
      :(call?call+'，':'')+customLine(this.choose('q-tpl',options.map((text,id)=>({text,id}))),event,spoken);
    if(continuation)text=answerContext(text,name);
    if(!plain&&!event.supplement){
      turns.push({id:'special',place:call?'lead':'none'});
      if(turns.length>7)turns.shift();
    }
    const deadline=this.engineTimesQuotes&&!event.idle?undefined:started+timeoutSeconds*1000;
    const entry={key:this.ident(),room,quoteId:event.id,ref:event.ref,started,timeoutSeconds,deadline,continuation,text,
      voice:{gender:'male',viewerName:name,...(plan?{nameAt:plan.nameAt,quoteDelivery:plan.delivery}:{})},
      contextText:plan?.context,idle:event.idle===true,
      answer:event.supplement?answerContext(text,name):undefined,basis:event.supplement?{series:event.series,low:event.low,high:event.high}:null,
      recap:event.supplement&&recap?{...recap,assumedModel:event.assumedModel}:null,
      supplement:event.supplement&&{...event.supplement,name,question:event.supplement.text}};
    this.slots.set(event.id,entry);
    if(this.engineTimesQuotes&&!entry.idle){
      entry.deferred=true;this.prepareAhead();
      if(entry.deferred)this.viewer(event.id,'等待播报',{gender:'male'});
    }else void this.prepare(entry,scene);
  }
  clearHandoff(){
    const wait=this.handoff;
    this.handoff=null;
    wait?.cancel?.();
    const stock=this.stockWait;
    this.stockWait=null;stock?.cancel?.();
  }
  quotePhase({id,key,phase,at}){
    const s=this.slots.get(id);
    if(!s?.pending||s.dead||s.key!==key||!Number.isFinite(at)||at<s.synthAt)return;
    if(phase==='running'){
      s.laneAt=at;s.checking=false;
    }else if(phase==='retrying'){
      s.laneAt=null;s.checking=false;
    }else if(phase==='checking'){
      s.checking=true;
      // A quality check is normally brief. If the next intro exists only as
      // a scheduled source, leave this breath open; never cut audible words.
      if(this.continuousPlayback&&this.featured===id&&this.current?.introPick&&this.current.flow.unheard?.()){
        this.stop(false);this.drain('intro');
      }
    }
  }
  recordTake(entry){
    // In a single lane the next request may have been submitted before the
    // previous one finished. Do not charge it the previous take's run time.
    const now=this.now(),ms=now-Math.max(entry.synthAt,this.lastTakeAt??entry.synthAt);
    this.lastTakeAt=now;
    if(ms>0)this.recentTakes.push(ms);
    if(this.recentTakes.length>3)this.recentTakes.shift();
    if(entry.laneAt!=null&&now>entry.laneAt){
      this.laneTimes.push(now-entry.laneAt);
      if(this.laneTimes.length>5)this.laneTimes.shift();
    }
  }
  async warmAudio(bytes,prefix){
    // Best effort: the normal playback path owns all error reporting.
    if(!this.continuousPlayback)return;
    try{return await this.prime?.(bytes,prefix)}catch{return undefined}
  }
  warmWelcome(){
    if(!this.continuousPlayback||!this.prime||this.welcomeDue===null||this.current?.scene==='welcome'&&!this.current.nameOnly)return;
    if(!this.welcomeTask&&this.welcomeDue-this.now()>12000)return;
    const row=this.welcomeTask?.custom||this.draw('welcome-stock',this.library.scenes.welcome.rows)?.row;
    if(!row?.clip||this.welcomeRead?.clip===row.clip)return;
    const audio=Promise.resolve().then(()=>this.load(row.clip,row));
    const read=this.welcomeRead={clip:row.clip,audio};
    audio.then(bytes=>this.warmAudio(bytes),()=>{if(this.welcomeRead===read)this.welcomeRead=null});
  }
  playWelcome(row){
    const read=this.welcomeRead;
    this.welcomeRead=null;
    this.speak(row,{scene:'welcome'},read?.clip===row.clip?read.audio:undefined);
  }
  warmIntro(){
    if(!this.continuousPlayback||!this.prime||!this.auto||!this.room)return;
    const keep=new Set();
    const read=pick=>{
      const row=pick?.row;
      if(!row?.clip)return;
      const id=row.clip;
      keep.add(id);
      if(this.introReads.has(id))return;
      const audio=Promise.resolve().then(()=>this.load(id,row));
      this.introReads.set(id,audio);
      audio.then(bytes=>this.warmAudio(bytes)).then(ms=>{
        if(ms>0&&this.introReads.get(id)===audio)this.clipLengths.set(id,ms);
      },()=>{if(this.introReads.get(id)===audio)this.introReads.delete(id)});
    };
    // One normal candidate and at most one shorter alternative. Reading
    // is not a draw: an arriving price cannot eat an ordered line.
    read(this.introPick());
    if(this.slots.size||this.replyJobs.size)read(this.introPick(5000));
    for(const id of this.introReads.keys())if(!keep.has(id))this.introReads.delete(id);
  }
  prepareQuoteTail(){
    const group=this.library.scenes.quote;
    if(group?.enabled===false||!group?.rows?.length){this.quoteTail=null;return}
    const key=JSON.stringify([group.mode,group.rows.map(r=>[r.id,r.clip])]);
    if(this.quoteTail?.key===key)return this.quoteTail;
    const row=this.pick('quote');
    if(!row?.clip)return;
    // Read this one existing recording while the third price is playing.
    // Only its successful completion consumes the tail. No TTS or timer.
    const audio=Promise.resolve().then(()=>this.load(row.clip,row));
    // An aborted price or a room change may leave no consumer. start()
    // still sees the original rejection and follows its normal error path.
    audio.then(bytes=>this.warmAudio(bytes),()=>{});
    return this.quoteTail={key,row,audio};
  }
  heardIntro(tag){
    if(tag.seenIntro||!tag.words)return;
    tag.seenIntro=true;
    this.lastTailText=tag.topicTail?tag.words:null;
    this.topicHistory=[tag.words,...this.topicHistory.filter(t=>t!==tag.words)].slice(0,12);
  }
  prepareTopic(entry){
    const options=topics.eligible(entry,this.library.scenes.intro);
    if(!options)return;
    const {topic,rows}=options;
    // Prefer a different script, not the other voice of the same script.
    const unused=rows.filter(r=>!this.topicHistory.includes(r.text));
    const row=unused.length?unused[Math.floor(this.rng()*unused.length)]:
      rows.reduce((a,b)=>this.topicHistory.indexOf(a.text)>this.topicHistory.indexOf(b.text)?a:b);
    if(this.topicHistory[0]===row.text)return;
    const receipt={...entry.request,answer:entry.answer||entry.row.text};
    const plan={row,topic,receipt};
    plan.audio=this.introReads.get(row.clip)??Promise.resolve().then(()=>this.load(row.clip,row));
    plan.audio.then(bytes=>this.warmAudio(bytes),()=>{plan.failed=true});
    return plan;
  }
  validTopic(plan){
    const bank=this.library?.scenes.intro;
    return !plan.failed&&bank?.enabled!==false&&bank?.rows.some(r=>r.id===plan.row.id&&r.clip===plan.row.clip&&
      r.topicLink?.topics?.includes(plan.topic));
  }
  speak(row,tag,preloaded){
    this.clearHandoff();
    if(tag.scene==='comment')tag.topicPlan=this.prepareTopic(tag.comment);
    const flow={clock:this.audioClock,enabled:this.continuousPlayback,gapMs:this.playbackGapMs,
      scene:tag.scene,nameOnly:tag.nameOnly,afterQuote:tag.afterQuote,
      group:row.groupMode==='variants'?undefined:row.groupId,
      gender:tag.slot?.voice?.gender||tag.comment?.voice?.gender||tag.welcome?.voice?.gender||row.voiceGender||'male',
      unheard:this.continuousPlayback&&this.prime?()=>true:null};
    void this.start(row,{...tag,flow,words:row.text},preloaded??tag.comment?.body);
    if(tag.scene==='quote'&&this.afterCount===QUOTES_PER_TAIL-1)this.prepareQuoteTail();
  }
  dueIn(now,slot){
    // Only estimate work already in synthesis. A lookup or a queued text is
    // not a reason for silence. This estimate never delays a ready ticket.
    const clock=this.continuousPlayback&&this.quoteClock;
    const estimate=r=>{
      if(!r?.pending||r.dead||r.idle||r.synthAt==null)return Infinity;
      if(r.quoteId!=null&&clock){
        if(r.checking)return 0;
        if(r.laneAt==null)return Infinity;
        if(this.laneTimes.length){
          const times=this.laneTimes.slice().sort((a,b)=>a-b);
          return Math.max(0,times[Math.floor(times.length/2)]-(now-r.laneAt));
        }
      }
      if(!this.recentTakes.length||this.replyWidth()>1)return 0;
      return Math.max(0,Math.min(...this.recentTakes)-(now-Math.max(r.synthAt,this.lastTakeAt??r.synthAt)));
    };
    const price=estimate(slot);
    // A reply may take over a stock intro; a price has to wait for its end.
    // Don't spend all the short scripts while a price is still waiting in line.
    if(this.continuousPlayback&&Number.isFinite(price))return price;
    let ms=price;
    for(const r of this.replyJobs){
      const t=estimate(r);
      // Once an estimate has passed it says nothing about the next breath.
      if(t>0||!clock)ms=Math.min(ms,t);
    }
    if(this.commentQueue.some(r=>!r.dead&&!r.started&&(r.pending||r.loading)))return 0;
    return ms;
  }
  handingOff(now,ms,afterPrice,slot){
    // Avoid opening a long uninterruptible intro for the final fraction of
    // an active check. No such reservation for work still waiting in line.
    let limit=STOCK_HANDOFF_MS;
    if(slot?.laneAt!=null)limit=PRICE_CHECK_MS;
    if(!this.continuousPlayback||afterPrice&&(!this.quoteClock||ms>limit))limit=PRICE_HANDOFF_MS;
    if(ms>limit)return false;
    if(!this.handoff){
      // Don't add a whole timer on top of a recording's natural release.
      // Reserve the same small lead-in that the decoder keeps on the next clip.
      if(this.continuousPlayback&&this.playbackGapMs!=null)limit=Math.min(limit,this.playbackGapMs);
      const prior=this.continuousPlayback&&this.audioClock.last;
      const spent=prior?Math.max(0,(prior.ctx.currentTime-prior.end)*1000)+70:0;
      const remaining=Math.ceil(limit-spent);
      if(remaining<=0)return false;
      const wait=this.handoff={until:now+remaining,afterPrice};
      wait.cancel=this.wakeIn(remaining,()=>{
        if(this.handoff===wait){wait.until=0;this.drain()}
      });
    }
    return now<this.handoff.until;
  }
  playIntro(ms){
    if(!this.continuousPlayback){
      const row=this.nextIntro();
      if(!row)return false;
      this.speak(row,{scene:'intro'});return true;
    }
    const pick=this.introPick(ms>=12000?Infinity:ms);
    if(!pick)return false;
    const audio=this.introReads.get(pick.row.clip);
    this.speak(pick.row,{scene:'intro',introPick:pick},audio);return true;
  }
  drain(finishedScene){
    if(!this.room||!this.auto||!this.library)return;
    // One opportunity, at the end of the *matching* answer only. Never
    // enqueue a follow-on behind another viewer or resurrect one on a timer.
    const topic=finishedScene==='comment'?this.nextTopic:null;
    this.nextTopic=null;
    // Playback receipts, cancelled quotes and failed takes can unblock a
    // follow-up. Neither the sender nor the TTS worker waits for a quiet room.
    this.replyQueue?.pump();
    this.prepareComment();
    if(!this.current&&this.afterDue){
      this.afterDue=false;
      const tail=this.prepareQuoteTail();
      this.quoteTail=null;
      if(tail){
        this.trace({scene:'quote',stage:'每三次报价追加录音'});
        this.speak(tail.row,{scene:'intro',afterQuote:true},tail.audio);return;
      }
    }
    const now=this.now(),visible=this.slots.get(this.featured),ready=visible?.bytes&&visible;
    if(this.welcomeDue===null)this.armWelcome();
    if(now>=this.welcomeDue&&!this.welcomeWaiting){
      this.welcomeWaiting=true;this.trace({scene:'welcome',stage:'定时已到，等待空闲'});
    }
    const reply=this.readyComment();
    // Releasing a price and receiving the next featured card are separate IPC
    // events. Don't let a reply steal the second ready price in between.
    const next=!visible&&this.featured!=null&&this.slots.values().next().value;
    const awaitingCard=next?.bytes&&!next.idle;
    const replyTurn=reply&&(this.quoteRun>=QUOTES_PER_REPLY||(!awaitingCard&&(!ready||ready.idle)));
    // Interrupt a greeting (including its name) only when the next slot can
    // actually start. stop(false) also invalidates late reads and callbacks.
    if(this.current?.scene==='welcome'&&!this.current.preview&&(ready||replyTurn)){
      this.trace({scene:'welcome',stage:replyTurn?'被观众回复打断':'被报价打断'});
      this.stop(false);
    }
    // Hold the prepared price and its card until the introduction ends.
    // A viewer reply can still take over the intro on its own turn.
    if((replyTurn||(this.continuousPlayback&&ready&&this.current?.flow?.unheard?.()))&&!this.current?.afterQuote&&
      this.current?.scene==='intro'&&!this.current.preview)this.stop(false);
    if(ready&&this.current?.scene==='missing'&&!this.current.preview)this.stop(false);
    if(this.miss&&!this.miss.started&&this.miss.until<=now){this.kill(this.miss);this.miss=null}
    if(this.current){
      if(!this.current.preview)this.warmWelcome();
      return;
    }
    if(ready&&!replyTurn){
      this.kill(this.miss);this.miss=null;
      const bytes=ready.bytes;ready.bytes=null;
      this.speak({clip:ready.key,bytes,text:ready.text},{scene:'quote',slot:ready});return
    }
    if(replyTurn){
      reply.started=true;
      this.speak(reply.row,{scene:'comment',comment:reply,...(reply.dynamic?{prefixBytes:reply.bytes}:{})});return;
    }
    if(awaitingCard)return;
    if(topic&&this.validTopic(topic)&&!this.miss?.bytes){
      this.trace({scene:'intro',stage:'顺势接话',topic:topic.topic,id:topic.receipt.id});
      this.speak(topic.row,{scene:'intro',topicTail:topic},topic.audio);return;
    }
    // Never hold a ready viewer reply or price behind this window. An IPC
    // card change, a tick or a second job must not restart the same wait.
    const natural=this.continuousPlayback&&!!(finishedScene||this.handoff||this.stockWait);
    const afterPrice=finishedScene==='quote'||!!this.handoff?.afterPrice;
    const slot=visible||next;
    const due=this.dueIn(now,slot);
    const working=slot?.laneAt!=null;
    // Preserve short cuts for an actual approaching price. A text waiting for
    // the worker has no reliable finish time and a reply may interrupt anyway.
    // Allow a small margin for variable delivery speed and final checks.
    const fit=working?due*1.10:this.quoteClock&&(slot||!due)?Infinity:due;
    if((natural||afterPrice)&&!this.stockWait){
      // After a spoken welcome name, its body is the same utterance. Only an
      // actually ready price/reply above can take over between its two parts.
      if((!this.continuousPlayback||!this.welcomeTask?.follow)&&this.handingOff(now,due,afterPrice,slot))return;
      this.clearHandoff();
      if(afterPrice&&this.playIntro(fit))return;
    }
    if(!natural&&visible?.pending&&now-visible.started<QUOTE_GRACE_MS)return;
    if(this.welcomeTask){
      const r=this.welcomeTask;
      if(r.follow||(!r.pending&&!r.bytes&&!r.started)){
        this.welcomeTask=null;this.playWelcome(r.custom);return;
      }
      if(r.bytes){
        r.started=true;const bytes=r.bytes;r.bytes=null;
        this.speak({clip:r.key,bytes,text:r.text},{scene:'welcome',nameOnly:true,welcome:r});return;
      }
    }
    if(!this.welcomeTask&&this.welcomeDue!==null && now>=this.welcomeDue){
      this.armWelcome();const row=this.choose('welcome-stock',this.library.scenes.welcome.rows);
      if(row){
        this.trace({scene:'welcome',stage:'选中欢迎语'});
        const viewer=this.welcomeViewer;this.welcomeViewer=null;
        if(viewer){
          const entry=this.welcomeTask={key:this.ident(),custom:row,text:viewer.name+'，',
            voice:row.voiceGender?{gender:row.voiceGender}:undefined};
          void this.prepare(entry,'welcome');
          this.warmWelcome();
          if(natural)this.playIntro(fit);
          return;
        }
        this.playWelcome(row);return;
      }
      this.trace({scene:'welcome',stage:'没有欢迎语录音'});
    }
    // The transport schedules a breath on its audio clock. The old idle
    // guard only applies at startup, after manual stops or playback errors.
    if(!natural&&now-this.idle<3000)return;
    if(this.miss?.bytes){const r=this.miss;r.started=true;this.lastMissing=now;const b=r.bytes;r.bytes=null;
      // Join the salutation and the selected recording in one playback slot.
      this.speak(r.custom,{scene:'missing',miss:r,prefixBytes:b});return}
    if(this.miss?.pending)return;
    // With the shortest manual pause the retained WAV edges already use
    // most of the available breath. Let the audio clock schedule it directly.
    const receipt=this.playbackGapMs===200?0:STOCK_RECEIPT_MS;
    if(natural&&finishedScene&&!afterPrice&&!this.stockWait&&now-this.idle<receipt){
      const wait=this.stockWait={until:now+receipt};
      wait.cancel=this.wakeIn(receipt,()=>{
        if(this.stockWait===wait){wait.until=0;this.drain()}
      });
      return;
    }
    if(this.stockWait){
      if(now<this.stockWait.until)return;
      this.clearHandoff();
    }
    this.playIntro(fit);
  }
  tick(){
    this.guard.prune();
    this.replyQueue?.discard(req=>expiredReply(req,this.now()),'REPLY_EXPIRED');
    this.expireNames();
    for(const s of this.slots.values())if(s.pending&&Number.isFinite(s.deadline)&&this.now()>=s.deadline)this.expire(s);
    this.drain();
    if(this.room&&this.auto)this.prefetchQuoteAnswer();
  }
}
// One boundary for live and replay. Never forward internal or account IDs.
function replyInput({name,question,facts,discount,comparison,purchase,expiresAt,ifIdle,startBy},prior={}){
  return {name,prompt:question,facts:facts||prior.facts||'',context:prior.context||'',
    ...(Number.isSafeInteger(startBy)?{replyStartBy:startBy}:{}),
    ...(ifIdle?{ifIdle:true}:{}),
    ...(prior.continuation?{continuation:true}:{}),
    ...(!facts&&prior.priceCheck?{priceCheck:prior.priceCheck}:{}),
    ...(!facts&&prior.trim?{trim:prior.trim}:{}),
    ...(purchase?{purchase:true,expiresAt}:discount?{discount:true,expiresAt}:comparison?{comparison:true,expiresAt}:{})};
}
// A saved room or an opening tab must not start playback. After capture has
// started, a drop in the upstream feed is not a request to discard the queue.
function livePlaybackRoom(status,activeRoom){
  if(!status?.room||status.captureRequested===false)return '';
  const capture=status.process?.capture;
  const listening=status.state==='connected'&&capture?.room===status.room&&capture.phase==='listening';
  const retain=status.captureRequested===true&&status.room===activeRoom;
  return listening||retain?status.room:'';
}
const out={LivePlayer,addressLiveReply,followThanks,isFollowOnly,liveSpeechRequest,livePlaybackRoom,replyInput,spokenNickname,spokenResponse,salutation,reasonLabels,rowsForReason,templates,quoteTemplates,quoteTimeout,validQuoteSeconds,quoteSeconds,QUOTES_PER_REPLY};
if(typeof module!=='undefined'&&module.exports)module.exports=out;else root.LiveVoices=out;
})(globalThis);
