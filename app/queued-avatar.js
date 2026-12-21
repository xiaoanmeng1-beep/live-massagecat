'use strict';

// One receipt per admitted real quote. Never persist a user profile or match a
// later comment by nickname. Nothing here is awaited by the quotation queue.
function avatarUrl(raw){
  if(typeof raw!=='string'||raw.length>4096)return '';
  try {
    const u=new URL(raw.startsWith('//')?'https:'+raw:raw);
    if(u.protocol==='https:'&&!u.username&&!u.password&&
       /(^|\.)(douyinpic\.com|douyinstatic\.com|byteimg\.com)$/.test(u.hostname))return u.href;
  } catch {}
  return '';
}
const causes=new Map(Object.entries({
  'bridge-offline':'采集桥未就绪','send-failed':'入队回执发送失败','missing-event':'缺少留言事件编号',
  'ticket-missing':'未匹配到原始留言','ticket-expired':'入队回执已过期','room-reset':'房间连接已切换',
  'row-gone':'原留言已滚出且未匹配到消息','no-avatar':'已定位留言但没有可用头像',
  'sender-conflict':'留言或发送人不一致','ambiguous':'同一留言匹配不唯一',
  'poll-timeout':'采集轮询超时','bridge-timeout':'采集桥未返回结果'
}));

class AvatarDelivery {
  constructor({board,db,log}){
    this.board=board;this.db=db;this.log=log;this.waiting=new Map();
    this.imageFailures=new Set();
  }
  track({id,eventId,room},direct){
    if(!Number.isSafeInteger(id)||id<=0||!room)return;
    if(!eventId){this.log('直播头像',{id,阶段:causes.get('missing-event')});return;}
    if(this.waiting.has(eventId))return;
    const key={id,eventId,room};
    // The bridge has a 5s capture window. Also detect failures of the IPC
    // channel itself; an absent callback should never look like success.
    const timer=setTimeout(()=>this.receive({...key,reason:'bridge-timeout'}),6500);
    timer.unref?.();
    this.waiting.set(eventId,{...key,timer});
    if(avatarUrl(direct))this.receive({...key,avatar:direct});
  }
  receive({id,eventId,room,avatar,reason}){
    const ticket=this.waiting.get(eventId);
    if(!ticket||ticket.id!==id||ticket.room!==room)return false;
    this.waiting.delete(eventId);clearTimeout(ticket.timer);
    const url=avatarUrl(avatar);
    if(!url){
      this.log('直播头像',{id,阶段:causes.get(reason)||'头像地址不可用'});
      return false;
    }
    // An admitted card may have left the visible queue before the IPC reply.
    // The receipt above still pins this image to its exact database row.
    let saved=false,shown=false;
    try{
      saved=this.db.prepare("UPDATE live_comments SET avatar_url=? WHERE id=? AND room=? AND avatar_url=''")
        .run(url,id,room).changes===1;
    }catch{
      this.log('直播头像',{id,阶段:'数据库写入失败'});
    }
    try{shown=this.board.setQueuedAvatar({id,eventId,room,avatar:url});}
    catch{this.log('直播头像',{id,阶段:'卡片更新异常'});}
    this.log('直播头像',{id,阶段:'收到头像',已保存:saved,已回填:shown});
    return shown||saved;
  }
  keepRoom(room){
    for(const t of this.waiting.values())if(t.room!==room)this.receive({...t,reason:'room-reset'});
  }
  imageFailed({id,eventId}={}){
    if(!Number.isSafeInteger(id)||id<=0||!eventId||this.imageFailures.has(eventId))return;
    const {pending,current,history}=this.board.snapshot();
    if(![current,...pending,...history].some(j=>j?.id===id&&j.eventId===eventId&&j.avatar))return;
    // The same picture is rendered in the queue, featured card and history.
    this.imageFailures.add(eventId);
    if(this.imageFailures.size>128)this.imageFailures.delete(this.imageFailures.values().next().value);
    this.log('直播头像',{id,阶段:'卡片图片加载失败'});
  }
}
module.exports={AvatarDelivery,avatarUrl};
