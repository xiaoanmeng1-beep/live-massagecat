'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {VoiceLibrary}=require('../voice-library');
const fixture=require('./voice-fixture.cjs');
const {install,LocalRedub}=require('../app/tts/male-upgrade');
const {digest,keyOf,preset,parse,load}=require('../app/tts/voice-pack');
const {nativeRequest}=require('../app/tts/windows-reference');
const transcript='家里有台车一直放着没怎么开的，想卖就私信我。咱们可以上门看车，免费估个价。';

function setup(t){
  const folder=fixture.installedFolder('2cat-male-update-');
  let lib=new VoiceLibrary(folder);
  const source=fixture(folder,'before',3.5,125);
  lib.setReference(source);
  const before=lib.reference,old=fs.readFileSync(source);
  const sample=fs.readFileSync(fixture(folder,'after',3.2,112));
  const entries=new Set();
  const pack={transcript,has:key=>entries.has(key),read:key=>{
    assert(key==='source'||entries.has(key));return {wav:sample,seconds:3.2,seed:85}
  }};
  function add(scene,text,props={},known=true){
    const row={id:randomUUID(),clip:randomUUID(),text,engine:'base',...props};
    if(known)entries.add(keyOf(text));
    const next=structuredClone(lib.state);next.scenes[scene].rows.push(row);
    lib.commit(next,new Map([[row.clip,old]]));return row;
  }
  function sync(){
    lib.guideSource={id:lib.reference.id,sha:preset.source};
    lib.installed=()=>true;lib.supportsDirection=()=>true;
  }
  function upgrade(){const result=install(lib,()=>pack);sync();return result}
  function reopen(){lib.close();lib=new VoiceLibrary(folder);sync();return lib}
  t.after(()=>{lib.close();fs.rmSync(folder,{recursive:true,force:true})});
  return {lib,sample,old,before,add,pack,upgrade,reopen};
}
function worker(lib,isLive=()=>false){
  const changes=[],logs=[];
  const task=new LocalRedub(lib,{isLive,notify:c=>changes.push(...c),log:(...a)=>logs.push(a)});
  lib.redub=task;
  return {task,changes,logs};
}
test('首次升级只按原文匹配男声；保留同文女声、分组、关键词、开关、排序及用户已删除状态',t=>{
  const {lib,sample,old,before,add,upgrade,reopen}=setup(t);
  const femaleBefore=lib.referenceAudio(lib.female.id);
  const words='先说一下哪年上的牌。';
  const male=add('intro',words,{sourceId:before.id,groupId:'x',groupOrder:3,groupMode:'variants',topicLink:{topics:['visit'],rotate:false}});
  const female=add('intro',words,{voiceGender:'female',groupId:'x'});
  const femaleRule=add('reply',words,{commentRule:{gender:'female'}});
  const custom=add('reply','仅本机才有的一条。',{voiceGender:'male'},false);
  const unknown=add('welcome','导入音频文件名',{style:'导入录音',engine:undefined});
  add('welcome','欢迎新来的朋友。');
  add('quote','收车价是个大概。',{role:'tail'});
  add('reply',words,{commentRule:{gender:'male',keywords:['上牌'],readName:true}});
  lib.edit({scene:'intro',op:'enable',enabled:false});
  const initial=structuredClone(lib.state);
  assert.deepEqual(upgrade(),{installed:true,changed:4,remaining:1});
  assert.notEqual(lib.reference.id,before.id);
  assert.equal(lib.reference.refText,transcript);
  assert.deepEqual(lib.referenceAudio(lib.reference.id),sample);
  assert.deepEqual(lib.referenceAudio(lib.female.id),femaleBefore);
  const bank=lib.state.scenes;
  assert(!bank.intro.enabled);assert.equal(bank.missing.rows.length,0);
  for(const [key,value] of Object.entries(bank))assert.deepEqual(value.rows.map(r=>r.id),initial.scenes[key].rows.map(r=>r.id));
  const replaced=bank.intro.rows[0];
  assert.equal(replaced.id,male.id);assert.notEqual(replaced.clip,male.clip);assert.equal(replaced.sourceId,lib.reference.id);
  assert.deepEqual(replaced.topicLink,male.topicLink);assert.equal(replaced.durationMs,3200);assert.equal(replaced.mode,'transcript');
  assert.equal(bank.quote.rows[0].role,'tail');assert.equal(bank.reply.rows.at(-1).commentRule.readName,true);
  assert.deepEqual(lib.audio(replaced.clip),sample);
  for(const r of [female,femaleRule,custom,unknown])assert.deepEqual(lib.audio(r.clip),old);
  assert.equal(lib.store.db.prepare('SELECT count(*) AS n FROM voice_male_b_backup').get().n,5);
  assert.deepEqual(Buffer.from(lib.store.db.prepare("SELECT wav FROM voice_male_b_backup WHERE key='source'").get().wav),old);
  lib.edit({scene:'intro',op:'remove',row:male.id});
  lib.setReferenceText(lib.reference.id,'我自己改过的原话。');
  const next=reopen();
  assert.equal(install(next,()=>assert.fail('重复读包')).installed,false);
  assert.equal(next.reference.refText,'我自己改过的原话。');
  assert.deepEqual(next.state.scenes.intro.rows,[female]);
  assert.equal(next.state.maleB.pending.length,1);
});
test('第二条解包失败时，第一条、原声和升级标记一起回滚；修复后可重试',t=>{
  const {add,lib,old,before,pack,upgrade}=setup(t);
  const a=add('quote','这是第一条。'),b=add('reply','这是第二条。',{voiceGender:'male'});
  const read=pack.read;
  pack.read=key=>{if(key===keyOf(b.text))throw Error('模拟文件损坏');return read(key)};
  assert.throws(upgrade,/模拟文件损坏/);
  assert.deepEqual(lib.store.source(),before);assert(!lib.store.read().maleB);assert(!lib.state.maleB);
  assert.deepEqual(lib.store.audio(a.clip),old);assert.deepEqual(lib.store.audio(b.clip),old);
  pack.read=read;assert.equal(upgrade().changed,2);
});
test('B 声源预热、首次报价、追问、昵称、手动生成和新话术均使用原音加原话；不带旧裁剪、指令或曲线',async t=>{
  const {lib,upgrade,sample}=setup(t);upgrade();
  const calls=[];
  lib.pool.run=async req=>{calls.push(req);return req.warm?null:sample};
  const p={engine:'base',reference:lib.reference.id};
  await lib.warm(p);
  await lib.generate({...p,text:'欢迎先看看。'});
  assert.equal(lib.state.draft.mode,'transcript');
  for(const scene of ['quote','comment','reply','missing']){
    await lib.ephemeral({...p,scene,id:randomUUID(),refText:'',text:scene==='comment'?'小高':'小高，你这辆车大概在三万左右。'});
  }
  assert.equal(calls.length,6);
  for(const req of calls){
    assert.equal(req.refId,p.reference);assert.equal(req.refText,transcript);
    assert(!req.refWindow&&!req.maleProsody&&!req.text?.startsWith('('));
  }
  const wire=nativeRequest(calls[0],new Set(),id=>lib.referenceAudio(id));
  assert.equal(wire.refText,transcript);assert.deepEqual(Buffer.from(wire.refWav,'base64'),sample);
  assert.equal(lib.maleGuideFor(lib.options({...p,reference:lib.female.id})),null);
  lib.setReferenceText(p.reference,'我换了参考原话。');
  assert.equal(lib.maleGuideFor(lib.options(p)),null);
});
test('另一台电脑的自定义话术：同文一次生成，失败仍播原录音；重开后接着做，不占用试听稿',async t=>{
  const {add,lib,old,sample,upgrade,reopen}=setup(t);
  const a=add('welcome','只在这一台有。',{},false);
  add('intro',a.text,{},false);
  assert.equal(upgrade().remaining,2);
  const {task,changes}=worker(lib);
  let attempts=0;lib.pool.run=async()=>{attempts++;throw Error('声音异常或无声')};
  await task.run();await task.run();
  assert.equal(attempts,3);assert.equal(changes.length,0);
  assert.equal(lib.state.maleB.pending.length,2);assert.deepEqual(lib.audio(a.clip),old);
  const second=reopen(),retry=worker(second);
  const draft={clip:randomUUID(),text:'我的试听稿'};second.state.draft=draft;second.draftBytes=old;
  second.pool.run=async(req,priority)=>{assert.equal(priority,4);assert.equal(req.refText,transcript);attempts++;return sample};
  await retry.task.run();
  assert.equal(attempts,4);assert.equal(retry.changes.length,2);assert.equal(second.state.maleB.pending.length,0);
  assert.equal(second.state.draft.clip,draft.clip);assert.deepEqual(second.audio(draft.clip),old);
  for(const c of retry.changes)assert.deepEqual(second.audio(c.row.clip),sample);
});
test('进直播暂停重录；完成前手动删除或重新指定声源，不让旧任务回写',async t=>{
  const {add,lib,sample,upgrade,old}=setup(t);
  const a=add('intro','新话术一。',{},false),b=add('intro','新话术二。',{},false);
  upgrade();let live=true,n=0;
  const {task,changes}=worker(lib,()=>live);
  lib.runSpeech=async()=>{n++;return sample};
  await task.run();assert.equal(n,0);live=false;
  let interrupted=0;lib.cancelSpeech=()=>interrupted++;
  lib.runSpeech=async()=>{live=true;task.status();return sample};
  await task.run();assert.equal(interrupted,1);assert.equal(changes.length,0);assert.deepEqual(lib.audio(a.clip),old);
  live=false;
  lib.runSpeech=async()=>{lib.edit({scene:'intro',op:'remove',row:a.id});return sample};
  await task.run();assert.equal(changes.length,0);assert.equal(lib.state.scenes.intro.rows.length,1);
  lib.runSpeech=async()=>{lib.setReferenceText(lib.reference.id,'新的原话。');return sample};
  await task.run();assert.equal(changes.length,0);assert.deepEqual(lib.audio(b.clip),old);
});
test('只删除或替换待录话术时也清掉对应任务，重启后不再触发或恢复',t=>{
  const {lib,add,upgrade,reopen,old}=setup(t);
  const a=add('intro','本地旧文案甲。',{voiceGender:'male'},false);
  const b=add('intro','本地旧文案乙。',{voiceGender:'male'},false);
  assert.equal(upgrade().remaining,2);
  lib.edit({scene:'intro',op:'remove',row:a.id});
  assert.deepEqual(lib.store.read().maleB.pending.map(r=>r.id),[b.id]);
  const next=structuredClone(lib.state),edited=next.scenes.intro.rows[0];
  edited.clip=randomUUID();edited.text='后来亲自录的新话术。';
  lib.commit(next,new Map([[edited.clip,old]]));
  assert.deepEqual(lib.store.read().maleB.pending,[]);
  const second=reopen();
  assert.equal(second.installMaleB({isLive:()=>false}).remaining,0);
  assert(!second.redub);
  assert.deepEqual(second.state.scenes.intro.rows,[edited]);
});
test('只有程序更新包、无初始音频时可独立安装男声，不创建未选话术',t=>{
  const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'2cat-male-empty-'));
  const lib=new VoiceLibrary(folder);
  t.after(()=>{lib.close();fs.rmSync(folder,{recursive:true,force:true})});
  const sample=fs.readFileSync(fixture(folder,'source',3.2,123));
  assert.equal(lib.reference,null);
  const oldFemale=lib.female;
  const result=install(lib,()=>({transcript,read:key=>{assert.equal(key,'source');return {wav:sample,seconds:3.2}}}));
  assert.deepEqual(result,{installed:true,changed:0,remaining:0});
  assert.deepEqual(lib.referenceAudio(lib.reference.id),sample);
  assert.deepEqual(lib.female,oldFemale);
  assert(Object.values(lib.state.scenes).every(s=>s.rows.length===0));
});
test('未通过校验的外部包拒绝进入数据库',()=>{
  assert.equal(digest(transcript),preset.text);
  assert.throws(()=>parse(Buffer.from('not a voice pack'),{version:1,bytes:16,sha256:'invalid'}),/校验失败/);
});
if(fs.existsSync(path.resolve(__dirname,'../app/voice-defaults/male-b-v1.2cv'))){
  test('发布包逐条还原：源声和所有录音均与已确认的 SHA-256 一致',()=>{
    const pack=load();assert.equal(pack.transcript,transcript);
    const keys=[...pack.keys()];assert.equal(keys.length,161);
    for(const key of keys)assert(pack.read(key).seconds>0);
  });
}
