'use strict';

const { makeParser } = require('./live-parser');
const {card:publicCard}=require('./app/live-public');
const { boardPhoto } = require('./vehicle-photos');
const { avatarUrl } = require('./app/queued-avatar');
const {DEFAULT_HISTORY_CARD_COUNT,validHistoryCardCount}=require('./app/board-card-settings');
const HOLD_MS = 7000;
const MAX_HISTORY = 1 + 4; // Preserve the existing five-quote repeat-detection window.
const BLOCKING = new Set(['AUTH_REQUIRED','NO_ACCOUNT','RATE_LIMITED','CAPTCHA_REQUIRED']);

function viewerQuoteKey(job) {
  if(job?.origin==='idle-cache')return null;
  const viewer=job?.userId||job?.commentContextRef?.viewer;
  if (!job?.room || (!viewer && (!job.name || job.name==='直播观众'))) return null;
  const {modelId,registration,mileage,provinceId,cityId}=job.input||{};
  if ([modelId,registration,mileage,provinceId,cityId].some(v=>v==null || v==='')) return null;
  return JSON.stringify([String(job.room),viewer?'id':'name',String(viewer||job.name),
    String(modelId),String(registration),Number(mileage),String(provinceId),String(cityId)]);
}
const {questionKey,sameSelection,discountFacts,asksToSell}=require('./app/live-comment-context');

function pauseUntilChanged(ms, signal) {
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once:true });
    if (signal.aborted) finish();
  });
}

class QuoteBoard {
  constructor({ quote, change = () => {}, completed = () => {}, priced = () => {}, quoteFailed = () => {}, superseded = () => {}, queueEvent = () => {}, prepareVoice = () => false, readCachedPhoto, restored = [], historyCardCount = DEFAULT_HISTORY_CARD_COUNT, log = () => {}, pause = pauseUntilChanged, holdMs = HOLD_MS, now = Date.now }) {
    Object.assign(this,{quote,change,completed,priced,quoteFailed,superseded,queueEvent,prepareVoice,readCachedPhoto,log,pause,holdMs,now});
    this.obsolete=new WeakSet();
    this.historyCardCount=validHistoryCardCount(historyCardCount)?Number(historyCardCount):DEFAULT_HISTORY_CARD_COUNT;
    this.historyCapacity=Math.max(MAX_HISTORY,this.historyCardCount+1,restored.length);
    // Display only. Restored cards must not enter admission, repeat detection, or speech.
    this.restored=restored.slice(0,this.historyCapacity);
    // An idle-cache animation may occupy a visible slot, but must never
    // evict a real price from the saved board. Only cards already shown
    // are eligible. Keep one extra default page in memory for resizing.
    this.viewerHistory=this.restored.filter(c=>c.origin!=='idle-cache');
    this.seen = new Set();
    this.pending = [];
    this.current = null;
    this.history = [];
    this.recentViewerQuotes = []; // Idle cards must not evict real-viewer repeat detection.
    this.staged = []; // Priced, in arrival order, but not yet featured.
    this.voiceHolds = new Map();
    this.speakingId = null;
    this.shownAt = null;
    this.presenting = false;
    this.displayWait = null;
    this.rev = 0;
    this.busy = false;
    this.blocked = null;
    this.lastCompletedAt = null;
    this.waitController = null;
  }

  snapshot() {
    // The waiting strip needs identities, not a full-size car photo for each
    // prepared card on every IPC snapshot.
    const waiting=this.staged.map(({id,eventId,room,userId,name,avatar})=>({id,eventId,room,userId,name,avatar}));
    return { rev:this.rev, pending:waiting.concat(this.pending).map(publicCard), current:publicCard(this.current), blocked:this.blocked,
      historyCardCount:this.historyCardCount, history:this.history.concat(this.restored).slice(0,this.historyCapacity).map(publicCard) };
  }

  publish() {
    this.rev++;
    this.change(this.snapshot());
  }

  canPresentIdle() {
    return !this.busy&&!this.blocked&&!this.current&&!this.pending.length&&!this.staged.length&&!this.presenting
      &&!this.voiceHolds.has(this.history[0]?.id)
      &&(this.shownAt===null||this.now()>=this.shownAt+this.holdMs);
  }

