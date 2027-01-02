// Read the sender bound to one admitted chat row. Never search a roster by name.
// Self-contained because the collector serializes this function into the page.
export function readBoundViewer(element, name, body, avatarGrant = false, rowId = '') {
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  function decimal(value) {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return '';
    if (value && typeof value === 'object' && Number.isInteger(value.low) && Number.isInteger(value.high))
      value = (BigInt(value.high >>> 0) << 32n) | BigInt(value.low >>> 0);
    if (!['string', 'number', 'bigint'].includes(typeof value)) return '';
    const s = String(value);
    return /^[1-9]\d*$/.test(s) && BigInt(s) <= 9223372036854775807n ? s : '';
  }
  const hits = new Map(), messageIds = new Set(), wireOnlySources = new Set();
  function inspect(props) {
    const queue = [props], seen = new Set();
    for (let i = 0; i < Math.min(queue.length, 24); i++) {
      const m = queue[i];
      if (!m || typeof m !== 'object' || Array.isArray(m) || seen.has(m)) continue;
      seen.add(m);
      const user = m.user || m.User, content = m.content ?? m.Content;
      if (user && typeof content === 'string' && clean(content) === body && clean(user.nickname || user.nickName || user.NickName) === name) {
        const rawUid = decimal(user.id_str) || decimal(user.idStr) || decimal(user.id) || decimal(user.Id) || decimal(user.uid)
          || decimal(user.uid_str) || decimal(user.uidStr);
        const recipientUid = rawUid==='111111'?'':rawUid;
        const sec = user.sec_uid || user.secUid || user.SecUid;
        const recipientSecUid = typeof sec === 'string' && /^MS4w[\w-]+$/.test(sec) ? sec : '';
        const wireId = decimal(m.msg_id_str) || decimal(m.msgIdStr) || decimal(m.common?.msg_id_str) || decimal(m.common?.msgIdStr) || decimal(m.common?.msg_id) || decimal(m.common?.msgId) || decimal(m.msg_id) || decimal(m.msgId);
        if (rowId && wireId && rowId !== wireId) continue;
        if (wireId) messageIds.add(wireId);
        if (recipientUid || recipientSecUid) {
          const key=recipientUid+':'+recipientSecUid;
          // The same message can be bound to the text span and the enclosing
          // row. A later, smaller user object must not erase the full one.
          if(!hits.has(key))hits.set(key,{recipientUid,recipientSecUid,sources:new Set()});
          if(avatarGrant)hits.get(key).sources.add(user);
        } else if(avatarGrant && wireId)wireOnlySources.add(user);
      }
      for (const k of ['message', 'msg', 'payload', 'data', 'item', 'chatMessage', 'messageData', 'messageItem']) if (m[k]) queue.push(m[k]);
    }
  }
  try {
    const candidates = [element];
    if (element?.tagName && element.querySelectorAll)
      candidates.push(...Array.from(element.querySelectorAll('span')).filter(el => {
        const text=clean(el.innerText);
        // Long messages may be split across spans. This only locates the
        // binding: inspect() still requires the full body AND sender.
        return text && body.includes(text);
      }).slice(0, 48));
    for (const el of candidates) {
      if (!el) continue;
      const keys = Object.keys(el);
      inspect(el[keys.find(k => k.startsWith('__reactProps$'))]);
      let fiber = el[keys.find(k => k.startsWith('__reactFiber$'))];
      for (let i = 0; fiber && i < 10; i++, fiber = fiber.return) {
        if (i && fiber.stateNode === element.parentElement) break;
        inspect(fiber.memoizedProps);
      }
    }
  } catch {} // A missing identity must not break quote admission.
  if (messageIds.size > 1) return null;
  const wireId=messageIds.values().next().value;
  let resolved=hits.values().next().value;
  if(hits.size>1){
    // The same sender can have both a compact and a full binding. An exact
    // primary UID already identifies them even before avatar admission.
    const all=[...hits.values()];
    if(!resolved.recipientUid ||
       !all.every(h=>h.recipientUid===resolved.recipientUid) ||
       new Set(all.map(h=>h.recipientSecUid).filter(Boolean)).size>1)return null;
    resolved={...resolved,recipientSecUid:all.find(h=>h.recipientSecUid)?.recipientSecUid||'',
      sources:new Set(all.flatMap(h=>[...h.sources]))};
  }
  // Even if the page rounded the account number, a unique bound message ID
  // can supply its own image. Never promote a rounded UID to an identity.
  if(!resolved){
    if(!wireId)return null;
    resolved={sources:wireOnlySources};
  }
  const {sources,...result}=resolved;
  if (wireId) result.wireId=wireId;
  if (!avatarGrant) return result;
  // Only inspect the exact sender already resolved on this admitted row.
  // Never serialize the user object or inspect a surrounding list's images.
  for(const user of sources)for (const key of ['avatarThumb','avatar_thumb','AvatarThumb','avatarMedium','avatar_medium','AvatarMedium','avatarLarge','avatar_large','AvatarLarge','avatarUrl','avatar_url','avatarThumbUrl','avatar_thumb_url','avatar']) {
    try {
      const image=user[key], list=typeof image==='string'?[image]:Array.isArray(image)?image:
        image?.urlList??image?.url_list??image?.urlListList??[image?.url];
      if (!Array.isArray(list)) continue;
      for(const raw of list.slice(0,4)) {
        if(typeof raw!=='string'||raw.length>4096)continue;
        try {
          const u=new URL(raw.startsWith('//')?'https:'+raw:raw);
          if(u.protocol==='https:' && !u.username && !u.password && /(?:^|\.)(?:douyinpic\.com|byteimg\.com|douyinstatic\.com)$/.test(u.hostname)){
            result.avatar=u.href;return result;
          }
        } catch {}
      }
    } catch {} // A missing image must not discard the viewer's identity.
  }
  return result;
}

