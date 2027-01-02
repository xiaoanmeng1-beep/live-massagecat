// Own one read-only native subscription per room. The bridge, not the desktop
// renderer, holds sender data until an admission arrives for that event ID.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import browser from './bridge-browser.cjs';
import {publicAvatar} from './douyin-chat-avatars.mjs';

export function collectorFile(platform=process.platform,arch=process.arch) {
  return fileURLToPath(new URL('./app/douyin-live/'+platform+'-'+arch+'/collector'+
    (platform==='win32'?'.exe':''),import.meta.url));
}

export function openDirect(room, receive, spawnChild=spawn, session='') {
  if(!browser.isRoomId(room))throw Error('无效房间');
  if(typeof session!=='string'||session.length>16384||/[^\x20-\x7e]/.test(session))throw Error('采集会话不可用');
  const env={...process.env};
  delete env.DOUYIN_COOKIE;
  const args=session?[room,'--account-stdin']:[room];
  const child=spawnChild(collectorFile(),args,{windowsHide:true,env,stdio:['pipe','pipe','ignore']});
  let stopped=false;
  const fail=()=>{if(!stopped)receive({kind:'failed',room});};
  child.once('error',fail);
  child.once('close',fail);
  child.stdin.on('error',()=>{}); // Can close before the parent's stop on Windows.
  // Keep credentials out of argv, inherited environments and bridge events.
  if(session)child.stdin.write(session+'\n',err=>{if(err)fail();});
  child.stdout.on('error',fail);
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  lines.on('error',fail);
  lines.on('line',line=>{
    if(stopped||line.length>32768)return;
    let msg;
    try {msg=JSON.parse(line);}catch{return;}
    if(msg?.room===room)receive(msg);
  });
  return ()=>{
    if(stopped)return;
    stopped=true;
    lines.close();
    child.stdin.end();
    if(child.exitCode===null && !child.killed)child.kill();
  };
}

const decimal=value=>typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value)?value:'';
const clean=value=>typeof value==='string'?value.replace(/\s+/gu,' ').trim():'';

// Keep the existing local event contract. In particular, never infer a gift
// or a follow from a chat message whose text happens to say "送出" or "关注".
export function directEvent(row,mapGift) {
  const {room,type}=row;
  const name=clean(row.name);
  if(!name || name.length>128)return null;
  const event={type,room,name};
  if(type==='comment'){
    const text=clean(row.text);
    if(!text||text.length>4096)return null;
    const recipientUid=row.uid==='111111'?'':decimal(row.uid);
    const recipientSecUid=typeof row.secUid==='string'&&/^MS4w[\w-]{1,256}$/.test(row.secUid)?row.secUid:'';
    const userId=recipientUid?'uid:'+recipientUid:recipientSecUid?'sec:'+recipientSecUid:'';
    event.eventId=randomUUID();
    event.text=text;
    if(userId)Object.assign(event,{userId,identitySource:'wire-message-id'});
    const avatar=row.uid==='111111'&&!recipientSecUid?'':publicAvatar(row.avatar);
    return {event,ticket:{direct:true,recipientUid,recipientSecUid,avatar}};
  }
  if(type==='gift'){
    const raw=clean(row.gift);
    if(!raw || raw.length>128)return null;
    return {event:{...event,raw,gift:mapGift(raw),count:Number.isSafeInteger(row.count)&&row.count>0?row.count:1}};
  }
  return type==='join'||type==='follow'?{event}:null;
}

export function deliverDirectTicket(ticket,send) {
  const {room,eventId,id,avatar,recipientUid,recipientSecUid}=ticket;
  if(recipientUid || recipientSecUid)send({type:'queued-viewer-identity',room,eventId,id,
    recipientUid,recipientSecUid,identitySource:'wire-message-id'});
  send({type:'queued-avatar-result',room,eventId,id,...(avatar?{avatar}:{reason:'no-avatar'})});
}

