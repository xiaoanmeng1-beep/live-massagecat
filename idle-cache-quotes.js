'use strict';

// Deliberately has no quote-provider, account-pool, parser or network dependency.
// Cached facts stay together; generated identities never enter live_comments.
const {boardPhoto}=require('./vehicle-photos');
const {compatibleModel}=require('./app/provider-power');
const DEFAULTS=Object.freeze({enabled:true,idleSeconds:60,intervalSeconds:30});
const nicknameCharacters=Array.from('小大阿安乐木禾米豆果茶川山海云星雨风月日晨晚南北东西游林叶花草竹石田白青蓝红橙紫金玉明宁远初夏秋冬春暖晴雪飞平和新一七九子可文宇辰墨言心向念多圆方元景知松柏柳江河湖泉森朵鹿鱼舟光悦然');
const nicknameDigits=Array.from('0123456789');
function nickname(random=Math.random){
  const pick=items=>items[Math.min(items.length-1,Math.max(0,Math.floor(random()*items.length)))];
  // Independent characters, not preset phrases or real viewer identities.
  const length=pick([2,3,4,5]);
  return Array.from({length},()=>pick(random()<.3?nicknameDigits:nicknameCharacters)).join('');
}
function cacheInput(key){
  const provider=key.startsWith('guazi:dealer:')?'guazi':'che300';
  const parts=(provider==='guazi'?key.slice('guazi:dealer:'.length):key).split(':');
  if(parts.length!==5||!parts.slice(0,3).every(s=>/^\d+$/.test(s)))return null;
  const date=/^(\d{4})-(\d{1,2})$/.exec(parts[3]),mileage=Number(parts[4]);
  if(!date||+date[2]<1||+date[2]>12||!parts[4]||!Number.isFinite(mileage)||mileage<=0)return null;
  return {provider,input:{provinceId:parts[0],cityId:parts[1],modelId:parts[2],registration:parts[3],mileage}};
}
function createCachedCardReader(db,readPhoto,checkGuazi){
  const rows=db.prepare('SELECT cache_key,payload,fetched_at FROM quotes ORDER BY RANDOM()');
  const model=db.prepare(`SELECT m.name,s.name seriesName FROM models m
    JOIN series s ON s.category=m.category AND s.brand_id=m.brand_id AND s.id=m.series_id
    WHERE m.id=? LIMIT 1`);
  return ()=>{
    for(const row of rows.iterate()){
      try{
        const facts=cacheInput(row.cache_key);if(!facts)continue;
        const q=JSON.parse(row.payload),price=q?.prices?.good;
        if(q?.ok===false||q?.historicalFallback||!Number.isFinite(price?.low)||!Number.isFinite(price?.high)||price.low<=0||price.high<price.low)continue;
        const source=model.get(facts.input.modelId);
        if(facts.provider==='guazi'&&(checkGuazi?!checkGuazi(facts.input,q):
          q.providerModel&&!compatibleModel(source,q.providerModel)))continue;
        const car=q.providerModel?.name||source?.name||q.vehicle?.name;
        if(typeof car!=='string'||!car.trim())continue;
        const picture=boardPhoto(q.vehicle?.imageData||q.vehicle?.imageUrl,readPhoto);
        // A missing image stays a local silhouette, never a request to a provider.
        const photo=/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(picture.photo)?picture.photo:'car-silhouette.svg';
        return {...facts,car,seriesName:source?.seriesName||car,low:price.low,high:price.high,
          photo,cacheKey:row.cache_key,cachedAt:row.fetched_at};
      }catch{/* A malformed old cache row does not prevent trying the next row. */}
    }
    return null;
  };
}

class IdleCacheQuotes {
  constructor({board,readCache,settings=DEFAULTS,now=Date.now,random=Math.random,
    setTimer=setTimeout,clearTimer=clearTimeout,log=()=>{}}){
    Object.assign(this,{board,readCache,now,random,setTimer,clearTimer,log});
    this.settings={...DEFAULTS,...settings};this.room='';this.timer=null;this.sequence=0;
    this.lastCommentAt=0;this.lastQuoteAt=null;this.retryAt=0;
  }
  cancelTimer(){if(this.timer!==null)this.clearTimer(this.timer);this.timer=null;}
  setSession(room){
    room=String(room||'');if(room===this.room)return;
    this.cancelTimer();this.room=room;this.lastCommentAt=this.now();this.lastQuoteAt=null;this.retryAt=0;
    this.schedule();
  }
  comment(room){
    if(!this.room||String(room)!==this.room)return;
    this.lastCommentAt=this.now();this.retryAt=0;this.schedule();
  }
  configure(settings){
    const wasEnabled=this.settings.enabled;
    this.settings={...this.settings,...settings};
    // Time spent with the feature off does not count towards the first interval.
    if(!wasEnabled&&this.settings.enabled){this.lastCommentAt=this.now();this.lastQuoteAt=null;}
    this.retryAt=0;this.schedule();
  }
  due(){return Math.max(this.lastCommentAt+this.settings.idleSeconds*1000,
    this.lastQuoteAt===null?0:this.lastQuoteAt+this.settings.intervalSeconds*1000,this.retryAt);}
  schedule(){
    this.cancelTimer();if(!this.room||!this.settings.enabled)return;
    this.timer=this.setTimer(()=>{this.timer=null;this.tick();},Math.max(1,this.due()-this.now()));
    this.timer?.unref?.();
  }
  tick(){
    if(!this.room||!this.settings.enabled)return;
    if(this.now()<this.due()){this.schedule();return;}
    try{
      // Never queue fake work behind real viewers or a still-speaking main card.
      if(!this.board.canPresentIdle()){this.retryAt=this.now()+1000;return;}
      const cached=this.readCache();
      if(!cached){this.retryAt=this.now()+this.settings.intervalSeconds*1000;return;}
      const id=--this.sequence;
      const card={...cached,id,eventId:'idle-cache:'+id,room:this.room,name:nickname(this.random),
        avatar:'',origin:'idle-cache',synthetic:true};
      if(this.board.presentIdle(card)){
        this.lastQuoteAt=this.now();this.retryAt=0;
        this.log('空闲缓存自动报价',{id,car:card.car,name:card.name,cacheKey:card.cacheKey});
      }else this.retryAt=this.now()+1000;
    }catch(error){
      this.retryAt=this.now()+this.settings.intervalSeconds*1000;
      this.log('空闲缓存自动报价未完成',{message:error.message});
    }finally{this.schedule();}
  }
  stop(){this.setSession('');}
}
module.exports={DEFAULTS,nickname,cacheInput,createCachedCardReader,IdleCacheQuotes};
