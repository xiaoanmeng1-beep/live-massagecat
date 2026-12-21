'use strict';
(function(root){
const WINDOW_MS=120000;

function ownerOf(event){
  const account=String(event.userId||event.intent?.ref?.viewer||'').trim();
  if(account&&account!=='0')return 'id:'+account;
  // The five-character spoken form is not an identity. Keep emoji and the
  // complete display name here, and never use this fallback for AI context.
  const name=String(event.name||'').trim();
  return name&&name!=='直播观众'?'name:'+name:'';
}
function questionOf(text){
  // Ignore terminal punctuation, not a decimal point, trim, price or condition.
  return String(text||'').normalize('NFKC').trim().replace(/\s+/gu,' ')
    .replace(/[?!。！？，,、.\s]+$/u,'').toLowerCase();
}
function keyOf(item){return JSON.stringify([item.owner,item.question])}

// Lives in the player, beside the actual output device. A returned AI answer,
// an on-screen card, and even the start of a clip are NOT playback receipts.
class LiveReplyGuard{
  static matchKey(event,text=event.text){
    const owner=ownerOf(event),question=questionOf(text);
    return owner&&question?keyOf({owner,question}):null;
  }
  constructor(clock=Date.now){
    this.clock=clock;
    this.active=new Map();this.receipts=new Map();this.quietUntil=new Map();
  }
  reset(){this.active.clear();this.receipts.clear();this.quietUntil.clear()}
  name(id){return this.active.get(id)?.name}
  prune(){
    const now=this.clock();
    for(const [k,r] of this.receipts)if(now>=r.until)this.receipts.delete(k);
    for(const [k,until] of this.quietUntil)if(now>=until)this.quietUntil.delete(k);
  }
  identify(id,userId){
    const account=String(userId||'').trim();
    if(!account||account==='0')return;
    const item=this.active.get(id);
    if(item?.owner.startsWith('name:'))item.owner='id:'+account;
    for(const [k,r] of this.receipts){
      if(r.id!==id||!r.owner.startsWith('name:'))continue;
      this.receipts.delete(k);r.owner='id:'+account;
      this.receipts.set(keyOf(r),r);break;
    }
  }
  revise(event){
    // A revised price has one card ID, but only its last question is answered.
    // Keep the initial question for a plain-price fallback.
    const item=this.active.get(event.intent?.mergedInto);
    if(item?.kind!=='quote'||item.owner!==ownerOf(event))return;
    item.amendment={id:event.id,owner:item.owner,question:questionOf(event.text)};
  }
  begin(event,kind='reply'){
    const {id}=event,owner=ownerOf(event),question=questionOf(event.text);
    if(!Number.isSafeInteger(id)||id<=0||!owner||!question)return;
    return this.claim({id,owner,question,kind,name:event.name});
  }
  claim(item,clarification=false){
    this.prune();
    const {id,owner,question,kind}=item;
    // The board owns vehicle admission and de-duplication. Never block an
    // actual price. Only check for repeats once the board has ruled it out.
    if(kind==='quote'){this.active.set(id,item);return}
    if(kind==='reply'&&this.quietUntil.has(owner))return 'quiet';
    for(const old of this.active.values()){
      // Other in-flight lookups haven't committed to a spoken answer yet.
      if(clarification&&old.kind==='quote')continue;
      if(old.owner===owner&&old.question===question)return 'duplicate';
    }
    const prior=this.receipts.get(keyOf(item));
    if(prior){
      if(this.quietUntil.has(owner))return 'quiet';
      if(prior.warned){
        this.quietUntil.set(owner,this.clock()+WINDOW_MS);
        return 'quiet';
      }
      item.kind='warning';
      this.active.set(id,item);
      return 'warn';
    }
    if(kind!=='repeat')this.active.set(id,item);
  }
  noPrice(id,clarification=false){
    const item=this.active.get(id);
    if(!item||item.kind!=='quote')return;
    this.active.delete(id);
    return this.claim({...item,kind:clarification?'reply':'repeat'},clarification);
  }
  muted(id){
    const item=this.active.get(id);
    return !!item&&['reply','warning'].includes(item.kind)&&this.clock()<this.quietUntil.get(item.owner);
  }
  finish(id,played,answerId=id){
    const item=this.active.get(id);
    if(!item)return;
    this.active.delete(id);
    const turn=answerId===id?item:item.amendment;
    if(!played||turn?.id!==answerId||!turn.question)return;
    this.receipts.set(keyOf(turn),{id:answerId,owner:turn.owner,question:turn.question,
      warned:item.kind==='warning',until:this.clock()+WINDOW_MS});
  }
}
if(typeof module!=='undefined'&&module.exports)module.exports=LiveReplyGuard;
else root.LiveReplyGuard=LiveReplyGuard;
})(globalThis);
