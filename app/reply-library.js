'use strict';
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const rules=require('./voice-keywords');
const malePack=require('./tts/voice-pack');
const rowVersion=row=>JSON.stringify([row.id,row.clip,row.text,row.commentRule,row.groupTitle,row.voiceGender]);
const dir=path.join(__dirname,'voice-defaults','quick-replies-v2');
const digest=b=>createHash('sha256').update(b).digest('hex');
function bundledAudio(line,folder=dir,fromMalePack=false){
  const file=path.join(folder,line.file);
  const wav=fromMalePack&&!fs.existsSync(file)
    ?malePack.load().read(malePack.keyOf(line.text)).wav
    :fs.readFileSync(file);
  if(!line.text||line.text.length>300||wav.length<=44||wav.toString('ascii',8,12)!=='WAVE'||
     digest(wav)!==line.sha256)throw Error('录音校验失败：'+line.file);
  return wav;
}
// Update the two original shop takes and the later local re-recording only.
// Never add a deleted reply or replace audio recorded by the operator.
function updateShop(lib,folder,group,digests){
  const oldTakes=new Map([
    ['fad01c433d7a3aa1166c909c9b274b51aabfa4641fbb4ffcc79a38beb50dbb52',1],
    ['0f4b9d646002f281700afd46af740d3dc534b206858b92b863531d5d60c9986c',2],
    ['0813d31ce9c196b09dd689ae03492d1faf69a3c396f22e9805d7da2d558fda52',1]
  ]);
  const next=structuredClone(lib.state),assets=new Map();
  const oldShop='你店在哪|店在哪|店地址|店面在哪|门店地址|你们在哪|店在哪里|你们店在什么地方|店在哪儿|店开在哪|有实体店吗';
  const oldArea='你们哪里的|你们在哪里|店在哪个省|你们在哪个省|你们是哪里的|你们在哪|这是哪里收车的';
  for(const row of next.scenes.reply.rows){
    if(row.groupId!=='shop'||!row.stockRule||row.voiceGender!=='female')continue;
    const index=oldTakes.get(digest(lib.store.audio(row.clip)));
    if(!index)continue;
    const file='shop-'+index+'.wav',text=group.lines[index-1];
    row.text=text;row.seed=42;row.clip=randomUUID();
    assets.set(row.clip,bundledAudio({file,text,sha256:digests[file]},folder));
    if(row.commentRule?.keywords.join('|')===oldShop)row.commentRule.keywords=group.keywords.slice();
  }
  if(assets.size){
    const region=require('./voice-defaults/quick-replies-v2/groups.json').find(g=>g.id==='short-A5');
    for(const row of next.scenes.reply.rows){
      if(row.groupId!=='short-A5'||!row.commentRule?.exact||row.commentRule.keywords.join('|')!==oldArea)continue;
      row.commentRule.keywords=region.keywords.slice();
      if(row.groupTitle==='店在哪里')row.groupTitle=region.title;
    }
  }
  next.keywordPackVersion=2;
  lib.commit(next,assets);
  return assets.size;
}
// Text and audio must both match a shipped take. Keep custom recordings,
// keyword edits and ordering; deleted rows are never added back.
function repairBundled(lib,groups){
  const next=structuredClone(lib.state),assets=new Map();
  function repair(scene,line,group){
    const prior=line.priorTakes||(line.replaces?[{text:line.text,sha256:line.replaces}]:[]);
    if(!prior.length)return;
    for(const row of next.scenes[scene]?.rows||[]){
      if(group?(row.groupId!==group.id||row.voiceGender!=='female'):
        (row.voiceGender==='female'||row.engine!=='base'))continue;
      if(!prior.some(t=>t.text===row.text&&t.sha256===digest(lib.store.audio(row.clip))))continue;
      if(group?.previousTitle&&row.groupTitle===group.previousTitle)row.groupTitle=group.title;
      row.text=line.text;
      row.clip=randomUUID();
      row.seed=line.seed;
      assets.set(row.clip,bundledAudio(line,dir,!group));
    }
  }
  for(const group of groups)for(const line of group.lines)repair('reply',line,group);
  for(const line of require('./voice-defaults/quick-replies-v2/intro-corrections.json'))repair('intro',line);
  if(assets.size)lib.commit(next,assets);
  return assets.size;
}
function installIdentity(lib,limit){
  if(lib.state.identityRepliesVersion>=1)return 0;
  const folder=path.join(__dirname,'voice-defaults','identity-check-v1');
  const groups=JSON.parse(fs.readFileSync(path.join(folder,'groups.json'),'utf8'));
  const next=structuredClone(lib.state),assets=new Map(),rows=next.scenes.reply.rows;
  for(const group of groups){
    if(rows.some(r=>r.groupId===group.id))continue;
    const clip=randomUUID();
    assets.set(clip,bundledAudio(group,folder));
    rows.push({id:randomUUID(),clip,text:group.text,voiceGender:'female',engine:'base',seed:group.seed,
      groupId:group.id,groupTitle:group.title,groupOrder:1,stockRule:true,
      commentRule:rules.configure({keywords:group.keywords,readName:true,gender:'female'})});
  }
  if(rows.length>limit)throw Error('关键词话术库容量不足');
  next.identityRepliesVersion=1;
  lib.commit(next,assets);
  return assets.size;
}
function install(lib,limit){
  const groups=JSON.parse(fs.readFileSync(path.join(dir,'groups.json'),'utf8'));
  if(lib.state.quickRepliesVersion>=2)return repairBundled(lib,groups);
  const next=structuredClone(lib.state),assets=new Map(),rows=next.scenes.reply.rows;
  for(const group of groups){
    const commentRule=rules.configure({keywords:group.keywords,readName:true,gender:'female',exact:true});
    if(!commentRule.keywords.length||!group.lines.length||rows.some(r=>r.groupId===group.id))throw Error('回复分组冲突');
    for(const [i,line] of group.lines.entries()){
      const wav=bundledAudio(line);
      const clip=randomUUID();assets.set(clip,wav);
      rows.push({id:randomUUID(),clip,text:line.text,voiceGender:'female',engine:'base',
        groupId:group.id,groupTitle:group.title,groupOrder:i+1,commentRule,...(line.seed!=null?{seed:line.seed}:{})});
    }
  }
  if(rows.length>limit)throw Error('关键词话术库容量不足');
  next.quickRepliesVersion=2;
  lib.commit(next,assets);
  return assets.size;
}
class ReplyEditor{
  constructor(lib,limit){this.lib=lib;this.limit=limit;this.session=null}
  clear(id){
    if(this.session?.id===id){
      if(this.session.active)this.lib.cancelLive(this.session.active);
      this.session=null;
    }
  }
  audio(id){return this.session?.previews.get(id)?.wav}
  plan({session,base,lines,rule,op}){
    if(!session||typeof session!=='string'||!Array.isArray(base)||base.length>this.limit)throw Error('话术数据有误');
    const rows=this.lib.state.scenes.reply.rows;
    const old=base.length?rules.groups(rows).find(group=>group[0].id===base[0].id):[];
    if(!old||old.length!==base.length||old.some((r,i)=>rowVersion(r)!==rowVersion(base[i])))throw Error('话术已变化，请重新编辑');
    if(op==='remove'&&old.length)return {old,items:[]};
    if(op!=='save'||!Array.isArray(lines)||!lines.length)throw Error('请添加回复');
    if(rows.length-old.length+lines.length>this.limit)throw Error('最多保存 '+this.limit+' 条关键词回复');
    const commentRule=rules.configure(rule);
    if(!commentRule.keywords.length)throw Error('请填写观众关键词');
    const seen=new Set();
    const items=lines.map(line=>{
      const prev=line.id?old.find(row=>row.id===line.id):null;
      if(line.id&&(!prev||seen.has(line.id)))throw Error('话术编号有误');
      seen.add(line.id);
      const text=typeof line.text==='string'?line.text.trim():'';
      if(!text||text.length>300)throw Error('回复内容请填 1 到 300 字');
      const gender=commentRule.gender;
      const keep=prev&&prev.text===text&&(prev.voiceGender||prev.commentRule?.gender||'female')===gender;
      return {prev,text,gender,keep};
    });
    return {old,items,commentRule};
  }
  async preview(input){
    if(this.session?.active||this.lib.busy)throw Error('请等上一条生成完成');
    const {items,commentRule}=this.plan(input);
    if(!commentRule)throw Error('请选择要生成的回复');
    if(this.session?.id!==input.session)this.session={id:input.session,previews:new Map()};
    const job=this.session,clips=[];
    // Only audio actually changed in this editor is synthesized. Drafts in
    // the standalone studio and live clips remain untouched, even on failure.
    const pending=items.filter(r=>!r.keep).map(item=>item.text);
    for(const [id,take] of job.previews)if(!pending.includes(take.text)||take.gender!==commentRule.gender)job.previews.delete(id);
    for(const item of items){
      if(item.keep){clips.push(item.prev.clip);continue}
      const src=item.gender==='female'?this.lib.female:this.lib.reference;
      if(!src)throw Error('请先设置'+(item.gender==='female'?'女':'男')+'声来源');
      const reused=[...job.previews].find(([,v])=>v.text===item.text&&v.source===src.id&&v.transcript===src.refText);
      if(reused){clips.push(reused[0]);continue}
      const id=randomUUID();job.active=id;
      try{
        const wav=await this.lib.ephemeral({id,engine:'base',reference:src.id,refText:item.gender==='male'?'':src.refText,
          scene:'reply',text:item.text,question:commentRule.keywords[0]});
        if(this.session!==job)throw Error('已取消');
        if(!wav||wav.length<=44||wav.toString('ascii',8,12)!=='WAVE')throw Error('未生成有效语音，请重试');
        job.previews.set(id,{wav,source:src.id,transcript:src.refText,text:item.text,gender:item.gender});clips.push(id);
      }finally{job.active=null}
    }
    return clips;
  }
  save(input){
    if(this.session?.active)throw Error('请等试听生成完成');
    const {old,items,commentRule}=this.plan(input);
    const lib=this.lib,next=structuredClone(lib.state),rows=next.scenes.reply.rows,assets=new Map();
    const index=old.length?rows.findIndex(r=>r.id===old[0].id):rows.length;
    const sameWords=old.length&&JSON.stringify(old[0].commentRule?.keywords)===JSON.stringify(commentRule?.keywords);
    const groupId=old[0]?.groupId||randomUUID();
    const groupTitle=sameWords&&old[0]?.groupTitle||commentRule?.keywords[0];
    const patch=items.map(({prev,text,gender,keep},i)=>{
      let row=keep?{...prev}:{id:prev?.id||randomUUID(),clip:randomUUID(),text,engine:'base',voiceGender:gender};
      if(!keep){
        const take=this.session?.id===input.session?this.session.previews.get(input.lines[i].clip):null;
        const src=gender==='female'?lib.female:lib.reference;
        if(!take||take.source!==src?.id||take.transcript!==src?.refText||take.text!==text||take.gender!==gender)
          throw Error('文字或声音有变化，请先生成试听');
        assets.set(row.clip,take.wav);
      }
      if(sameWords&&old[0].stockRule)row.stockRule=true;else delete row.stockRule;
      return {...row,groupId,groupTitle,groupOrder:i+1,commentRule};
    });
    const previous=new Set(old.map(r=>r.id));
    next.scenes.reply.rows=rows.filter(r=>!previous.has(r.id));
    next.scenes.reply.rows.splice(index,0,...patch);
    lib.commit(next,assets);this.clear(input.session);
    return lib.snapshot();
  }
}
module.exports={install,installIdentity,updateShop,ReplyEditor};

