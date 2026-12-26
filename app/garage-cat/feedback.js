'use strict';
(function(root){
  // Time is the renderer's monotonic clock, in seconds. Only visual state is
  // retained. No audio, message bodies, viewer names, prices or photos here.
  function createFeedback(){
    let room='',checking=null,flash=null;
    const local=item=>!!room&&item?.room===room&&!item.synthetic&&item.origin!=='idle-cache';
    const realJob=item=>local(item)&&Number.isSafeInteger(item.id)&&item.id>0;
    const series=item=>String(item.seriesName||'').trim().slice(0,32);
    const scene=(action,label,t,duration,car='')=>({action,label,series:car,start:t,end:t+duration});
    function reset(){checking=flash=null;}
    function session(next){
      if(next!==room){reset();room=next;}
    }
    function update({checking:job,featured,card},t){
      // A queued job, a pre-generated voice and a staged price are not a
      // lookup or a displayed result. A failed/cancelled lookup ends here.
      if(!realJob(job))checking=null;
      else if(job.id!==checking?.id){
        checking={...scene('calculate','查价中',t,Infinity,series(job)),id:job.id};
        if(flash?.action!=='present')flash=null;
      }
      if(!featured)return;
      if(flash?.action==='present')flash=null;
      if(realJob(card)&&Number.isFinite(card.low)&&card.low>0&&Number.isFinite(card.high)&&card.high>=card.low)
        flash=scene('present','已出价',t,2.9,series(card));
    }
    function react(item,t,gesture){
      if(!local(item)||item.intent?.route==='repeat'||checking)return;
      if(flash&&t<flash.end&&flash.action==='present')return;
      if(item.type==='join'||item.type==='follow'){
        if(!flash||t>=flash.end)flash=scene(item.type==='join'?'wave':'love','',t,2.9);
        return;
      }
      if(!String(item.text||'').trim())return;
      const route=item.intent?.route;
      // A parsed question is a receipt, not evidence of a successful quote.
      const quote=route==='quote'||route==='merged';
      if(flash&&t<flash.end&&flash.action==='read'&&!quote)return;
      const next=quote?'read':gesture==='quote'?'think':gesture||'nod';
      if(next===flash?.action&&t-flash.start<1.1)return;
      const label=route==='merged'?'收到补充':quote?'收到询价':route==='reply'?'收到留言':'';
      flash=scene(next,label,t,2.9);
    }
    function at(t){
      if(flash&&t>=flash.end)flash=null;
      return flash||checking;
    }
    return {session,reset,update,react,at};
  }
  if(typeof module!=='undefined'&&module.exports)module.exports={createFeedback};
  else root.EstimateFeedback={createFeedback};
})(globalThis);
