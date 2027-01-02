#!/usr/bin/env node
// 优先直连，只在连接失败时改用原有网页采集。两条路径共用入队回执。
// node douyin-bridge-service.mjs [抖音号、房间号或链接] [WS端口]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import browserLauncher from './bridge-browser.cjs';
const {spawnPrivateBrowser,normalizeRoom,roomFromPage}=browserLauncher;
export {roomFromPage};
import {listenRoom,directEvent,deliverDirectTicket} from './douyin-direct.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startWSServer } from './bridge-ws.mjs';
import { RoomChatAvatars,roomWireTap } from './douyin-chat-avatars.mjs';
import { readBoundViewer,RoomViewerIdentities,commentViewerIdentity,LateCommentIdentities } from './douyin-viewer-identity.mjs';
import { randomUUID } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_DATA_DIR = process.env.DOUYIN_BRIDGE_DATA_DIR || __dirname;
fs.mkdirSync(BRIDGE_DATA_DIR, { recursive: true });
const ROOM_FILE = path.join(BRIDGE_DATA_DIR, '.bridge-room');


// —— 纯解析函数（供测试） ——

// Shared with the serialized DOM collector. Only bare event rows, never a comment body.
function joinName(line) {
  if (/[：:]/.test(line)) return '';
  const old=line.match(/^(.{1,20}?)\s*来了$/u);
  if(old)return old[1].trim();
  const m=line.match(/^(?:欢迎\s*)?(.{1,24}?)\s*进入(?:了)?直播间$/u);
  const name=m?.[1].trim();
  return !name || /^(?:欢迎|点击|点此|点击头像|立即|扫码|请|去)$/.test(name) ? '' : name;
}
export function parseChatLine(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  // Identify notices from their prefix/sender, not words inside a viewer's comment.
  if (/^(?:欢迎来到直播间|严禁|未成年人|网络诈骗|理性消费|新功能|三屏|点击体验)/.test(text)
      || /^(?:提示|公告|系统)\s*[：:]/.test(text)) return { kind: 'system', text };
  let m = text.match(/^(.{1,24}?)\s*[：:]\s*(.*)$/);
  if (m) {
    const name = m[1].trim(), body = m[2].trim();
    if (!name || isJunkName(name) ||
        /^(?:今天|昨天|前天|星期[一二三四五六日天]|周[一二三四五六日天])?\s*(?:上午|下午|晚上)?\s*(?:[01]?\d|2[0-3])$/.test(name) &&
        /^[0-5]\d$/.test(body) && text.includes(':')) return null;
    const g = body.match(/^(?:送出|送了|送给主播)了?\s*(.+?)(?:\s*[xX×]\s*(\d{1,3}))?$/);
    if (g && g[1].trim()) return { kind: 'gift', name, gift: g[1].trim(), count: g[2] ? +g[2] : 1 };
    if (/^(关注了主播|关注了直播间|成为新粉丝)/.test(body)) return { kind: 'follow', name };
    if (!body) return null;
    return { kind: 'comment', name, text: body };
  }
  m = text.match(/^(.{1,24}?)\s*(?:送出|送了|送给主播)了?\s*(.+?)(?:\s*[xX×]\s*(\d{1,3}))?$/);
  if (m && m[2].trim() && !isJunkName(m[1].trim())) return { kind: 'gift', name: m[1].trim(), gift: m[2].trim(), count: m[3] ? +m[3] : 1 };
  const entrant=joinName(text);
  if (entrant) return { kind: 'join', name: entrant };
  m = text.match(/^(.{1,24}?)\s*(?:关注了主播|关注了直播间|成为新粉丝|推荐了直播)/);
  if (m) return { kind: 'follow', name: m[1].trim() };
  return null;
}

export function mapGift(name) {
  if (/啤酒/.test(name)) return 'beer';
  if (/棒棒糖/.test(name)) return 'lollipop';
  if (/爱心|红心|心心/.test(name)) return 'heart';
  return 'other';
}

