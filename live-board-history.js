'use strict';
const fs=require('node:fs');
const {makeParser}=require('./live-parser'),{quoteCacheKey}=require('./guazi-service');
const {boardPhoto}=require('./vehicle-photos');
const KEY='live.board.completed.v1',MAX=5;
function valid(j){return !!j&&Number.isSafeInteger(j.id)&&j.id>0&&typeof j.car==='string'&&j.car.trim()&&j.input&&Number.isFinite(j.low)&&j.low>0&&Number.isFinite(j.high)&&j.high>=j.low}
function card(j){const {id,eventId,room,name,avatar,seriesName,car,low,high,photo}=j;
  return {id,eventId,room,name,avatar,seriesName,car,low,high,photo:j.photoCacheKey||photo,
    ...(j.assumedModel?{assumedModel:j.assumedModel}:{}),input:{registration:j.input.registration,mileage:j.input.mileage}}}
function save(store,rows){store.setSetting(KEY,rows.filter(valid).map(card))}
function tail(file){if(!file||!fs.existsSync(file))return [];
  const fd=fs.openSync(file,'r');try{const bytes=fs.fstatSync(fd).size,len=Math.min(bytes,2*1024*1024),b=Buffer.alloc(len);
    fs.readSync(fd,b,0,len,bytes-len);return b.toString().split('\n').flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}});
  }finally{fs.closeSync(fd)}}
// Pre-snapshot installations: only backfill quotes explicitly dispatched by the live board,
// never display arbitrary manual/test/cache entries as if a viewer asked for them.
function recover(store,file,limit=MAX){
  const events=tail(file).filter(x=>x.message?.startsWith('直播报价已送往播报调度 {')).reverse();if(!events.length)return [];
  const ids=new Set(),rows=[],comment=store.db.prepare('SELECT id,room,user_name AS name,avatar_url AS avatarUrl,comment_text AS text,received_at AS receivedAt FROM live_comments WHERE id=?');
  let day;const parse=makeParser(store.db,{today:()=>day});
  for(const event of events){if(rows.length===limit||ids.size>=limit)break;
    const id=Number(event.message.match(/"id":(\d+)/)?.[1]);if(!id||ids.has(id))continue;ids.add(id);
    const c=comment.get(id);if(!c||c.receivedAt>event.time)continue;day=new Date(c.receivedAt);
    const job=parse(c).job;if(!job)continue;
    const input=job.input,date=/^(\d{4})-(\d{1,2})$/.exec(input.registration);if(!date)continue;
    const oldKey=[input.provinceId,input.cityId,input.modelId,date[1]+'-'+Number(date[2]),Number(input.mileage)].join(':');
    const hits=[quoteCacheKey(input),oldKey].filter(Boolean).map(k=>store.getQuote(k)).filter(q=>q&&!q.historicalFallback&&q.fetchedAt>0&&q.fetchedAt<=event.time&&q.prices?.good);
    // Two providers with different prices are ambiguous; use a contemporaneous fresh result only.
    const fresh=hits.filter(q=>Math.abs(event.time-q.fetchedAt)<1000);
    const q=hits.length===1?hits[0]:fresh.length===1?fresh[0]:null;if(!q)continue;
    const j={...job,...q.prices.good,car:q.providerModel?.name||job.car,photo:q.vehicle?.imageData||q.vehicle?.imageUrl||'car-silhouette.svg'};
    if(valid(j))rows.push(card(j));
  }
  return rows;
}
function load(store,file,limit=MAX){
  const stored=store.getSetting(KEY,null);
  const rows=Array.isArray(stored)?stored.filter(valid):recover(store,file,limit);
  if(!Array.isArray(stored)&&rows.length)save(store,rows);
  // A cached quote may be displayed and saved before its admitted avatar
  // arrives. Rejoin only the exact stored comment, never a nickname.
  const late=store.db?.prepare('SELECT avatar_url AS avatar FROM live_comments WHERE id=? AND room=?');
  return rows.map(j=>{
    const url=!j.avatar&&j.room&&late?.get(j.id,j.room)?.avatar;
    return {...j,...(url?{avatar:url}:{}),...boardPhoto(j.photo,key=>store.getVehiclePhoto(key))};
  });
}
module.exports={load,save,recover};