  presentIdle(card) {
    if(!this.canPresentIdle()||card?.origin!=='idle-cache'||!Number.isSafeInteger(card.id)||card.id>=0
      ||!Number.isFinite(card.low)||!Number.isFinite(card.high)||card.low<=0||card.high<card.low)return false;
    // Already priced locally: bypass admission, provider requests and real-viewer callbacks.
    this.stage(card);
    return true;
  }

  add(job) {
    return this.admit(job).ok;
  }

  admit(job) {
    if (!job) return {ok:false,code:'NO_JOB',reason:'没有报价任务'};
    const key = job.eventId || job.id;
    if (key != null) {
      if (this.seen.has(key)) return {ok:false,ignored:true,code:'DUPLICATE_EVENT',reason:'重复的直播消息，已跳过'};
      this.seen.add(key);
      if (this.seen.size > 4096) this.seen.delete(this.seen.values().next().value);
    }
    return this.#enqueue(job);
  }

  // There is still only one admission, provider request and card. Never
  // borrow a previous message from a display name: a fragment must have the
  // same live account AND topic; a full description must match the entire
  // quote key (including city, registration, mileage and model).
  amendWaiting(job,question) {
    if(!question)return null;
    const key=viewerQuoteKey(job),ref=question.ref;
    const hero=this.history[0];
    const waiting=[this.current,...this.pending,...this.staged];
    // The card may already be visible while its audio is still in the
    // engine queue. Once playback starts it is an ordinary follow-up.
    if(hero&&this.voiceHolds.has(hero.id)&&this.speakingId!==hero.id)waiting.push(hero);
    const target=waiting.find(card=>{
      if(!card||card.room!==question.room||card.origin==='idle-cache')return false;
      if(key&&viewerQuoteKey(card)===key)return true;
      const prior=card.commentContextRef;
      return question.linked&&ref?.viewer&&ref.viewer===prior?.viewer&&
        ref.generation===prior.generation&&ref.topic===prior.topic&&
        (!job||(job.userId===ref.viewer&&sameSelection(job,card)));
    });
    if(!target)return null;
    const old=target.conditionQuestion;
    if(old&&questionKey(old.text)===questionKey(question.text))return {repeat:true,id:target.id};
    const revised={...question};
    if(old?.purchase&&question.linked&&!question.comparison&&!/(?:我(?:要|想)?卖|能收)/u.test(question.text)&&!asksToSell(question.text))
      revised.purchase=true;
    // Keep the original id, price, queue position and board hold.
    if(this.voiceHolds.has(target.id)&&!this.prepareVoice({...target,conditionQuestion:revised},this.now(),true))
      return null;
    target.conditionQuestion=revised;
    return {id:target.id};
  }

