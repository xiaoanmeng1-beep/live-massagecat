'use strict';
const turns=require('../voice-defaults/topic-turns.json'), hashes=require('../voice-defaults/topic-a-hashes.json');
const {randomUUID}=require('node:crypto'),{keyOf,digest,load}=require('./voice-pack'),rules=require('../live-topics');
const known=new Map(turns.map(t=>[keyOf(t.text),t.id]));
function remember(state,rows){
 const seen=new Set(state.topicSeen||[]);
 for(const r of rows){const id=r.topicStockId||known.get(keyOf(r.text||''));if(id)seen.add(id)}
 state.topicSeen=[...seen];
}
function pending(state){
 const view={topicSeen:state.topicSeen};remember(view,state.scenes.intro.rows);
 return turns.filter(t=>!view.topicSeen.includes(t.id));
}
function merge(lib,ids,privateData,limit){
 if(!Array.isArray(ids)||!ids.length||ids.length>turns.length)throw Error('请选择新增话术');
 const next=structuredClone(lib.state),rows=next.scenes.intro.rows,assets=new Map();
 const selected=pending(next).filter(t=>ids.includes(t.id));
 if(selected.length!==ids.length)throw Error('话术库已变化，请重新选择');
 if(rows.length+selected.length*(privateData?2:1)>limit)throw Error('直播间介绍剩余位置不足');
 const pack=load();
 for(const t of selected){
  const groupId=randomUUID(),topicLink=rules.configure(t);
  function add(voiceGender,wav){
   const clip=randomUUID();assets.set(clip,wav);
   rows.push({id:randomUUID(),clip,topicStockId:t.id,text:t.text,voiceGender,engine:'base',topicLink,
    groupId,groupTitle:rules.labels[t.topics[0]],groupMode:'variants',groupOrder:voiceGender==='male'?1:2});
  }
  add('male',pack.read(keyOf(t.text)).wav);
  if(privateData){
   const b=Buffer.from(privateData[t.id]||'','base64');
   if(digest(b)!==hashes[t.id])throw Error('女声增量包校验失败，未导入');
   add('female',b);
  }
 }
 remember(next,rows);lib.commit(next,assets);
}
module.exports={pending,merge,remember};
