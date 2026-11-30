// Read-only live SQLite snapshot; exports only learning state, never account/voice data.
// Usage: node scripts/export-quote-model.cjs
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const {DataStore}=require('../data-store'),{QuoteLearning}=require('../quote-learning');
const {encode,decode,saveFile,readFile,activate,tables}=require('../quote-model-file');
async function main(){
  const dir=path.resolve(__dirname,'../data');
  const src=new DatabaseSync(path.join(dir,'valuation.sqlite'),{readOnly:true});
  const scratch=new DataStore(':memory:'),target=new DataStore(':memory:');
  try{
    new QuoteLearning(scratch);
    src.exec('BEGIN');
    try{
      scratch.transaction(()=>{
        for(const [table,columns] of tables){
          const r=src.prepare('SELECT '+columns+' FROM '+table+' ORDER BY rowid');r.setReturnArrays(true);
          const ins=scratch.db.prepare('INSERT INTO '+table+' ('+columns+') VALUES ('+columns.split(',').map(()=>'?').join(',')+')');
          for(const row of r.iterate())ins.run(...row);
        }
        const row=src.prepare("SELECT value FROM app_settings WHERE key='shadow.regression.v1'").get();
        if(row)scratch.setSetting('shadow.regression.v1',JSON.parse(row.value));
      });
    }finally{src.exec('ROLLBACK');src.close();}
    const m=new QuoteLearning(scratch),other=new QuoteLearning(target),bytes=await encode(m);
    activate(other,await decode(bytes));
    const at=Date.now(),rows=[...m.refs.rows.values()];
    for(const row of rows.filter((_,i)=>i%Math.max(1,Math.floor(rows.length/16))===0)){
      const predict=a=>a.refs.predict(a.interval,row.x,row.make,row.series,at);
      assert.deepEqual(predict(m),predict(other));
    }
    const out=path.join(dir,'model-exports');fs.mkdirSync(out,{recursive:true});
    const file=path.join(out,'估价学习模型-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8)+'.qmodel');
    await saveFile(file,bytes);
    assert.equal((await readFile(file)).refs.rows.size,rows.length);
    console.log(JSON.stringify({file,bytes:bytes.length,samples:rows.length}));
  }finally{scratch.db.close();target.db.close();if(src.isOpen)src.close();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