// Identity for an incoming comment, independently of quote admission. Match
// only its bound row or exact wire message ID; never search by display name.
export function commentViewerIdentity(row,frames){
  if(!row||row.ambiguous)return null;
  const wireId=row.wireId||(row.key?.startsWith('id:')?row.key.slice(3):'');
  const frame=wireId?frames?.get(wireId):null;
  const bound=row.recipientUid||row.recipientSecUid?row:null;
  const clean=value=>String(value||'').replace(/\s+/gu,' ').trim();
  const wire=frame&&clean(frame.name)+'：'+clean(frame.text)===row.line?frame:null;
  if(bound?.recipientUid&&wire?.recipientUid&&bound.recipientUid!==wire.recipientUid)return null;
  if(bound?.recipientSecUid&&wire?.recipientSecUid&&bound.recipientSecUid!==wire.recipientSecUid)return null;
  const uid=bound?.recipientUid||wire?.recipientUid;
  const sec=bound?.recipientSecUid||wire?.recipientSecUid;
  const recipientUid=typeof uid==='string'&&uid!=='111111'&&/^[1-9]\d*$/.test(uid)?uid:'';
  const recipientSecUid=typeof sec==='string'&&/^MS4w[\w-]+$/.test(sec)?sec:'';
  if(!recipientUid&&!recipientSecUid)return null;
  return {userId:recipientUid?'uid:'+recipientUid:'sec:'+recipientSecUid,
    identitySource:bound?'bound-chat-row':'wire-message-id'};
}

// A message may precede its sender by one collection. Send the comment
// immediately. On the next poll resolve ONLY its exact message identifier,
// before publishing newer comments. This never creates another comment.
const messageKey=row=>row.wireId||(row.key?.startsWith('id:')?row.key.slice(3):'');
export class LateCommentIdentities {
  constructor(){this.waiting=[];}
  reset(){this.waiting=[];}
  track(room,eventId,row){
    const key=messageKey(row);
    if(!key||row.ambiguous||row.recipientUid||row.recipientSecUid)return false;
    this.waiting.push({room,eventId,key,line:row.line});
    return true;
  }
  resolve(room,rows,frames){
    const pending=this.waiting;
    this.reset();
    if(!pending.length)return [];
    const current=new Map();
    for(const row of rows){
      const key=messageKey(row);
      if(key)current.set(key,current.has(key)?null:row);
    }
    const results=[];
    for(const ticket of pending){
      if(room!==ticket.room)continue;
      const {eventId,key,line}=ticket;
      // If it scrolled away, a wire frame remains admissible by exact
      // message ID and full text. A conflicting or duplicated row is not.
      const row=current.has(key)?current.get(key):{wireId:key,line};
      const hit=row?.line===line&&commentViewerIdentity(row,frames);
      results.push({type:'comment-identity',eventId,room,...(hit||{})});
    }
    return results;
  }
}

export class RoomViewerIdentities {
  constructor() { this.pending = new Map(); }
  reset() { this.pending.clear(); }
  request(grants, now = Date.now()) {
    for (const grant of grants) this.pending.set(grant.eventId, grant);
    return [...this.pending.values()];
  }
  resolve(rows, frames, now = Date.now()) {
    const results = [];
    for (const [eventId, grant] of this.pending) {
      if (now - grant.at >= 5000) {
        results.push({type:'queued-viewer-identity',room:grant.room,id:grant.id,eventId,errorCode:'IDENTITY_NOT_OBSERVED'});
        this.pending.delete(eventId);continue;
      }
      const matches = rows.filter(row => row.key === grant.key && row.line === grant.line);
      if (grant.ambiguous || matches.length !== 1 || matches[0].ambiguous) continue;
      const row = matches[0];
      const wireId = row.wireId || (row.key.startsWith('id:') ? row.key.slice(3) : '');
      const frame = wireId ? frames.get(wireId) : null;
      // No nickname/text-only fallback for DM addressing: require a bound row
      // identity or the exact wire message id, with its body still matching.
      const bound = row.recipientUid || row.recipientSecUid ? row : null;
      const wire = frame && frame.name + '：' + frame.text === grant.line ? frame : null;
      if (bound?.recipientUid && wire?.recipientUid && bound.recipientUid !== wire.recipientUid) continue;
      if (bound?.recipientSecUid && wire?.recipientSecUid && bound.recipientSecUid !== wire.recipientSecUid) continue;
      const hit = bound || wire;
      if (!hit || (!hit.recipientUid && !hit.recipientSecUid)) continue;
      results.push({type:'queued-viewer-identity', room:grant.room, id:grant.id, eventId,
        recipientUid:hit.recipientUid || '', recipientSecUid:hit.recipientSecUid || '',
        identitySource:bound ? 'bound-chat-row' : 'wire-message-id'});
      this.pending.delete(eventId);
    }
    return results;
  }
}