  // When the viewer corrects their trim before the first price has played,
  // withdraw only that same viewer's unspoken selection. An already audible
  // answer finishes; its correction follows with no second salutation.
  #replaceTrim(job){
    const ref=job.commentContextRef,prev=job.reprice?.previousId;
    if(!ref?.viewer||!Number.isSafeInteger(prev)||prev>=job.id)return;
    const matches=old=>{
      const r=old?.commentContextRef;
      return old?.id===prev&&old.room===job.room&&old.origin!=='idle-cache'&&
        r?.viewer===ref.viewer&&r.topic===ref.topic&&r.generation===ref.generation&&
        old.input.modelId!==job.input.modelId;
    };
    let old,index=this.pending.findIndex(matches);
    if(index>=0)old=this.pending.splice(index,1)[0];
    else if(matches(this.current)){
      old=this.current;this.obsolete.add(old);index=0;
    }else{
      const i=this.staged.findIndex(matches);
      if(i>=0){
        old=this.staged.splice(i,1)[0];
        if(!i)this.displayWait?.abort();
      }else if(matches(this.history[0])&&this.voiceHolds.has(prev)){
        if(this.speakingId===prev){job.reprice.continuation=true;return;}
        old=this.history[0];
      }
    }
    if(!old)return;
    if(!job.avatar&&old.avatar)job.avatar=old.avatar;
    try{this.superseded(old);}catch(e){this.log(prev,'撤销旧配置通知异常：'+e.message);}
    this.releaseVoice(prev,old.room);
    return index>=0?index:0;
  }

  #enqueue(job) {
    const request=viewerQuoteKey(job);
    if(request && [this.current,...this.pending,...this.staged,...this.recentViewerQuotes].some(other=>viewerQuoteKey(other)===request))
      return {ok:false,ignored:true,code:'REPEAT_VIEWER_QUOTE',reason:'同一观众的相同报价已在队列或最近报价中'};
    const index=job.reprice?this.#replaceTrim(job):undefined;
    this.pending.splice(index??this.pending.length,0,job);
    this.publish();
    if (!this.busy && !this.blocked) void this.drain();
    return {ok:true};
  }

  resume() {
    if (this.busy || !this.blocked) return;
    this.blocked = null;
    this.publish();
    if (this.pending.length) void this.drain();
  }

  // Explicit operator action only. An upstream end screen, lost heartbeat
  // or a brief reconnect must not discard already accepted appraisals.
  cancelRoom(room) {
    if(!room)return 0;
    const keep=card=>card.room!==room;
    const old=[...this.pending,...this.staged,this.current].filter(card=>card?.room===room);
    for(const job of old)this.obsolete.add(job);
    if(this.current?.room===room)this.current=null;
    this.pending=this.pending.filter(keep);
    this.staged=this.staged.filter(keep);
    for(const [id,heldRoom] of this.voiceHolds)if(heldRoom===room){
      this.voiceHolds.delete(id);
      if(this.speakingId===id)this.speakingId=null;
    }
    if(!this.pending.length){
      this.blocked=null;
      this.waitController?.abort();
    }
    this.displayWait?.abort();
    // Preserve displayed cards and the provider's request interval.
    if(old.length)this.publish();
    if(this.staged.length)void this.present();
    return old.length;
  }

  setHoldMs(ms) {
    if (!Number.isInteger(ms) || ms < 0 || ms > 3600000) throw Error('报价间隔无效');
    this.holdMs = ms;
    this.waitController?.abort();
    this.displayWait?.abort();
  }

  savedCards(count=this.historyCardCount) {
    return this.viewerHistory.slice(0,Math.max(this.historyCapacity,count+1));
  }

  setHistoryCardCount(count) {
    if(!validHistoryCardCount(count))throw Error('小卡片数量无效');
    count=Number(count);
    if(count===this.historyCardCount)return;
    this.historyCardCount=count;
    // Reducing the visible count hides cards; it does not erase collected quotes.
    this.historyCapacity=Math.max(this.historyCapacity,count+1);
    const missing=this.historyCapacity-this.history.length-this.restored.length;
    if(missing>0){
      const shown=new Set([...this.history,...this.restored].map(c=>c.id));
      this.restored.push(...this.viewerHistory.filter(c=>!shown.has(c.id)).slice(0,missing));
    }
    this.publish();
  }

  async waitForNext() {
    while (this.pending.length && this.lastCompletedAt !== null) {
      const remaining = this.lastCompletedAt + this.holdMs - this.now();
      if (remaining <= 0) return;
      const controller = new AbortController();
      this.waitController = controller;
      try { await this.pause(remaining, controller.signal); }
      finally { if (this.waitController === controller) this.waitController = null; }
      // Only a setting change recalculates the deadline. Injected test pauses may
      // complete without advancing a wall clock, just like a completed timer.
      if (!controller.signal.aborted) return;
    }
  }

  setQueuedAvatar({room,id,eventId,avatar}) {
    const url=avatarUrl(avatar);
    if(!url)return false;
    const job=[this.current,...this.pending,...this.staged,...this.history].find(j=>j && j.id===id && j.room===room && j.eventId===eventId);
    if(!job || job.avatar)return false;
    job.avatar=url;this.publish();return true;
  }

  // The identity receipt can follow admission. Upgrade only the matching
  // temporary reference; neither nicknames nor a different room qualify.
  bindQuoteRef(id,eventId,receipt,ref) {
    const job=[this.current,...this.pending,...this.staged,...this.history].find(j=>
      j&&j.id===id&&j.eventId===eventId&&j.room===ref?.room);
    const prior=job?.commentContextRef;
    if(!prior||prior.viewer||job.userId||!ref?.viewer||!receipt||prior.generation!==ref.generation||
        prior.generation!==receipt.generation||prior.topic!==receipt.topic||receipt.room!==job.room)return false;
    job.commentContextRef=ref;
    return true;
  }

  voiceStarted(id) {
    if(this.voiceHolds.has(id)&&this.history[0]?.id===id)this.speakingId=id;
  }

  releaseVoice(id,room) {
    if (!this.voiceHolds.has(id) || this.voiceHolds.get(id)!==room) return;
    this.voiceHolds.delete(id);
    if(this.speakingId===id)this.speakingId=null;
    void this.present();
  }

  releaseAllVoices() {
    this.voiceHolds.clear();
    this.speakingId=null;
    void this.present();
  }

  stage(card) {
    this.staged.push(card);
    try {
      if (this.prepareVoice(card,this.now())) this.voiceHolds.set(card.id,card.room);
    } catch(e) { this.log(card.id,'语音未派发：'+e.message); }
    void this.present();
    if (this.staged.includes(card)) this.publish();
  }

  async present() {
    if (this.presenting) return;
    this.presenting=true;
    try {
      while (this.staged.length) {
        if (this.voiceHolds.has(this.history[0]?.id)) return;
        const remaining=this.shownAt===null?0:this.shownAt+this.holdMs-this.now();
        if (remaining>0) {
          const ctl=this.displayWait=new AbortController();
          try { await this.pause(remaining,ctl.signal); } finally { this.displayWait=null; }
          if (ctl.signal.aborted) continue;
        }
        const card=this.staged.shift();
        if(card.origin!=='idle-cache'){
          this.recentViewerQuotes=[card,...this.recentViewerQuotes].slice(0,MAX_HISTORY);
          this.viewerHistory.unshift(card);
          if(this.viewerHistory.length>Math.max(this.historyCapacity,2*MAX_HISTORY))this.viewerHistory.pop();
        }
        this.shownAt=this.now();
        this.history.unshift(card);
        if (this.history.length>this.historyCapacity) this.history.pop();
        this.restored=this.restored.slice(0,this.historyCapacity-this.history.length);
        this.publish(); // renderer gets the matching card before its play cue
        try { this.completed(card,this.savedCards(),this.voiceHolds.has(card.id)); }
        catch(e) { this.log(card.id,'已显示报价，完成回调出错：'+e.message); this.voiceHolds.delete(card.id); }
      }
    } finally { this.presenting=false; }
  }

  async drain() {
    this.busy = true;
    try {
      while (this.pending.length) {
        await this.waitForNext();
        if(!this.pending.length)break;
        const job = this.pending.shift();
        this.current = job;
        this.publish();
        let failureCode;
        try {
          const result = await this.quote(job.input,job.requiredModelYear?{requiredModelYear:job.requiredModelYear}:undefined);
          const price = result?.prices?.good;
          const priced = result?.ok && !result.historicalFallback && Number.isFinite(price?.low)
            && Number.isFinite(price?.high) && price.low > 0 && price.high >= price.low;
          // Pace successful quotes (including cache hits) and retain the
          // recovery interval for an account/provider block. A failed car
          // neither starts a new hold nor releases the card being spoken.
          if (priced || BLOCKING.has(result?.code)) this.lastCompletedAt = this.now();
          if(this.obsolete.has(job)){this.current=null;this.publish();continue;}
          if (BLOCKING.has(result?.code)) {
            this.blocked = result.code;
            this.current = null;
            this.pending.unshift(job);
            this.queueEvent({type:'blocked',code:result.code,waiting:this.pending.length});
            this.log(job.id, result.code);
            this.publish();
            break;
          }
          if (!priced) {
            failureCode=result?.code;
            throw Error(result?.code || '无有效报价');
          }
          this.current = null;
          const picture=boardPhoto(result.vehicle?.imageData || result.vehicle?.imageUrl,this.readCachedPhoto);
          const card={...job, car:result.providerModel?.name || job.car, low:price.low, high:price.high,...picture};
          this.stage(card);
          try { this.priced(card); } catch(e) { this.log(job.id,'估价已获取，通知回调异常：'+e.message); }
          this.queueEvent({type:'priced',id:job.id});
        } catch (e) {
          if(this.obsolete.has(job)){this.current=null;this.publish();continue;}
          // A provider catalogue miss can be retried once with a *different*
          // local model. Keep the event marked seen and reuse normal viewer
          // dedup, rate limiting and scheduling. Never stall the next car.
          let used=false;
          const retry=failureCode==='NO_MODEL'&&!job.recoveredModel?next=>{
            if(used||!next?.input?.modelId||next.input.modelId===job.input.modelId||
                next.id!==job.id||next.room!==job.room||next.eventId!==job.eventId||next.userId!==job.userId)
              return {ok:false,code:'NO_MODEL'};
            used=true;
            // Keep the exact object tracked by LiveModelRecovery's WeakMap.
            // A second miss is reported for this same viewer, without
            // re-identifying the model or playing a missing-details clip.
            if(job.avatar)next.avatar=job.avatar;
            next.recoveredModel=true;
            return this.#enqueue(next);
          }:null;
          try { this.quoteFailed(job,failureCode,retry); } catch {}
          this.log(job.id,e.message);
          this.current = null;
          this.publish();
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
// Main-process end of the two-phase contract. Only a listening renderer which
// opted into audio can hold a card. Releases are scoped to the original room/ID.
function boardVoiceLink(getBoard,send) {
  let activeRoom='',latest=0,through=0;
  // The provider can finish a long time after intake. The switch applies
  // to arrival, not to the time the result comes back.
  const eligible=(id,room)=>!!activeRoom&&activeRoom===room&&!(id>0&&id<=through);
  const setRoom=room=>{
    if(activeRoom===room)return;
    through=latest;
    activeRoom=room;getBoard()?.releaseAllVoices();
  };
  return {
    get latestCommentId(){return latest;},
    capture(id,room){
      if(Number.isSafeInteger(id))latest=Math.max(latest,id);
      return eligible(id,room);
    },
    eligible,
    reset:()=>setRoom(''),
    receive(p){
      if(p?.type==='room'&&typeof p.room==='string')setRoom(p.room);
      else if(p?.type==='release'&&Number.isSafeInteger(p.id)&&typeof p.room==='string')getBoard()?.releaseVoice(p.id,p.room);
    },
    prepare(card,issuedAt,revision=false){
      // A later correction may have replaced the input of an existing card.
      // Never read a stale value, expose the raw comment, or narrate defaults.
      const details=card.spokenDetails;
      const model=card.spokenModel?.id!=null&&card.spokenModel.id===card.input?.modelId?card.spokenModel:null;
      return eligible(card.id,card.room)&&send(revision?'reviseQuote':'quote',card.room,{
        id:card.id,name:card.name,series:card.seriesName,low:card.low,high:card.high,issuedAt,
        ...(['sell','collect','value','ask'].includes(card.quoteFocus)?{quoteFocus:card.quoteFocus}:{}),
        ...(card.spokenBrand?{spokenBrand:card.spokenBrand}:{}),
        ...(details?.year && String(card.input?.registration).startsWith(details.year+'-')?{year:details.year}:{}),
        ...(model?.modelYear?{modelYear:model.modelYear}:{}),
        ...(model?.label?{spokenSeries:model.label}:{}),
        ...(model?.spec?{spec:model.spec}:{}),
        ...(details?.mileage && details.mileage===card.input?.mileage?
          {mileage:details.mileage,...(details.approximate?{approximate:true}:{})}:{}),
        ...(card.assumedModel?{assumedModel:card.assumedModel}:{}),
        ...(card.commentContextRef?{ref:card.commentContextRef}:{}),
        ...(card.origin==='idle-cache'?{idle:true}:{}),
        ...(card.reprice?{reprice:{label:card.reprice.label,continuation:card.reprice.continuation,
          ...(card.reprice.seriesChange?{seriesChange:true}:{})}}:{}),
        ...(card.conditionQuestion?{supplement:{...card.conditionQuestion,
          facts:(card.reprice?'已改按'+card.reprice.label+'重新估价，旧价不再适用。':'')+
            (card.assumedModel?'口播说清按哪款估，别说成观众已确认。':'')+
            discountFacts(card,card.conditionQuestion.purchase)}}:card.recoveredModel?{recoveredModel:true}:{})
      });
    },
    feature(card,held){
      if(held&&!send('featured',card.room,{id:card.id}))getBoard()?.releaseVoice(card.id,card.room);
    }
  };
}
function attemptLiveMatch(parse,board,event,onAdmitted) {
  let result;
  try { result=parse(event); }
  catch(error) { return {ok:false,code:'PARSE_ERROR',reason:'解析异常：'+error.message}; }
  if(!result.ok)return result;
  const admission=board.admit(result.job);
  if(!admission.ok)return admission;
  onAdmitted?.(event);
  return {ok:true};
}
module.exports = { boardVoiceLink, makeParser, QuoteBoard, attemptLiveMatch };
