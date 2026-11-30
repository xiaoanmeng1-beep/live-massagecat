'use strict';
const fs = require('node:fs'), path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {promisify} = require('node:util');
const gzip=promisify(require('node:zlib').gzip), gunzip=promisify(require('node:zlib').gunzip);
const {RetentionShadow} = require('./quote-retention');
const {IntervalShadow} = require('./quote-interval');
const {ComparableQuotes} = require('./quote-comparables');
const {MAX_SAMPLES} = require('./quote-learning');

// A version identifies the feature encoding, all three regression heads, references
// and training schema. Import data, never SQL/JS or arbitrary app_settings.
const format='2CatPrice/quote-model/1', extension='qmodel', maxBytes=96*1024*1024;
const key='shadow.regression.v1';
const tables = [
  ['shadow_samples','sample_key,observed_at,features,actual_low,actual_high,predicted_mid,relative_error'],
  ['shadow_retention_v2','sample_key,make,series,predicted_mid'],
  ['shadow_interval_v3','sample_key,low,high,v1_low,v1_high,v2_low,v2_high'],
  ['shadow_comparables_v4','sample_key,low,high,novel_model,novel_family']
];
function ok(value) { if(!value)throw Error('估价模型文件结构或参数无效，本机模型未切换'); }
const num=Number.isFinite, count=n=>Number.isSafeInteger(n)&&n>=0;
const vec=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(num);
const text=s=>typeof s==='string'&&s.length<=4096;
const stats=g=>[g.n,[...g.x],g.y];
function packHead(h){
  return {count:h.count,xx:[...h.xx],xy:[...h.xy],groups:Array.from(h.makes,([name,g])=>
    [name,stats(g),Array.from(g.families,([n,f])=>[n,stats(f)])])};
}
function loadHead(h,data,n){
  const d=h.xy.length;
  ok(data?.count===n&&vec(data.xx,d*d)&&vec(data.xy,d)&&Array.isArray(data.groups)&&data.groups.length<=n);
  const group=a=>{ok(Array.isArray(a)&&a.length===3&&count(a[0])&&a[0]>0&&a[0]<=n&&vec(a[1],d)&&num(a[2]));
    return {n:a[0],x:Float64Array.from(a[1]),y:a[2]};};
  h.count=n;h.xx.set(data.xx);h.xy.set(data.xy);
  let total=0;
  for(const [make,s,families] of data.groups){
    ok(text(make)&&!h.makes.has(make)&&Array.isArray(families));
    const g=group(s);total+=g.n;ok(total<=n&&families.length<=g.n);
    g.families=new Map();h.makes.set(make,g);let subtotal=0;
    for(const [name,f] of families){ok(text(name)&&!g.families.has(name));const row=group(f);subtotal+=row.n;ok(subtotal<=g.n);g.families.set(name,row);}
  }
  if(n>=30){h.fit();ok(h.beta.every(num));}
}
function capture(m){
  const rows=tables.map(([table,cols])=>{
    const q=m.store.db.prepare('SELECT '+cols+' FROM '+table+' ORDER BY rowid');q.setReturnArrays(true);return q.all();
  });
  return {format,created:new Date().toISOString(),legacy:m.state,
    midpoint:packHead(m.candidate),lower:packHead(m.interval.lower),upper:packHead(m.interval.upper),
    spread:m.interval.spreadSum,rows};
}
function prepare(p){
  if(p?.format!==format)throw Error('不是支持的估价模型版本');
  ok(Array.isArray(p.rows)&&p.rows.length===4&&p.rows.every(t=>Array.isArray(t)&&t.length<=MAX_SAMPLES));
  const [samples,names,v3,v4]=p.rows, n=samples.length;
  const state=p.legacy;
  ok(vec(state?.weights,48)&&vec(state.matrix,48*48)&&count(state.count)&&state.count>=n&&num(state.error)&&num(state.width));
  ok(num(p.spread)&&names.length===n);
  const refs=new ComparableQuotes(), labels=new Map();
  for(const row of names){
    ok(Array.isArray(row)&&row.length===4&&text(row[0])&&text(row[1])&&text(row[2])&&(row[3]===null||num(row[3]))&&!labels.has(row[0]));
    labels.set(row[0],row);
  }
  for(const row of samples){
    ok(Array.isArray(row)&&row.length===7);
    const [id,at,xJSON,lo,hi,pred,err]=row,label=labels.get(id);
    ok(text(id)&&label&&!refs.rows.has(id)&&count(at)&&typeof xJSON==='string'&&num(lo)&&num(hi)&&lo>0&&hi>=lo
      &&[pred,err].every(v=>v===null||num(v)));
    const x=JSON.parse(xJSON);ok(vec(x,48));
    refs.remember(id,x,label[1],label[2],lo,hi,at);
  }
  for(const [table,len] of [[v3,7],[v4,5]]){
    const seen=new Set();
    for(const row of table){
      ok(Array.isArray(row)&&row.length===len&&refs.rows.has(row[0])&&!seen.has(row[0]));seen.add(row[0]);
      ok(row.slice(1,len===5?3:7).every(num));
      if(len===5)ok(row.slice(3).every(v=>v===null||v===1||v===0));
    }
  }
  const candidate=new RetentionShadow(),interval=new IntervalShadow();
  loadHead(candidate,p.midpoint,n);loadHead(interval.lower,p.lower,n);loadHead(interval.upper,p.upper,n);
  interval.spreadSum=p.spread;
  return {p,state,candidate,interval,refs};
}
function activate(m,ready){
  const {p,state,candidate,interval,refs}=ready,db=m.store.db;
  m.store.transaction(()=>{
    for(const [table] of [...tables].reverse())db.exec('DELETE FROM '+table);
    tables.forEach(([table,cols],i)=>{
      const q=db.prepare('INSERT INTO '+table+' ('+cols+') VALUES ('+cols.split(',').map(()=>'?').join(',')+')');
      for(const row of p.rows[i])q.run(...row);
    });
    m.store.setSetting(key,state);
    m.store.setSetting('shadow.portable.backfillSince',Date.now());
  });
  Object.assign(m,{state,candidate,interval,refs});
}
const digest=buf=>createHash('sha256').update(buf).digest();
const magic=Buffer.from('2CAT-QMODEL\n');
async function encode(m){
  const raw=Buffer.from(JSON.stringify(capture(m)));ok(raw.length<=maxBytes);
  return Buffer.concat([magic,digest(raw),await gzip(raw,{level:1})]);
}
async function decode(bytes){
  ok(bytes.length<=maxBytes&&bytes.subarray(0,magic.length).equals(magic));
  const raw=await gunzip(bytes.subarray(magic.length+32),{maxOutputLength:maxBytes});
  if(!bytes.subarray(magic.length,magic.length+32).equals(digest(raw)))throw Error('模型校验失败，文件可能损坏');
  return prepare(JSON.parse(raw.toString('utf8')));
}
async function saveFile(file,bytes){
  if(path.extname(file).toLowerCase()!==('.'+extension))throw Error('请选择 .qmodel 文件，其他文件不会被覆盖');
  const tmp=path.join(path.dirname(file),'.qmodel-'+randomUUID()+'.tmp');
  const fd=await fs.promises.open(tmp,'wx',0o600);
  try{
    try{await fd.writeFile(bytes);await fd.sync();}finally{await fd.close();}
    await fs.promises.rename(tmp,file);
  }finally{await fs.promises.rm(tmp,{force:true});}
}
async function readFile(file){
  const fd=await fs.promises.open(file,'r');
  try{
    const st=await fd.stat();ok(st.isFile()&&st.size<=maxBytes);
    const bytes=Buffer.alloc(st.size);
    let n=0;while(n<bytes.length){const {bytesRead:got}=await fd.read(bytes,n,bytes.length-n,n);ok(got>0);n+=got;}
    return decode(bytes);
  }finally{await fd.close();}
}
module.exports={encode,decode,activate,saveFile,readFile,extension,tables};