// 垃圾名判定：feed卡标签、动作短语等不是观众昵称。
export function isJunkName(n) {
  if (!n) return true;
  const s = String(n);
  if (/充钻石|客户端|壁纸通知|消息投稿|互相关注|粉丝团|账号已在其他地方|进入直播间|扫码登录/.test(s)) return true;
  if (s.length < 1 || s.length > 24) return true;
  if (/^(送出了?|送了|来了|关注|粉丝|评论|分享|关注了.*)$/.test(s)) return true;
  if (/分享\[视频\]|前天分享|小时榜|人气榜|本场点赞|在线观众|贡献/.test(s)) return true;
  // Real viewers can have Unicode letters, digits or emoji, or a masked display name.
  if (/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(s)) return false;
  if (/^[.．·…•*＊✱✳]+$/u.test(s) && (s.match(/[*＊✱✳]/gu) || []).length >= 2) return false;
  return true;
}

// A recycled notice can remain at the bottom of the list while new chat rows
// appear above it. A previously seen row isn't an end-of-batch marker.
const pendingRows = new WeakMap();
export function diffNew(lines, seen, cap = 80) {
  if(!pendingRows.has(seen))pendingRows.set(seen,[]);
  const pending=pendingRows.get(seen);
  for (const row of lines.slice(-600)) {
    const sig = typeof row === 'string' ? row : row.key;
    if (seen.delete(sig)) { seen.add(sig); continue; } // keep visible rows in the bounded buffer
    seen.add(sig);
    pending.push(row);
  }
  while (seen.size > 600) seen.delete(seen.values().next().value);
  // Do not mark a row seen then throw it away merely because a poll burst
  // exceeded the per-tick quota. Keep FIFO overflow even if its DOM disappears.
  return pending.splice(0,cap);
}

// —— 页面内采集：先限定直播公屏，不能把带冒号的任意页面文字当作留言 ——

