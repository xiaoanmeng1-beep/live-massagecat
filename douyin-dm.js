'use strict';

const DEFAULT_MESSAGE = '你的车辆估价已获取，请查看直播间的报价结果。';
function uid(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return '';
  return BigInt(value) <= 9223372036854775807n ? value : '';
}
function secUid(value) { return typeof value === 'string' && /^MS4w[\w-]+$/.test(value) ? value : ''; }

class DMStore {
  constructor(db) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS douyin_dm_outbox (
      comment_id INTEGER NOT NULL, room TEXT NOT NULL, event_id TEXT NOT NULL,
      recipient_uid TEXT NOT NULL DEFAULT '', recipient_sec_uid TEXT NOT NULL DEFAULT '',
      quote_ready INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'waiting-price',
      sender_uid TEXT NOT NULL DEFAULT '', message TEXT NOT NULL DEFAULT '',
      result_code TEXT NOT NULL DEFAULT '', server_message_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY(room,event_id));`);
    // An interrupted write is not evidence of failure. Never replay it on restart.
    db.prepare("UPDATE douyin_dm_outbox SET state='unknown',result_code='INTERRUPTED' WHERE state='sending'").run();
  }
  admit(e) {
    this.db.prepare('INSERT OR IGNORE INTO douyin_dm_outbox(comment_id,room,event_id,created_at,updated_at) VALUES(?,?,?,?,?)')
      .run(e.id,e.room,e.eventId,Date.now(),Date.now());
  }
  get(e) { return this.db.prepare('SELECT * FROM douyin_dm_outbox WHERE room=? AND event_id=? AND comment_id=?').get(e.room,e.eventId,e.id); }
  update(e, values) {
    const allowed = new Set(['recipient_uid','recipient_sec_uid','quote_ready','state','sender_uid','message','result_code','server_message_id']);
    const pairs = Object.entries(values).filter(([k]) => allowed.has(k));
    if (!pairs.length) return;
    this.db.prepare(`UPDATE douyin_dm_outbox SET ${pairs.map(([k])=>k+'=?').join(',')},updated_at=? WHERE room=? AND event_id=? AND comment_id=?`)
      .run(...pairs.map(([,v])=>v),Date.now(),e.room,e.eventId,e.id);
  }
  claim(e) {
    return this.db.prepare("UPDATE douyin_dm_outbox SET state='sending',updated_at=? WHERE room=? AND event_id=? AND comment_id=? AND state IN ('waiting-price','waiting-identity','ready') AND quote_ready=1")
      .run(Date.now(),e.room,e.eventId,e.id).changes === 1;
  }
  recent() {
    return this.db.prepare('SELECT comment_id,room,state,result_code,server_message_id,updated_at FROM douyin_dm_outbox ORDER BY updated_at DESC LIMIT 10').all();
  }
}

class QuoteDMNotifier {
  constructor({store, settings, send, log=()=>{}, changed=()=>{}}) {
    Object.assign(this,{store,settings,send,log,changed});
    this.chain=Promise.resolve();this.closed=false;
  }
  valid(e) { return e && Number.isSafeInteger(e.id) && e.id>0 && typeof e.room==='string' && !!e.room && typeof e.eventId==='string' && !!e.eventId; }
  admit(e) {
    if(!this.valid(e)||this.closed)return;
    this.store.admit(e);
    if(e.recipientUid || e.recipientSecUid)this.identity(e);
  }
  identity(e) {
    if(!this.valid(e)||this.closed)return;
    const row=this.store.get(e);if(!row || !['waiting-price','waiting-identity','ready'].includes(row.state))return;
    if(e.errorCode==='IDENTITY_NOT_OBSERVED'){this.store.update(e,{state:'failed',result_code:e.errorCode});this.changed();return;}
    const recipient=uid(e.recipientUid),sec=secUid(e.recipientSecUid);
    if(!recipient&&!sec)return;
    if(row.recipient_uid && recipient && row.recipient_uid!==recipient){this.store.update(e,{state:'failed',result_code:'IDENTITY_CONFLICT'});this.changed();return;}
    this.store.update(e,{recipient_uid:recipient||row.recipient_uid,recipient_sec_uid:sec||row.recipient_sec_uid});
    this.schedule(e);
  }
  priced(e) {
    if(!this.valid(e)||this.closed||!Number.isFinite(e.low)||!Number.isFinite(e.high)||e.low<=0||e.high<e.low)return;
    const row=this.store.get(e);if(!row||row.quote_ready||!['waiting-price','waiting-identity','ready'].includes(row.state))return;
    const config=this.settings();
    if(!config.enabled){this.store.update(e,{quote_ready:1,state:'off',result_code:'DISABLED'});this.changed();return;}
    if(!uid(config.senderUid)){this.store.update(e,{quote_ready:1,state:'failed',result_code:'SENDER_NOT_READY'});this.changed();return;}
    this.store.update(e,{quote_ready:1,state:'waiting-identity',sender_uid:config.senderUid,message:config.message||DEFAULT_MESSAGE});
    this.schedule(e);
  }
  quoteFailed(e) {
    if(!this.valid(e)||this.closed)return;
    const row=this.store.get(e);if(row&&!row.quote_ready&&['waiting-price','waiting-identity','ready'].includes(row.state)){
      this.store.update(e,{state:'quote-failed',result_code:'NO_VALID_QUOTE'});this.changed();
    }
  }
  schedule(e) {
    const row=this.store.get(e);
    if(!row?.quote_ready||(!row.recipient_uid&&!row.recipient_sec_uid)||!['waiting-price','waiting-identity','ready'].includes(row.state))return;
    this.chain=this.chain.then(async()=>{
      if(this.closed)return;
      const current=this.store.get(e),config=this.settings();
      if(!current||!['waiting-price','waiting-identity','ready'].includes(current.state))return;
      if(!config.enabled || config.senderUid!==current.sender_uid){this.store.update(e,{state:'cancelled',result_code:'SETTINGS_CHANGED'});this.changed();return;}
      if(!this.store.claim(e))return;
      this.changed();
      try {
        const result=await this.send({recipientUid:current.recipient_uid,recipientSecUid:current.recipient_sec_uid,senderUid:current.sender_uid,text:current.message});
        const ok=result?.ok===true && uid(result.serverMessageId);
        this.store.update(e,{state:ok?'sent':result?.attempted?'unknown':'failed',result_code:ok?'OK':result?.code||'UNCONFIRMED',server_message_id:ok?result.serverMessageId:''});
        this.log(ok?'估价私信已发送':'估价私信未确认',{id:e.id,code:ok?'OK':result?.code||'UNCONFIRMED'});
      } catch {this.store.update(e,{state:'unknown',result_code:'TRANSPORT_UNCONFIRMED'});this.log('估价私信未确认',{id:e.id,code:'TRANSPORT_UNCONFIRMED'});}
      this.changed();
    }).catch(()=>{this.log('私信通知处理异常',{id:e.id});});
  }
  close(){this.closed=true;}
}
module.exports={DMStore,QuoteDMNotifier,DEFAULT_MESSAGE,uid,secUid};
