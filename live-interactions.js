'use strict';
// One display-only event channel. It never inserts comments, runs quotes or sends messages.
function createLiveInteractions({session,emit,welcome,follow}){
  let room='',seen=new Set();
  return event=>{
    const state=session();
    if(!state.active||!state.connected||!state.room||event?.room!==state.room)return false;
    const capture=state.process?.capture;
    if(capture&&(capture.room!==event.room||capture.phase!=='listening'))return false;
    if(room!==state.room){room=state.room;seen.clear()}
    if(!['comment','join','follow'].includes(event.type))return false;
    const name=String(event.name||'直播观众').trim(),text=String(event.text||'').trim();
    if(event.type==='comment'&&!text)return false;
    const id=event.eventId?event.type+':'+event.eventId:'';
    if(id&&seen.has(id))return false;
    if(id){seen.add(id);if(seen.size>500)seen.delete(seen.values().next().value)}
    const item={type:event.type,room,name,text,eventId:event.eventId||'',origin:event.origin||'live'};
    emit(item);
    if(event.type==='follow'&&item.origin==='live')follow?.(room,{name,viewer:event.userId||name,eventId:item.eventId});
    if(event.type==='join'&&item.origin==='live')welcome(room,{name,viewer:event.userId||name,eventId:item.eventId});
    return true;
  };
}
function cachedQuoteComment(card){
  if(card?.origin!=='idle-cache')return null;
  const year=String(card.input?.registration||'').match(/^\d{4}/)?.[0];
  return {type:'comment',room:card.room,name:card.name,eventId:card.eventId,origin:'idle-cache',
    text:[year?year+'年':'',card.car,card.input?.mileage+'万公里','帮忙看看价格'].filter(Boolean).join('，')};
}
module.exports={createLiveInteractions,cachedQuoteComment};