// Runs in the page as well as in fixture replays. Build messages bottom-up.
// A parent containing multiple events is a container, never a sender or a body.
export function collectChatRows(root, grants=[], entrant=joinName, includeIdentity=false, excluded='') {
  if(!root)return [];
  const clean = s => String(s || '').replace(/\s+/g,' ').trim();
  const cue = /[：:]|来了|进入|直播间|送出|送了|送给主播|关注了主播|推荐了直播/;
  function classify(line) {
    if (line.length>540) return null;
    // Web timestamps use an ASCII colon, just like the loose text
    // fallback. Don't turn a standalone clock into a viewer and a price.
    if (/^(?:(?:今天|昨天|前天|星期[一二三四五六日天]|周[一二三四五六日天])\s*)?(?:上午|下午|晚上)?\s*(?:[01]?\d|2[0-3]):[0-5]\d$/u.test(line))return null;
    const m=line.match(/^([^：:]{1,24})\s*[：:]\s*(.+)$/);
    if(m && !/\S\s+来了\s+\S/.test(m[1])) {
      const name=m[1].trim(), body=m[2].trim();
      if (name && body) return {line:name+'：'+body,body};
    }
    if(!/[：:]/.test(line) && (entrant(line)
      || /^.{1,24}?(?:送出|送了|送给主播|关注了主播|推荐了直播).*/.test(line))) return {line};
    return null;
  }
  function visit(el) {
    const parts=[];
    let hasCue=false;
    let filtered=false;
    // Chromium returns textContent for a display:none element's own
    // innerText, even though its visible parent won't render those words.
    // A display:contents wrapper has no box but still has visible children.
    if(el.checkVisibility && !el.checkVisibility({visibilityProperty:true}) &&
       (typeof getComputedStyle!=='function'||getComputedStyle(el).display!=='contents'))
      return {hasCue,parts,filtered:false};
    if(el.hidden || /^(?:SCRIPT|STYLE|TEMPLATE|NOSCRIPT|TEXTAREA|INPUT)$/.test(el.tagName)
       || (excluded && el.matches?.(excluded))){
      // Empty decorative icons are safe inside a sender's label. Do not
      // read an excluded drawer's text to decide whether to skip it.
      const icon=el.getAttribute?.('aria-hidden')==='true'&&!el.firstChild;
      return {hasCue,parts,filtered:!icon};
    }
    for (const ch of el.childNodes) {
      if (ch.nodeType===3) { if(cue.test(ch.nodeValue)) hasCue=true; }
      else if (ch.nodeType===1) {
        const sub=visit(ch);
        if(sub.hasCue)hasCue=true;
        if(sub.filtered)filtered=true;
        parts.push(...sub.parts);
      }
    }
    // A parent's innerText includes excluded descendants (e.g. an open IM
    // drawer). Never reconstruct an event from their text or from two rows.
    if (filtered || !hasCue || parts.length>1 || (el===root && parts.length)) return {hasCue,parts,filtered};
    const line=clean(el.innerText);
    const current=cue.test(line) && classify(line);
    let row=parts[0];
    if(current && current.line!==row?.line && (!row || current.body===row.line ||
        (current.body && row.body && line.startsWith(row.line)
          && (el.parentElement===root || el.getAttribute('data-e2e')==='chat-message')))) row=current;
    // Prefer a real message ID when exposed, but never use the ID of a shared list.
    if(row && current?.line===row.line && el!==root) {
      const id=el.getAttribute('data-message-id') || el.getAttribute('data-msg-id');
      if(id) row.id=id;
      // Do not inspect any images while discovering comments.
      if((grants.length||includeIdentity) && (id || el.parentElement===root || el.getAttribute('data-e2e')==='chat-message')) row.element=el;
      // Wrapped long comments may have neither a message attribute nor a
      // direct list parent. Retain the exact text binding; never scan the
      // surrounding wrapper for images.
      if(includeIdentity&&current.body&&!row.textElement)row.textElement=el;
    }
    return {hasCue,parts:row?[row]:[]};
  }
  const parts=visit(root).parts, allowed=new Map(grants.map(g=>[g.key,g]));
  const keyOf=r=>r.id?'id:'+r.id:'text:'+r.line;
  const counts=new Map();
  for(const r of parts){const k=keyOf(r);counts.set(k,(counts.get(k)||0)+1);}
  return parts.map(r=>{
    const key=keyOf(r), row={line:r.line,key}, g=allowed.get(key);
    if(counts.get(key)>1){row.ambiguous=true;return row;}
    const admitted=!!g&&g.line===r.line;
    if((r.element||r.textElement)&&(includeIdentity||(g?.identity&&admitted))){
      const identity=readBoundViewer(r.element||r.textElement,r.line.slice(0,r.line.indexOf('：')),r.line.slice(r.line.indexOf('：')+1),admitted,r.id);
      if(identity)Object.assign(row,identity);
    }
    if(!r.element||row.avatar)return row;
    // Reading a comment identity does not grant avatar inspection or trigger
    // a lookup. The existing admitted-quote-only avatar path stays below.
    if(!admitted)return row;
    // A text-only Douyin row can still have its own structured chat message.
    // Inspect only this admitted row's bound props, never a list, siblings or a profile.
    const rowName=r.line.slice(0,r.line.indexOf('：')), rowBody=r.line.slice(r.line.indexOf('：')+1);
    function boundMessage(props){
      const queue=[props], visited=new Set();
      for(let i=0;i<Math.min(queue.length,24);i++){
        const m=queue[i];
        if(!m || typeof m!=='object' || Array.isArray(m) || visited.has(m))continue;
        visited.add(m);
        const user=m.user||m.User, body=m.content??m.Content;
        if(user && typeof body==='string' && clean(body)===rowBody){
          const rawId=m.msg_id_str??m.msgIdStr??m.common?.msgId??m.common?.msg_id??m.msgId??m.msg_id;
          const id=(typeof rawId==='string' || Number.isSafeInteger(rawId)) && /^[1-9]\d*$/.test(String(rawId))?String(rawId):'';
          if((!r.id || !id || r.id===id) && (clean(user.nickname||user.nickName||user.NickName)===rowName || (id && id===r.id))){
            if(id)row.wireId=id;
            for(const img of [user.avatarThumb,user.avatar_thumb,user.AvatarThumb,user.avatarMedium,user.avatar_medium,user.avatarLarge,user.avatar_large]){
              const list=img?.urlList??img?.url_list??img?.urlListList;
              if(!Array.isArray(list))continue;
              for(const raw of list.slice(0,4)){try{
                const u=new URL(raw);
                if(u.protocol==='https:' && !u.username && !u.password && /(?:^|\.)(?:douyinpic\.com|byteimg\.com|douyinstatic\.com)$/.test(u.hostname)){row.avatar=u.href;return;}
              }catch{}}
            }
          }
        }
        for(const k of ['message','msg','item','data','payload','messageData','chatMessage','messageItem'])if(m[k])queue.push(m[k]);
      }
    }
    try {
      const el=r.element, keys=Object.keys(el);
      boundMessage(el[keys.find(k=>k.startsWith('__reactProps$'))]);
      let fiber=el[keys.find(k=>k.startsWith('__reactFiber$'))];
      for(let i=0;!row.avatar && fiber && i<8;i++,fiber=fiber.return){
        if(i && fiber.stateNode?.nodeType===1)break;
        boundMessage(fiber.memoizedProps);
      }
    } catch {} // Framework data may be stale; do not interrupt the comment poll.
    if(row.avatar)return row;
    // Existing loaded image only. No src assignment, navigation, fetch or scrolling.
    const urls=new Set();
    for(const img of r.element.querySelectorAll('img')){
      if(!img.complete || !img.naturalWidth || !img.getClientRects().length)continue;
      try {
        const u=new URL(img.currentSrc);
        if(u.protocol==='https:' && /(?:^|\.)(?:douyinpic\.com|byteimg\.com|douyinstatic\.com)$/.test(u.hostname)
          && /aweme-avatar|tos-cn-avt|sc=avatar/i.test(u.href))urls.add(u.href);
      } catch {}
    }
    if(urls.size===1)row.avatar=[...urls][0];
    return row;
  });
}

