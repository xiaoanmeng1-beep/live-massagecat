'use strict';
const t=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),p=require('node:path'),os=require('node:os');
const {DataStore}=require('../data-store'),{QuoteBoard}=require('../live-board'),h=require('../live-board-history');
const turn=()=>new Promise(r=>setImmediate(r));
t('保存常见款的估价标注，重开仍能区分推定款和观众明确指定的款',()=>{
 const store=new DataStore(':memory:');
 try{
  const assumedModel='2022款途观L 330';
  h.save(store,[{...job(2),low:2,high:3,assumedModel,seriesOptions:{base:'途观',choices:['途观L','途观X']}},{...job(1),low:2,high:3}]);
  const restored=h.load(store);
  a.equal(restored[0].assumedModel,assumedModel);
  a.equal(restored[0].seriesOptions,undefined);a.equal(restored[1].assumedModel,undefined);
 }finally{store.db.close()}
});
t('报价先保存、头像后到：恢复同一房间同一条记录，不按名字补图',ctx=>{
 const dir=fs.mkdtempSync(p.join(os.tmpdir(),'board-late-'));
 const store=new DataStore(p.join(dir,'db.sqlite'));
 ctx.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true})});
 const id=store.saveLiveComment({room:'r',name:'观众',text:'车型',receivedAt:1});
 const q={...job(id),low:2,high:3,photo:'car-silhouette.svg'};
 h.save(store,[q]);const url='https://p3.douyinpic.com/aweme-avatar/later.jpg';
 store.db.prepare('update live_comments set avatar_url=? where id=?').run(url,id);
 a.equal(h.load(store)[0].avatar,url);
 h.save(store,[{...q,room:'other'}]);a.ok(!h.load(store)[0].avatar);
});
function job(id){return {id,eventId:'msg'+id,room:'r',name:'观众',seriesName:'威驰',car:'威驰 自动挡',input:{modelId:String(id),registration:'2017-01',mileage:12,cityId:'20',provinceId:'20'}}}
t('重开同一 SQLite 恢复上次五张真实卡，不发语音、不重询、不恢复排队，下一笔只发一次',async ctx=>{
 const dir=fs.mkdtempSync(p.join(os.tmpdir(),'board-hist-')),file=p.join(dir,'data.sqlite');ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=new DataStore(file),requested=[],spoken=[];const boot=()=>new QuoteBoard({restored:h.load(db,p.join(dir,'no.log')),holdMs:0,
  quote:async input=>{requested.push(input.modelId);return {ok:true,prices:{good:{low:+input.modelId,high:+input.modelId+.25}},vehicle:{imageUrl:'https://example.com/car.jpg'}}},
  completed:(j,rows)=>{spoken.push(j.id);h.save(db,rows)}});
 let b=boot();a.deepEqual(b.snapshot().history,[]);
 for(let id=1;id<=7;id++){b.add(job(id));await turn()}a.deepEqual(spoken,[1,2,3,4,5,6,7]);db.db.close();
 db=new DataStore(file);try{requested=[];spoken=[];b=boot();const s=b.snapshot();a.deepEqual(s.history.map(j=>j.id),[7,6,5,4,3]);a.equal(s.history[0].photo,'https://example.com/car.jpg');a.equal(s.history[0].high,7.25);
 a.deepEqual(s.pending,[]);a.equal(s.current,null);b.publish();await turn();a.deepEqual(requested,[]);a.deepEqual(spoken,[]);
 a.ok(b.add({...job(7),id:8,eventId:'new'}));await turn();a.deepEqual(spoken,[8]);a.deepEqual(b.snapshot().history.map(j=>j.id),[8,7,6,5,4]);
 b.quote=async()=>({ok:false});b.add(job(9));await turn();a.deepEqual(h.load(db).map(j=>j.id),[8,7,6,5,4]);
 }finally{db.db.close()}
});
t('只有缓存或普通评论，没有成功派发的报价，不回填成历史卡',ctx=>{
 const dir=fs.mkdtempSync(p.join(os.tmpdir(),'oldboard-'));ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const log=p.join(dir,'runtime.log');fs.writeFileSync(log,JSON.stringify({message:'瓜子车商报价已取得 {"modelId":"111"}',time:1})+'\n');
 a.deepEqual(h.recover({},log),[]);a.deepEqual(h.recover({},log+'.missing'),[]);
});

t('瓜子 URL 离线恢复：主卡及四张历史卡按各自原地址读取；新报价下移、再重启不把图片写回快照',async ctx=>{
  const dir=fs.mkdtempSync(p.join(os.tmpdir(),'board-local-photos-')),file=p.join(dir,'db.sqlite');ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let db=new DataStore(file);
  ctx.after(()=>db.db.close());
  const image=n=>'data:image/png;base64,'+Buffer.from('raster'+n).toString('base64');
  const urls=Array.from({length:6},(_,i)=>'https://image-pub.guazistatic.com/'+i+'.jpg');
  const idx=[0,1,0,3,4];
  for(const i of new Set([...idx,5]))db.saveVehiclePhoto({imageUrl:urls[i],imageData:image(i)});
  const rows=idx.map((i,n)=>({...job(n+1),photo:urls[i],low:1+n,high:2+n}));
  h.save(db,rows);db.db.close();db=new DataStore(file);
  const saved=()=>db.getSetting('live.board.completed.v1',[]);
  const restored=h.load(db),shown=restored.map(c=>c.photo);
  a.deepEqual(shown,idx.map(image));a.deepEqual(saved().map(r=>r.photo),idx.map(i=>urls[i]));
  const b=new QuoteBoard({restored,holdMs:0,readCachedPhoto:url=>db.getVehiclePhoto(url),
    quote:async()=>({ok:true,prices:{good:{low:2,high:3}},vehicle:{imageUrl:urls[5]}}),
    completed:(_card,cards)=>h.save(db,cards)});
  b.add(job(6));await turn();
  const next=[5,...idx.slice(0,4)];
  a.deepEqual(b.snapshot().history.map(c=>c.photo),next.map(image));
  a.deepEqual(saved().map(c=>c.photo),next.map(i=>urls[i]));
  a.deepEqual(h.load(db).map(c=>c.photo),next.map(image));
});
t('老快照的内嵌车图不二次查询；缺图、缓存不可用只影响本图，不串车或丢报价',()=>{
  const {boardPhoto}=require('../vehicle-photos'),inline='data:image/webp;base64,YWJj',url='https://image-pub.guazistatic.com/no.jpg';
  let reads=0;const miss=()=>{reads++;return null};
  a.equal(boardPhoto(inline,miss).photo,inline);a.equal(boardPhoto(null,miss).photo,'car-silhouette.svg');a.equal(reads,0);
  a.deepEqual(boardPhoto(url,miss),{photo:url});a.equal(reads,1);
  for(const lookup of [()=>{throw Error('缓存暂不可读')},()=>({imageData:'data:text/plain;base64,YWJj'})])a.deepEqual(boardPhoto(url,lookup),{photo:url});
});