// A confirmed offline room is not a broken connection. Only transport failures
// can hand over to the existing page reader. On disconnect cancel EVERY
// scheduled attempt and invalidate callbacks, even if the next room is the same.
export function listenRoom(room,{report,onEvent,onBrowser,open=(r,cb,key)=>openDirect(r,cb,spawn,key),clock=globalThis,
    now=Date.now,browserOnly=false,directOnly=false,session='',onSessionFailure=()=>{}}) {
  if(!browser.isRoomId(room))throw Error('无效房间');
  let cancel, timer, epoch=0, closed=false, retries=0, wasLive=false, offline=false, anchor='';
  const seen=new Set(), joined=now();
  function stopAttempt(){
    ++epoch;clock.clearTimeout(timer);
    const stop=cancel;cancel=null;stop?.();
  }
  function stop(){
    if(closed)return;
    closed=true;session='';stopAttempt();
  }
  // Replace the reader, not the room: keep message de-duplication, pending
  // avatar receipts, and the app's quote / playback queues intact.
  stop.setSession=next=>{
    if(closed||browserOnly||session===next)return;
    session=next;retries=0;offline=false;attempt();
  };
  function fallback(){
    stopAttempt();
    report('opening','browser');
    cancel=onBrowser();
  }
  function attempt(){
    if(closed)return;
    stopAttempt();
    const token=epoch;
    const signed=!!session,access=signed?'account':'guest';
    if(!offline)report('opening','direct','',access);
    let rid='',readyAt=0;
    function later(fn,delay){
      clock.clearTimeout(timer);
      timer=clock.setTimeout(fn,delay);
      timer.unref?.();
    }
    function fail(){
      if(closed || epoch!==token)return;
      stopAttempt();
      if(signed){
        // A transport failure does NOT establish login expiry. Try a public
        // connection before considering a browser; the app verifies separately.
        session='';retries=0;offline=false;
        later(attempt,0);onSessionFailure();return;
      }
      if(offline && retries++===0){
        // A single failed offline poll is not proof that the direct reader
        // is unavailable. Allow a second probe before switching transports.
        report('opening','direct','','guest');
        later(attempt,30000);
      }else if(directOnly || (wasLive && retries++===0)){
        report('opening','direct','','guest');later(attempt,2000);
      }else fallback();
    }
    function receive(msg){
      if(closed||epoch!==token||msg?.room!==room)return;
      if(msg.kind==='failed')return fail();
      if(msg.kind==='not-found'){
        stopAttempt();report('not-found','direct','',access);return;
      }
      if(msg.kind==='offline'||msg.kind==='ended'){
        if(msg.kind==='ended'&&msg.roomId!==rid)return;
        stopAttempt();offline=true;retries=0;
        anchor=clean(msg.anchor).slice(0,64)||anchor;
        report(wasLive?'ended':'offline','direct',anchor,access);
        later(attempt,30000);return;
      }
      if(msg.kind==='ready'&&!rid){
        if(signed!==(msg.account===true))return fail();
        rid=decimal(msg.roomId);
        if(!rid)return fail();
        readyAt=now();wasLive=true;offline=false;
        anchor=clean(msg.anchor).slice(0,64);
        report('listening','direct',anchor,access);
      }
      if(!rid||msg.roomId!==rid||!['ready','beat','event'].includes(msg.kind))return;
      // All room traffic (including stats), NOT just comments, proves life.
      // A completely quiet socket is re-checked directly, not handed to Chrome.
      if(now()-readyAt>30000)retries=0;
      if(msg.kind!=='event')later(attempt,75000);
      if(msg.kind!=='event')return;
      const ts=Number(msg.created)||0;
      if(ts>0 && (ts<1e12?ts*1000+999:ts)<joined)return;
      const msgId=decimal(msg.msgId);
      if(msgId){
        const key=rid+':'+msgId;
        if(seen.has(key))return;
        seen.add(key);
        if(seen.size>4096)seen.delete(seen.values().next().value);
      }
      onEvent(msg);
    }
    later(fail,16000);
    try {
      const close=open(room,receive,session);
      if(!closed&&epoch===token)cancel=close;
      else close?.();
    }catch{fail();}
  }
  if(browserOnly)fallback();else attempt();
  return stop;
}