export function collectExpression(room,grants) {
  return String.raw`(() => {
  const readBoundViewer = (${readBoundViewer.toString()});
  if(location.hostname!=='live.douyin.com'||location.pathname.split('/')[1]!==${JSON.stringify(room)})return null;
  const out={};
  const entrant = (${joinName.toString()});
  const collect = (${collectChatRows.toString()});
  const allowed = ${JSON.stringify(grants)};
  const excluded = [
    '[hidden]','[aria-hidden="true"]','[contenteditable="true"]','[role="dialog"]','[role="textbox"]',
    '[aria-label="私信"]','[aria-label="私信列表"]','[aria-label="私信消息"]','[aria-label="私信窗口"]',
    '[data-e2e*="private"]','[data-e2e*="im-"]','[data-e2e$="-im"]','[data-e2e*="inbox"]',
    '[data-e2e*="chat-input"]','[data-e2e*="advert"]','[data-e2e="ad"]',
    '.webcast-im','.webcast-chatroom___input','.webcast-chatroom___notice'
  ].join(',');
  const visible = el => !el.hidden && !el.closest?.(excluded) &&
    (!el.checkVisibility || el.checkVisibility({visibilityProperty:true}));
  // Do not rank arbitrary containers by number of colons. IM, popups and
  // watch history can have more such lines than a quiet live room.
  const find = selector => Array.from(document.querySelectorAll(selector)).filter(visible);
  for (const selector of [
    '.webcast-chatroom___items,[data-e2e="chat-message-list"],[data-e2e="chatroom-list"],#chatroom-list',
    '.webcast-chatroom___list,[data-e2e="webcast-chatroom-list"],[data-e2e="live-chat-list"]'
  ]) {
    const list = find(selector)[0];
    if(list) {
      out.rows = collect(list,allowed,entrant,true,excluded);
      return out;
    }
  }
  // Some versions render standalone chat rows, without a list marker. Use
  // a synthetic parent so unrelated siblings can never enter the traversal.
  let items = find('[data-e2e="chat-message"],.webcast-chatroom___item,[data-e2e="chatroom-item"]');
  if(!items.length) {
    items = find('[data-message-id],[data-msg-id]');
    out.needsRoomProof = true;
  }
  const roots = new Set(items);
  items = items.filter(el => {
    for (let parent=el.parentElement; parent; parent=parent.parentElement) if(roots.has(parent))return false;
    return true;
  });
  out.rows = items.length ? collect({childNodes:items,getAttribute:()=>null},allowed,entrant,true,excluded) : [];
  return out;
})()`;
}

