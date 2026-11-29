'use strict';

// Availability changes can arrive in the middle of drain(), or during login
// restoration. Coalesce them until the current turn ends. Keep only one wake-up.
function quoteAvailability({getBoard,getPool,getAccounts,expire,now=Date.now,
  defer=setImmediate,later=setTimeout,clear=clearTimeout}){
  let queued=false,closed=false,timer=null;
  function changed(){
    if(queued||closed)return;
    queued=true;defer(()=>{
      queued=false;if(closed)return;
      if(timer!==null)clear(timer);timer=null;
      const pool=getPool();if(!pool)return;
      const t=now();
      for(const a of getAccounts())if(a.cooldownUntil && a.cooldownUntil<=t)expire(a);
      const board=getBoard();
      if(board?.blocked && !board.busy && pool.ready().length)board.resume();
      // Include the provider's own deadline as well as individual deadlines:
      // one becoming usable must not wait until the longest hold expires.
      const until=Math.min(...[...Object.values(pool.holds),...getAccounts().map(a=>a.cooldownUntil)].filter(n=>n>t));
      if(Number.isFinite(until)){
        timer=later(changed,Math.min(until-t,2147483647));timer?.unref?.();
      }
    });
  }
  return {changed,close(){closed=true;if(timer!==null)clear(timer);timer=null;}};
}
module.exports={quoteAvailability};
