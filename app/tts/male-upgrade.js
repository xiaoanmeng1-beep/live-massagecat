'use strict';
const {randomUUID}=require('node:crypto');
const {load,preset,digest,keyOf}=require('./voice-pack');
const {generationInput}=require('../speech-text');

// Older recordings did not always carry voiceGender. Explicit labels win;
// never turn an unidentified imported WAV's file name into a spoken line.
function isMale(lib,row){
  if(typeof row.text!=='string'||!row.text.trim())return false;
  if(row.voiceGender)return row.voiceGender==='male';
  if(row.sourceId&&row.sourceId===lib.female?.id)return false;
  if(row.commentRule?.gender)return row.commentRule.gender==='male';
  return row.engine==='base'||!!(row.sourceId&&row.sourceId===lib.reference?.id);
}
function mark(row,sourceId){
  row.clip=randomUUID();
  Object.assign(row,{voiceGender:'male',engine:'base',mode:'transcript',sourceId,style:'参考音色：'+preset.name});
}
function replace(lib,next,changed,source){
  const store=lib.store;
  // save's guard, new clips, removal of superseded clips and the version
  // marker all execute in the same SQLite transaction. Keep only the old
  // voice data for recovery, never a copy of account or viewer information.
  const byClip=new Map(changed.map(c=>[c.row.clip,c]));
  store.save(next,id=>{
    const change=byClip.get(id);
    if(!change)throw Error('原话术库缺少录音，未替换');
    const {wav,seconds,seed,spokenText}=change.get();
    change.row.seed=seed;
    if(seconds)change.row.durationMs=Math.round(seconds*1000);
    else delete change.row.durationMs;
    if(spokenText)change.row.spokenText=spokenText;
    return wav;
  },()=>{
    const db=store.db;
    const current=store.source();
    if((current?.id||null)!==(lib.reference?.id||null)||(current?.refText||'')!==(lib.reference?.refText||''))
      throw Error('男声源已改变，保留当前录音');
    const saved=store.read();
    if(saved&&(JSON.stringify(saved.scenes)!==JSON.stringify(lib.state.scenes)||
       saved.maleB?.sourceId!==lib.state.maleB?.sourceId))throw Error('话术库已改变，保留当前录音');
    db.exec('CREATE TABLE IF NOT EXISTS voice_male_b_backup (key TEXT PRIMARY KEY, metadata TEXT NOT NULL, wav BLOB NOT NULL)');
    if(source){
      if(current)db.prepare("INSERT OR IGNORE INTO voice_male_b_backup SELECT 'source',?,wav FROM voice_source WHERE slot=1")
        .run(JSON.stringify(current));
      store.replaceSource(source.id,preset.name,source.seconds,source.wav,source.transcript);
    }
    const backup=db.prepare('INSERT OR IGNORE INTO voice_male_b_backup SELECT ?,?,wav FROM voice_scene_audio WHERE clip=?');
    for(const c of changed)backup.run(c.scene+':'+c.old.id,JSON.stringify(c.old),c.old.clip);
  });
  lib.state=next;
  if(source){
    lib.reference=store.source();
    lib.voiceProfiles.clear();
  }
}
function install(lib,open=load){
  const existing=lib.state.maleB;
  if(existing?.version>=preset.version)return {installed:false,changed:0,remaining:existing.pending?.length||0};
  const pack=open(),source={...pack.read('source'),id:randomUUID(),transcript:pack.transcript};
  const next=structuredClone(lib.state),pending=[],changed=[];
  for(const [scene,bank] of Object.entries(next.scenes))for(const [i,row] of bank.rows.entries()){
    if(!isMale(lib,row))continue;
    const key=keyOf(row.text);
    if(!pack.has(key)){pending.push({scene,id:row.id,clip:row.clip,key});continue}
    changed.push({scene,old:lib.state.scenes[scene].rows[i],row,get:()=>pack.read(key)});
    mark(row,source.id);
  }
  next.maleB={version:preset.version,sourceId:source.id,pending};
  replace(lib,next,changed,source);
  return {installed:true,changed:changed.length,remaining:pending.length};
}

