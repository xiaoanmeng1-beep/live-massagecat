'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),z=require('node:zlib'),crypto=require('node:crypto');
const {DataStore}=require('../data-store'),{QuoteLearning}=require('../quote-learning');
const {encode,decode,activate,readFile,saveFile}=require('../quote-model-file');
const {registerQuoteModelIpc}=require('../quote-model-ipc');
const at=Date.UTC(2026,10,29),input={registration:'2018-06',mileage:8},v={name:'2.0T 自动',catalogPrice:'22万',brandName:'品牌甲',seriesName:'车系甲'};
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'估价模型 '));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new DataStore(path.join(root,'valuation.sqlite'));t.after(()=>store.db.close());
  return {root,store,m:new QuoteLearning(store)};
}
function learn(m,id,i=0){return m.observe({...v,seriesName:i%2?v.seriesName:'车系乙'},{...input,mileage:6+i/20},
  {ok:true,fetchedAt:at+i,prices:{good:{low:4+i%5,high:6+i%7+2}}},id);}
function pred(m){return [v,{...v,seriesName:'未见的车系'},{...v,brandName:'未见品牌',seriesName:'新车'}].flatMap(x=>
  ['predict','predictCandidate','predictDirect','predictLegacy'].map(name=>{const p=m[name](x,input,at+10000);return (typeof p==='number'?[p]:[p.low,p.high]).map(n=>n.toFixed(8))}));}
test('A → B → A，模型离线预测一致、可继续学、不重复学、重启后仍在',async t=>{
  const a=fixture(t),b=fixture(t);
  for(let i=0;i<70;i++)learn(a.m,'共同-'+i,i);
  b.store.setSetting('voice.test','不导出不覆盖');
  const file=path.join(a.root,'随身.qmodel');await saveFile(file,await encode(a.m));
  activate(b.m,await readFile(file));
  assert.deepEqual(pred(a.m),pred(b.m));assert.deepEqual(b.m.state,a.m.state);
  assert.equal(b.store.getSetting('voice.test'), '不导出不覆盖');
  assert.equal(learn(b.m,'共同-2',2),false);
  const restart=new QuoteLearning(b.store);assert.deepEqual(pred(restart),pred(a.m));
  assert.ok(learn(restart,'B-新增',99));await saveFile(file,await encode(restart));
  activate(a.m,await readFile(file));assert.equal(a.m.refs.rows.size,71);
  assert.deepEqual(pred(a.m),pred(restart));assert.ok(learn(a.m,'A-接着学',103));
  assert.equal(new QuoteLearning(a.store).refs.rows.size,72);
  for(const table of ['shadow_interval_v3','shadow_comparables_v4'])assert.ok(b.store.db.prepare('select count(*) n from '+table).get().n>0);
});
test('损坏、版本不匹配、参数异常均不进入本机，写入故障回滚全部学习表',async t=>{
  const a=fixture(t),b=fixture(t);learn(a.m,'incoming');learn(b.m,'original');
  const bytes=await encode(a.m),header=Buffer.from('2CAT-QMODEL\n');
  const corrupt=Buffer.from(bytes);corrupt[header.length]^=1;await assert.rejects(decode(corrupt),/校验/);
  const data=JSON.parse(z.gunzipSync(bytes.subarray(header.length+32)));
  const rewrite=()=>{const raw=Buffer.from(JSON.stringify(data));return Buffer.concat([header,crypto.createHash('sha256').update(raw).digest(),z.gzipSync(raw)]);};
  data.format='future';await assert.rejects(decode(rewrite()),/版本/);
  data.format='2CatPrice/quote-model/1';data.lower.xx.pop();await assert.rejects(decode(rewrite()),/无效/);
  b.store.db.exec("CREATE TRIGGER fail BEFORE INSERT ON shadow_samples BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  const ready=await decode(bytes);assert.throws(()=>activate(b.m,ready),/rollback/);
  assert.ok(b.m.refs.rows.has('original'));assert.ok(new QuoteLearning(b.store).refs.rows.has('original'));
  await assert.rejects(saveFile(b.store.file,bytes),/qmodel/);
});
test('按钮流程可取消，切换前备份可恢复，不能并发切换、不能从别的窗口发起',async t=>{
  const a=fixture(t),b=fixture(t);learn(a.m,'外部');learn(b.m,'本机');
  const file=path.join(a.root,'carry.qmodel');await saveFile(file,await encode(a.m));
  const handlers={},wc={mainFrame:{}},event={sender:wc,senderFrame:wc.mainFrame};let response=0;
  const dialog={showOpenDialog:async()=>({filePaths:[file]}),showMessageBox:async()=>({response}),showSaveDialog:async()=>({canceled:true})};
  registerQuoteModelIpc({handle:(k,fn)=>handlers[k]=fn},dialog,()=>({webContents:wc}),b.m,b.root);
  await assert.rejects(handlers['quote-model:import']({sender:{}}),/主窗口/);
  const call=()=>handlers['quote-model:import'](event),pending=call();
  await assert.rejects(call(),/正在处理/);assert.ok((await pending).canceled);assert.ok(b.m.refs.rows.has('本机'));
  response=1;const r=await call();assert.equal(r.count,1);assert.ok(r.backup.startsWith(path.join(b.root,'model-backups')));
  assert.ok((await readFile(r.backup)).refs.rows.has('本机'));assert.ok(b.m.refs.rows.has('外部'));
  assert.ok((await handlers['quote-model:export'](event)).canceled);
});
