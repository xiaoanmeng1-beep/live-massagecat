'use strict';
(function(root){
const Base=typeof module!=='undefined'&&module.exports?require('./voice-playback'):root.VoicePlayer;
const amount=typeof module!=='undefined'&&module.exports?require('./quote-amount'):root.QuoteAmount;
const segmenter=new Intl.Segmenter('zh',{granularity:'grapheme'});
function salutation(raw){
  const name=String(raw??'').trim();
  if(!name)return '老板';
  let first='',n=0;for(const {segment} of segmenter.segment(name)){first+=segment;if(++n===5)break}
  return first+'老板';
}
const reasonLabels=Object.freeze({MULTIPLE_CARS:'不止一辆车',DATE:'年份不清',AMBIGUOUS_SERIES:'多个可能车型',MODEL_CONFLICT:'车名与型号矛盾',NO_SERIES:'车系未识别',NO_TRIM:'配置不匹配',NO_YEAR_MATCH:'年份无对应车款'});
function rowsForReason(rows,code){return Object.hasOwn(reasonLabels,code)?rows.filter(row=>row.reason===code):[]}
const templates=['{车系}，{价格}。','这台{车系}，参考价{价格}。','{车系}这台，大概{价格}。','这辆{车系}，收车大概{价格}。','{车系}，我这边看到的是{价格}。'];
const WELCOME_INTERVAL_MS=60000,QUOTE_GRACE_MS=3000;
const quoteTimeout=Object.freeze({defaultSeconds:15,min:1,max:360});
function validQuoteSeconds(n){return Number.isInteger(n)&&n>=quoteTimeout.min&&n<=quoteTimeout.max}
function quoteSeconds(n){return validQuoteSeconds(n)?n:quoteTimeout.defaultSeconds}
class LivePlayer extends Base{
  constructor(opts){
    super(opts);this.synth=opts.synth;this.abort=opts.abort;this.ident=opts.ident||(()=>crypto.randomUUID());
    this.wakeIn=opts.wakeIn||((ms,fn)=>{const t=setTimeout(fn,ms);t.unref?.();return ()=>clearTimeout(t)});
    this.settings=opts.settings||(()=>({}));this.trace=opts.trace||(()=>{});this.slots=new Map();this.release=opts.release||(()=>{});this.featured=null;
    this.welcomeDue=null;this.idle=this.now();this.lastMissing=-Infinity;
  }
  mark(entry,stage,reason,terminal=false,reasonCode){
    if(entry?.quoteId==null||entry.terminal)return;
    if(terminal)entry.terminal=true;
    this.trace({stage,quoteId:entry.quoteId,elapsedMs:this.now()-entry.started,...(reason?{reason:String(reason)}:{}),...(reasonCode?{reasonCode}:{})});
  }
  settle(entry,stage,reason,reasonCode){
    if(!entry||this.slots.get(entry.quoteId)!==entry)return;
    this.mark(entry,stage,reason,true,reasonCode);
    entry.cancelTimeout?.();entry.cancelGrace?.();entry.bytes=null;
    this.slots.delete(entry.quoteId);
    this.release({id:entry.quoteId,room:entry.room});
  }
  playbackFinished(tag,err){
    if(!err&&(tag.scene==='intro'||tag.scene==='welcome'))this.trace({scene:tag.scene,stage:'播完'});
    if(tag.scene==='quote'){
      const s=tag.slot;
      if(!err&&!s.noTail&&this.slots.size===1&&this.rng()<1/3){
        const tails=this.library.scenes.quote.rows.filter(r=>r.role==='tail');
        if(tails.length)this.tail={row:this.choose('tail',tails),slot:s};
      }
      this.settle(s,err?'播放失败':'播完',err);
    }
    if(err)return;
    if(tag.scene==='missing'&&this.miss===tag.miss){
      if(tag.nameOnly)tag.miss.follow=true;else this.miss=null;
    }
  }
  choose(key,rows){
    if(!rows.length)return null;
    const ids=rows.map(r=>r.id),signature=JSON.stringify(ids);
    const state=this.rotation[key]??={};
    if(state.signature!==signature||!state.bag?.length){
      state.signature=signature;state.bag=ids.slice();
      for(let i=ids.length-1;i>0;i--){const j=Math.floor(this.rng()*(i+1));[state.bag[i],state.bag[j]]=[state.bag[j],state.bag[i]]}
      const n=ids.length-1;if(n&&state.bag[n]===state.last)[state.bag[0],state.bag[n]]=[state.bag[n],state.bag[0]];
    }
    state.last=state.bag.pop();return rows.find(r=>r.id===state.last);
  }
  kill(r,why='停止或离开房间',reasonCode){
    if(!r||r.dead)return;
    r.dead=true;r.bytes=null;
    if(r.pending)this.abort(r.key);
    this.settle(r,'取消',why,reasonCode);
  }
  stop(clear=true){
    if(this.current?.scene==='quote')this.settle(this.current.slot,'取消','当前报价播放已停止');
    if(clear){for(const s of this.slots.values())this.kill(s);this.featured=null;this.kill(this.miss);this.miss=null;this.tail=null;this.welcomeDue=null}
    this.idle=this.now();super.stop(clear);
  }
  armWelcome(){
    this.welcomeDue=this.auto&&this.room?this.now()+WELCOME_INTERVAL_MS:null;this.welcomeWaiting=false;
  }
  setAuto(on){super.setAuto(on);this.armWelcome()}
  live(room){if(this.room===room)return;this.stop();super.live(room);this.lastMissing=-Infinity;this.armWelcome()}
  update(state){
    this.library=state;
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
  async prepare(entry,scene){
    entry.pending=true;
    if(scene==='quote'){
      const remaining=entry.deadline-this.now();
      if(remaining<=0){this.expire(entry);return}
      entry.cancelTimeout=this.wakeIn(remaining,()=>this.expire(entry));
    }
    this.mark(entry,'开始合成');
    try{
      const b=await this.synth(entry.text,entry.key,scene,entry.deadline,entry.timeoutSeconds,entry.quoteId);
      if(entry.dead)return;
      if(scene==='quote'&&this.now()>=entry.deadline){this.expire(entry);return}
      if(!b?.length)throw Error('未返回音频');
      entry.bytes=b;this.mark(entry,'音频就绪');
    }catch(e){if(!entry.dead){this.settle(entry,'合成失败',e.message);this.report('已跳过本条播报：'+e.message)}}
    finally{entry.cancelTimeout?.();entry.pending=false;if(!entry.dead)this.drain()}
  }
  cue(scene,room,event={}){
    if(!this.auto||!room||room!==this.room||!this.library){
      if(scene==='quote')this.release({id:event.id,room});
      return;
    }
    const now=this.now();
    if(scene==='featured'){
      this.featured=event.id;
      const entry=this.slots.get(event.id);
      if(entry?.pending){
        const remaining=entry.started+QUOTE_GRACE_MS-now;
        if(remaining>0)entry.cancelGrace=this.wakeIn(remaining,()=>this.drain());
      }
      this.drain();return;
    }
    if(scene==='admitted'){if(event.viewer&&this.miss?.viewer===event.viewer){if(this.current?.miss===this.miss)this.stop(false);this.kill(this.miss);this.miss=null}return}
    if(!this.library.scenes[scene]){if(scene==='quote')this.release({id:event.id,room});return}
    if(scene==='missing'){
      if(now-this.lastMissing<60000||this.current||this.slots.has(this.featured))return;
      const clips=rowsForReason(this.library.scenes.missing.rows,event.code);
      if(!clips.length)return;
      this.kill(this.miss);
      const entry=this.miss={key:this.ident(),viewer:event.viewer,code:event.code,until:now+10000,
        custom:this.choose('missing-'+event.code,clips),text:salutation(event.name)+'，'};
      void this.prepare(entry,scene);return;
    }
    if(scene!=='quote'||event.id==null||this.slots.has(event.id))return;
    const spoken=amount.spoken(event.low,event.high);
    if(!spoken||!String(event.series||'').trim()){this.release({id:event.id,room});return}
    const overlap=this.slots.size>0;
    for(const s of this.slots.values())s.noTail=true;
    this.tail=null;
    const settings=this.settings(),timeoutSeconds=quoteSeconds(settings.quoteTimeoutSeconds);
    const options=settings.templates?.length?settings.templates:templates;
    const at=this.choose('q-tpl',options.map((text,i)=>({text,id:i})));
    const started=Number.isFinite(event.issuedAt)?Math.min(now,event.issuedAt):now;
    const entry={key:this.ident(),room,quoteId:event.id,started,timeoutSeconds,deadline:started+timeoutSeconds*1000,noTail:overlap,text:at.text.replaceAll('{车系}',()=>String(event.series)).replace(/\{价格\}(?:\s*万)?/gu,()=>spoken)};
    this.slots.set(event.id,entry);void this.prepare(entry,scene);
  }
  speak(row,tag){void this.start(row,{...tag,words:row.text})}
  drain(){
    if(!this.room||!this.auto||!this.library)return;
    const now=this.now(),visible=this.slots.get(this.featured),ready=visible?.bytes&&visible;
    if(this.welcomeDue===null)this.armWelcome();
    if(now>=this.welcomeDue&&!this.welcomeWaiting){
      this.welcomeWaiting=true;this.trace({scene:'welcome',stage:'定时已到，等待空闲'});
    }
    if(ready && ['missing','tail'].includes(this.current?.scene))this.stop(false);
    if(this.miss&&!this.miss.started&&this.miss.until<=now){this.kill(this.miss);this.miss=null}
    if(this.current)return;
    if(ready){
      this.kill(this.miss);this.miss=null;
      const bytes=ready.bytes;ready.bytes=null;
      this.speak({clip:ready.key,bytes,text:ready.text},{scene:'quote',slot:ready});return
    }
    if(visible?.pending && now-visible.started<QUOTE_GRACE_MS)return;
    if(this.tail){const t=this.tail;this.tail=null;this.speak(t.row,{scene:'tail',slot:t.slot});return}
    if(this.miss?.follow){const r=this.miss;r.follow=false;this.speak(r.custom,{scene:'missing',miss:r});return}
    if(this.welcomeDue!==null && now>=this.welcomeDue){
      this.armWelcome();const row=this.choose('welcome-stock',this.library.scenes.welcome.rows);
      if(row){this.trace({scene:'welcome',stage:'选中欢迎语'});this.speak(row,{scene:'welcome'});return}
      this.trace({scene:'welcome',stage:'没有欢迎语录音'});
    }
    if(now-this.idle<3000)return;
    if(this.miss?.bytes){const r=this.miss;r.started=true;this.lastMissing=now;const b=r.bytes;r.bytes=null;
      this.speak({clip:r.key,text:r.text,bytes:b},{scene:'missing',miss:r,nameOnly:true});return}
    if(this.miss?.pending)return;
    {
      const row=this.choose('intro-stock',this.library.scenes.intro.rows);
      if(row)this.speak(row,{scene:'intro'});
    }
  }
  tick(){for(const s of this.slots.values())if(s.pending&&this.now()>=s.deadline)this.expire(s);this.drain()}
}
const out={LivePlayer,salutation,reasonLabels,rowsForReason,templates,quoteTimeout,validQuoteSeconds,quoteSeconds};
if(typeof module!=='undefined'&&module.exports)module.exports=out;else root.LiveVoices=out;
})(globalThis);
