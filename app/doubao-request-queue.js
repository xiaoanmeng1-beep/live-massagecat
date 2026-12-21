'use strict';

// One active request plus the newest two waiting requests. Replaced entries
// settle immediately and are never retried or persisted for later playback.
class DoubaoRequestQueue {
  constructor(run,canRun=()=>true) {
    this.run=run;this.canRun=canRun;this.pending=[];this.running=false;this.closed=false;
    this.replaced=0;this.idleWaiters=[];
  }
  snapshot(){return {running:this.running,pending:this.pending.length,limit:2,replaced:this.replaced};}
  discard(predicate,code){
    this.pending=this.pending.filter(item=>{
      if(!predicate(item.input))return true;
      item.resolve({ok:false,code,ignored:true,attempted:false});return false;
    });
  }
  submit(input){
    if(this.closed)return Promise.resolve({ok:false,code:'QUEUE_CLOSED',ignored:true,attempted:false});
    return new Promise(resolve=>{
      this.pending.push({input,resolve});
      // Dispatch an independent question first: two follow-ups may both be
      // waiting for playback receipts even though the sender itself is idle.
      this.pump();
      if(this.pending.length>2){
        this.replaced++;
        this.pending.shift().resolve({ok:false,code:'QUEUE_REPLACED',ignored:true,attempted:false});
      }
    });
  }
  async pump(){
    if(this.running||this.closed||!this.pending.length)return;
    this.running=true;
    try{
      while(this.pending.length&&!this.closed){
        const index=this.pending.findIndex(item=>this.canRun(item.input));
        if(index<0)break;
        const [item]=this.pending.splice(index,1);
        try{item.resolve(await this.run(item.input));}
        catch(e){item.resolve({ok:false,code:String(e.message||e),attempted:false});}
      }
    }finally{
      this.running=false;
      for(const resolve of this.idleWaiters.splice(0))resolve();
    }
  }
  stop(){
    this.closed=true;
    for(const item of this.pending.splice(0))item.resolve({ok:false,code:'QUEUE_CLOSED',ignored:true,attempted:false});
    return this.running?new Promise(resolve=>this.idleWaiters.push(resolve)):Promise.resolve();
  }
}
if(typeof module!=='undefined'&&module.exports)module.exports={DoubaoRequestQueue};
else globalThis.DoubaoRequestQueue=DoubaoRequestQueue;