// Only entries captured during the upgrade are candidates. A later edit,
// deletion, new import or reference change is the operator's choice.
function workRow(lib,item,state=lib.state){
  const row=state.scenes[item.scene]?.rows.find(r=>r.id===item.id&&r.clip===item.clip);
  return row&&isMale(lib,row)&&keyOf(row.text)===item.key?row:null;
}
function prunePending(lib,next){
  const job=next.maleB;
  if(job?.version!==preset.version||!job.pending?.length)return;
  // Manual replacement/removal and cancellation belong in the same save.
  const pending=job.pending.filter(item=>workRow(lib,item,next));
  if(pending.length!==job.pending.length)next.maleB={...job,pending};
}
function current(lib){
  const job=lib.state.maleB,src=lib.reference;
  return job?.version===preset.version&&job.pending.length&&src&&src.id===job.sourceId&&digest(src.refText||'')===preset.text;
}
function commitTake(lib,key,take){
  if(!current(lib))return [];
  const next=structuredClone(lib.state),changed=[];
  next.maleB.pending=next.maleB.pending.filter(item=>{
    const old=workRow(lib,item);
    if(!old)return false;
    if(item.key!==key)return true;
    const row=next.scenes[item.scene].rows.find(r=>r.id===item.id&&r.clip===item.clip);
    mark(row,lib.reference.id);
    changed.push({scene:item.scene,old,row,get:()=>take});
    return false;
  });
  if(changed.length)replace(lib,next,changed);
  return changed.map(({scene,old,row})=>({scene,previous:old.clip,row}));
}

// Custom wording from another computer is never sent anywhere. Use the
// existing voice worker and all of its checks, below live/preview priority.
// The previous clip remains playable until its replacement commits.
class LocalRedub{
  constructor(lib,{isLive,log,notify}){
    this.lib=lib;this.isLive=isLive;this.log=log;this.notify=notify;
    this.failed=new Set();
  }
  schedule(delay=1500){
    if(this.closed||this.running||this.timer||!current(this.lib))return;
    this.timer=setTimeout(()=>{this.timer=null;void this.run()},delay);
    this.timer.unref?.();
  }
  interrupt(){
    if(this.active){this.paused=true;this.lib.cancelSpeech(this.active)}
  }
  status(){
    if(this.isLive())this.interrupt();
    else this.schedule();
  }
  close(){this.closed=true;clearTimeout(this.timer);this.interrupt()}
  async run(){
    const lib=this.lib;
    if(this.closed||this.running||!current(lib))return;
    if(this.isLive())return;
    if(lib.busy||lib.replyEditor.session?.active||lib.pool.active||lib.pool.queue.length)return this.schedule(3000);
    if(!lib.installed('base'))return this.schedule(30000);
    const item=lib.state.maleB.pending.find(p=>!this.failed.has(p.key)&&workRow(lib,p));
    if(!item)return;
    this.running=true;this.paused=false;
    try{
      const row=workRow(lib,item),id=this.active=randomUUID();
      const {text,seed}=generationInput(row.text,'body',null,s=>lib.store.hasVehiclePrefix(s));
      if(!text)throw Error('没有可合成的文字');
      const req={...lib.options({engine:'base',reference:lib.reference.id}),text,seed,id,clean:true};
      const wav=await lib.runSpeech(req,4);
      if(this.closed||this.paused||this.isLive()||!current(lib))return;
      if(!wav||wav.length<=44)throw Error('未生成有效录音');
      const changes=commitTake(lib,item.key,{wav,seed:req.seed,spokenText:text});
      if(changes.length){
        this.notify(changes);
        this.log('本机男声 B 已更新',{替换:changes.length,待重录:lib.state.maleB.pending.length});
      }
    }catch(e){
      if(!this.closed&&!this.paused&&!e.cancelled){
        this.failed.add(item.key);
        this.log('男声 B 重录未完成，保留原录音，下次启动再试',{场景:item.scene,原因:e.message});
      }
    }finally{
      this.active=null;this.running=false;this.schedule();
    }
  }
}
module.exports={install,LocalRedub,prunePending};