// Unmarked message elements are usable only if their ID, sender AND text
// agree with a public WebcastChatMessage already seen for this exact room.
// Never generate an event from a hidden frame or a private conversation.
export function publicChatRows(poll, frames) {
  if (!Array.isArray(poll?.rows)) return null;
  if (!poll.needsRoomProof) return poll.rows;
  return poll.rows.filter(row=>{
    const id=row.key?.match(/^id:([1-9]\d*)$/)?.[1];
    const frame=id&&frames?.get(id);
    return !!frame && !row.ambiguous && row.line===frame.name+'：'+frame.text;
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const stamp = () => new Date().toTimeString().slice(0, 8);

function getJson(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error('浏览器接口 HTTP ' + res.statusCode));
        try { resolve(JSON.parse(d)) } catch (e) { reject(e) }
      });
    });
    req.setTimeout(2000, () => req.destroy(new Error('浏览器接口请求超时')));
    req.on('error', reject);
    req.end();
  });
}

async function listPages(port) {
  const list = await getJson('http://127.0.0.1:' + port + '/json/list');
  return (Array.isArray(list) ? list : []).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
}

export async function openTab(port, url, request = getJson) {
  try {
    // Chromium takes the URL itself as the first query component, not url=….
    // Use the returned target ID even if navigation has not committed yet.
    const page = await request('http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent(url), 'PUT');
    return page?.type === 'page' && page.id && page.webSocketDebuggerUrl ? page : null;
  } catch { return null }
}

export async function ensureRoomNavigation(target, room, rpc) {
  if (roomFromPage(target.url) === room) return false;
  const result = await rpc('Page.navigate', { url: 'https://live.douyin.com/' + room });
  if (result?.errorText) throw new Error('直播间页面打开失败：' + result.errorText);
  return true;
}

async function findTarget(room,signal) {
  const roomUrl = 'https://live.douyin.com/' + room;
  for (const port of (process.env.PRINTER_CDP_PORT ? [Number(process.env.PRINTER_CDP_PORT)] : [9223, 9110, 9222])) {
    let pages;
    try { pages = await listPages(port) } catch { continue }
    signal.throwIfAborted();
    let hit = pages.find(t => roomFromPage(t.url) === room);
    if (!hit && process.env.PRINTER_CDP_PORT) continue;
    if (!hit) {
      console.log('[' + stamp() + '] 在 :' + port + ' 没找到房间标签页，新开一个（不动你已开的页面）…');
      hit = await openTab(port, roomUrl);
      if (!hit) continue;
    }
    return { port, target: hit };
  }
  return null;
}

async function launchStandaloneChrome(room,signal) {
  console.log('[' + stamp() + '] 弹出直播间窗口(:9223)…用于显示直播间');
  if(process.platform==='win32' && process.send && process.env.DOUYIN_MANAGED_BROWSER==='1'){
    // The desktop parent owns this private browser even across room disconnects.
    process.send({type:'open-private-browser',room});
  }else{
    spawnPrivateBrowser(BRIDGE_DATA_DIR,room,true).unref();
  }
  for (let i = 0; i < 50; i++) {
    await sleep(500);
    signal.throwIfAborted();
    try { await getJson('http://127.0.0.1:9223/json/version'); return } catch { }
  }
  throw new Error('自建浏览器启动超时');
}

export function attachCDP(target,tap,signal) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const stop=()=>{try{ws.close();}catch{}};
    signal?.addEventListener('abort',stop,{once:true});
    let mid = 0;
    const pend = new Map();
    const rpc = (method, params = {}, sessionId) => new Promise((res, rej) => {
      const id = ++mid;
      pend.set(id, { res, rej });
      ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
    ws.onopen = async () => {
      try {
        await rpc('Runtime.enable');
        if(tap)await tap.enable(rpc).catch(()=>{}); // DOM comments also work without network events.
        resolve({ ws, rpc });
      } catch (e) { reject(e) }
    };
    ws.onmessage = ev => {
      let m;
      try { m = JSON.parse(ev.data) } catch { return }
      if (m.id && pend.has(m.id)) {
        const p = pend.get(m.id);
        pend.delete(m.id);
        m.error ? p.rej(new Error(m.error.message || 'cdp error')) : p.res(m.result);
        return;
      }
      if(m.method&&!signal?.aborted)tap?.event(m,rpc);
    };
    ws.addEventListener('close',()=>{
      signal?.removeEventListener('abort',stop);
      const err=new Error('CDP closed');
      for(const {rej} of pend.values())rej(err);
      pend.clear();reject(err);
    });
    ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'));
  });
}

