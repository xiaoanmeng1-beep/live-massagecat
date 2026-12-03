'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {publicSeed,TABLES}=require('../build/mac/public-seed.cjs');
test('Mac public seed includes only catalog and catalog timestamps, preserving the source',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mac-public-seed-'));
  try{
    const source=path.join(dir,'source.sqlite'),dest=path.join(dir,'public.sqlite'),db=new DatabaseSync(source);
    for(const t of TABLES){db.exec('CREATE TABLE '+t+' (id TEXT PRIMARY KEY,name TEXT)');db.prepare('INSERT INTO '+t+' VALUES (?,?)').run('1','catalog');}
    db.exec("CREATE TABLE metadata (key TEXT PRIMARY KEY,updated_at INTEGER);INSERT INTO metadata VALUES ('regions',1),('models:passenger:1:1',2),('service-accounts:initialized',3);");
    for(const t of ['service_accounts','app_settings','voice_source','voice_catalog','live_comments','quotes']){
      db.exec('CREATE TABLE '+t+' (value TEXT)');db.prepare('INSERT INTO '+t+' VALUES (?)').run('private-fixture-'+t);
    }
    db.close();const before=fs.readFileSync(source);
    publicSeed(source,dest);assert.ok(fs.readFileSync(source).equals(before));
    const out=new DatabaseSync(dest,{readOnly:true});
    assert.deepEqual(out.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r=>r.name),[...TABLES,'metadata'].sort());
    assert.deepEqual(out.prepare('SELECT key FROM metadata ORDER BY key').all().map(r=>r.key),['models:passenger:1:1','regions']);
    out.close();assert.ok(!fs.readFileSync(dest).includes(Buffer.from('private-fixture')));
    assert.throws(()=>publicSeed(source,source),/must differ/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