let currentRoom = '';
let hubRef=null,stopCapture=null,historySkipped=false;
let seen=new Set();
let accountSession='',captureAccess='';
let captureRoom='',capturePhase='',captureReadable=false,captureMode='',captureAnchor='';
function reportCapture(phase,readable=phase==='listening',mode='browser',anchor='',access='') {
  if (captureRoom===currentRoom && capturePhase===phase && captureReadable===readable && captureMode===mode && captureAnchor===anchor && captureAccess===access) return;
  captureAccess=access;
  captureRoom=currentRoom;capturePhase=phase;captureReadable=readable;captureMode=mode;captureAnchor=anchor;
  if(process.connected)process.send({type:'capture-status',room:currentRoom,phase,readable,mode,anchor,access},()=>{});
}
// Only a parent-process admission can consume a recently emitted comment ticket.
function reportAvatarMiss({room,eventId,id},reason){
  if(process.connected)process.send({type:'queued-avatar-result',room,eventId,id,reason},()=>{});
}
export function avatarAdmissions(onMiss=()=>{},onDirect=()=>{}) {
  const tickets=new Map(), accepted=new Map();
  return {
    issued(room,row,eventId) {
      // Preserve the IDs observed at arrival, not the whole message or image.
      // The row can scroll out before the next poll after quote admission.
      const {line,key,wireId,recipientUid,recipientSecUid}=row;
      tickets.set(eventId,{room,line,key,wireId,recipientUid,recipientSecUid,ambiguous:!!row.ambiguous,eventId,at:Date.now()});
      if(tickets.size>600)tickets.delete(tickets.keys().next().value);
    },
    issuedDirect(room,{recipientUid,recipientSecUid,avatar},eventId) {
      tickets.set(eventId,{room,eventId,recipientUid,recipientSecUid,avatar,direct:true,at:Date.now()});
      if(tickets.size>600)tickets.delete(tickets.keys().next().value);
    },
    prune(){
      const cutoff=Date.now()-5000;
      for(const [key,t] of tickets)if(t.at<=cutoff)tickets.delete(key);
    },
    accept(msg,room) {
      const t=tickets.get(msg?.eventId);
      if(msg?.type!=='queued-avatar'||msg.room!==room||!Number.isSafeInteger(msg.id)||msg.id<=0)return;
      if(!t||t.room!==room){if(!accepted.has(msg.eventId))onMiss(msg,'ticket-missing');return;}
      tickets.delete(msg.eventId);
      if(Date.now()-t.at>=5000)return onMiss(msg,'ticket-expired');
      if(t.direct)return onDirect({...t,id:msg.id});
      accepted.set(t.eventId,{...t,id:msg.id});
    },
    take(room) {
      const batch=[];
      for(const t of accepted.values()){
        if(t.room!==room)continue;
        if(Date.now()-t.at<5000)batch.push(t);else onMiss(t,'ticket-expired');
      }
      accepted.clear();return batch;
    },
    reset(){tickets.clear();accepted.clear();}
  };
}
const admissions=avatarAdmissions(reportAvatarMiss,ticket=>deliverDirectTicket(ticket,msg=>{
  if(process.connected)process.send(msg,()=>{});
}));
function resetRoomState(){seen=new Set();historySkipped=false;admissions.reset();}

async function runBrowser(hub,signal,reconnect) {
  reportCapture('opening');
  const room = currentRoom;
  let found = await findTarget(room,signal);
  signal.throwIfAborted();
  if (!found) {
    if (process.env.PRINTER_CDP_PORT) throw new Error('独立直播窗口未就绪，请完成登录后重新开始抓取');
    await launchStandaloneChrome(room,signal);
    signal.throwIfAborted();
    found = await findTarget(room,signal);
    signal.throwIfAborted();
  }
  if (!found) throw new Error('无法获得直播间页面（尝试过 :9110 :9222 :9223）');
  const { port, target } = found;
  console.log('[' + stamp() + '] 已挂接浏览器 :%d → %s', port, target.url);
  const avatars=new RoomChatAvatars(reportAvatarMiss);
  const identities=new RoomViewerIdentities();
  const late=new LateCommentIdentities();
  const tap=process.connected?roomWireTap(roomFromPage(target.url),()=>currentRoom,avatars,()=>{admissions.reset();identities.reset();late.reset();}):null;
  const { ws, rpc } = await attachCDP(target,tap,signal);
  signal.throwIfAborted();
  try { await ensureRoomNavigation(target,room,rpc); }
  catch (error) { try { ws.close(); } catch {} throw error; }
  signal.throwIfAborted();
  reportCapture('waiting-chat');
  console.log('['+stamp()+'] 已挂接直播间页面，等待评论区就绪。');
  let active=true,polling=false;
  const cleanup=()=>{
    active=false;clearInterval(timer);avatars.reset();identities.reset();late.reset();
    signal.removeEventListener('abort',cleanup);
  };
  const fail=err=>{
    if(!active||signal.aborted)return;
    cleanup();admissions.reset();reportCapture('opening');
    console.log('['+stamp()+'] 评论桥连接断开：'+err.message);
    try{ws.close();}catch{}
    reconnect();
  };
  const timer=setInterval(async()=>{
    if(!active||polling||ws.readyState!==1)return;
    polling=true;
    const targetRoom=currentRoom, generation=tap?.generation;
    const newlyAdmitted=admissions.take(targetRoom);
    const grants=avatars.request(newlyAdmitted);
    const identityGrants=identities.request(newlyAdmitted);
    const allGrants=[...new Map([...grants,...identityGrants].map(g=>[g.eventId,g])).values()];
    try{
      const r=await rpc('Runtime.evaluate',{expression:collectExpression(targetRoom,allGrants.map(({key,line})=>({key,line,identity:true}))),returnByValue:true});
      const rows=publicChatRows(r?.result?.value,avatars.frames);
      if(!active||targetRoom!==currentRoom||generation!==tap?.generation)return;
      if(!Array.isArray(rows)){reportCapture('waiting-chat');return;}
      // A successful poll of the target room can return zero comments after
      // reconnect. Report transport health without advancing the UI to listening.
      if(!rows.length && capturePhase!=='listening')reportCapture('waiting-chat',true);
      for(const result of avatars.resolve(grants,rows)){
        if(process.connected)process.send(result,()=>{});
      }
      for(const result of identities.resolve(rows,avatars.frames)){
        if(process.connected)process.send(result,()=>{});
      }
      if(!historySkipped && rows.length){
        historySkipped=true;diffNew(rows,seen,Infinity);
        reportCapture('listening');
        console.log('['+stamp()+'] 已读到直播数据，跳过挂接前已有消息');return;
      }
      if(historySkipped && rows.length)reportCapture('listening');
      for(const receipt of late.resolve(targetRoom,rows,avatars.frames))hub.broadcast(receipt);
      for(const row of diffNew(rows,seen)){
        const ev=parseChatLine(row.line);
        if(!ev||ev.kind==='system')continue;
        if(ev.kind==='comment'){
          const eventId=randomUUID();admissions.issued(targetRoom,row,eventId);
          const identity=commentViewerIdentity(row,avatars.frames);
          const pending=!identity&&late.track(targetRoom,eventId,row);
          hub.broadcast({type:'comment',eventId,room:targetRoom,name:ev.name,text:ev.text,
            ...(identity||{}),...(pending?{identityPending:true}:{})});
        } else if(ev.kind==='gift')hub.broadcast({type:'gift',room:targetRoom,name:ev.name,raw:ev.gift,gift:mapGift(ev.gift),count:ev.count});
        else hub.broadcast({type:ev.kind,name:ev.name,room:targetRoom});
      }
    }catch(e){fail(e);}finally{polling=false;}
  },300);
  signal.addEventListener('abort',cleanup,{once:true});
  ws.onerror=()=>{};
  ws.onclose=()=>fail(new Error('CDP closed'));
}

function openBrowser(){
  const controller=new AbortController(),{signal}=controller;
  let retry;
  const reconnect=()=>{
    if(!signal.aborted)retry=setTimeout(()=>start(false),3000);
  };
  function start(first){
    runBrowser(hubRef,signal,reconnect).catch(error=>{
      if(signal.aborted)return;
      console.error('网页采集失败：'+error.message);
      if(first)process.exit(1); // Release the bridge port if neither reader could start.
      reconnect();
    });
  }
  start(true);
  return ()=>{clearTimeout(retry);controller.abort();};
}

function beginCapture(){
  stopCapture=listenRoom(currentRoom,{
    browserOnly:!!process.env.PRINTER_CDP_PORT || process.env.TWOCAT_CAPTURE==='browser',
    directOnly:process.env.TWOCAT_CAPTURE==='direct',
    session:accountSession,
    onSessionFailure(){
      if(process.connected)process.send({type:'capture-account-failed',room:currentRoom},()=>{});
    },
    report:(phase,mode,anchor,access)=>reportCapture(phase,phase==='listening',mode,anchor,access),
    onBrowser:openBrowser,
    onEvent(row){
      if(!hubRef.clientCount())return;
      const value=directEvent(row,mapGift);
      if(!value)return;
      if(process.connected&&value.ticket)admissions.issuedDirect(currentRoom,value.ticket,value.event.eventId);
      hubRef.broadcast(value.event);
    }
  });
}

// Only the active transport may publish; never navigate an old browser on a room switch.
function applyRoom(room, persist) {
  if (room === currentRoom && capturePhase!=='not-found') {
    hubRef?.broadcast({ type: 'hello', room, people: [] });
    return;
  }
  stopCapture?.();
  currentRoom = room;
  if (persist) { try { fs.writeFileSync(ROOM_FILE, room) } catch { } }
  console.log('[' + stamp() + '] 📺 切换直播间 → ' + room);
  resetRoomState();
  hubRef?.broadcast({ type: 'hello', room, people: [] });
  beginCapture();
}

function readRoom(){
  try {return normalizeRoom(fs.readFileSync(ROOM_FILE,'utf8'));} catch {return '';}
}
async function main() {
  currentRoom = process.argv[2]?normalizeRoom(process.argv[2]):readRoom();
  if (!currentRoom) { console.error('请填写抖音号、直播间号或直播间链接'); process.exit(1); }
  process.on('message',msg=>{
    if(msg?.type!=='capture-account')return admissions.accept(msg,currentRoom);
    // Only this process's parent can replace the capture session. Never echo
    // this message or pass the account to a fallback webpage.
    if(typeof msg.session!=='string'||msg.session.length>16384||/[^\x20-\x7e]/.test(msg.session))return;
    accountSession=msg.session;
    stopCapture?.setSession(accountSession);
  });
  const shutdown=()=>{stopCapture?.();process.exit(0);};
  if(process.connected)process.once('disconnect',shutdown);
  process.once('SIGINT',shutdown);
  process.once('SIGTERM',shutdown);
  // 自动跟随 .bridge-room：应用重开别的直播窗口或手改文件，无需重启数据桥。
  setInterval(() => {
    const fileRoom=readRoom();
    if (fileRoom && fileRoom !== currentRoom) applyRoom(fileRoom, false);
    admissions.prune();
    if(hubRef?.clientCount())hubRef.broadcast({type:'ping',room:currentRoom,ts:Date.now()});
  }, 2000).unref?.();
  const wsPort = Number(process.argv[3]) || 8765;
  hubRef = startWSServer(wsPort, {
    identity: __dirname, fallbackPorts: process.argv[3] ? 0 : 9,
    onStatus: p => {
      console.log('[' + stamp() + '] 数据桥服务 ws://127.0.0.1:' + p);
      if(!process.connected)beginCapture();
    },
    onError: err => {
      console.error('[' + stamp() + '] ❌ 端口 ' + wsPort + ' 启动失败（' + err.code + '），可能有另一个数据桥在运行，本实例退出');
      process.exit(1);
    },
    onMessage: raw => {
      let m; try { m = JSON.parse(raw) } catch { return }
      if (m.type !== 'set-room') return;
      const id=normalizeRoom(m.room);
      if(!id || (process.connected && id!==readRoom()))return;
      if(!stopCapture && id===currentRoom)beginCapture();
      applyRoom(id,true);
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
