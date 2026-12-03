'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const TABLES=['brands','series','models','provinces','cities'];
const quote=s=>"'"+String(s).replaceAll("'","''")+"'";

function publicSeed(source,destination){
  if(path.resolve(source)===path.resolve(destination))throw Error('Source and destination must differ');
  fs.mkdirSync(path.dirname(destination),{recursive:true});
  const tmp=destination+'.building';
  if(fs.existsSync(tmp))fs.unlinkSync(tmp);
  const db=new DatabaseSync(tmp),counts={};
  try{
    db.exec('ATTACH DATABASE '+quote('file:'+path.resolve(source)+'?mode=ro')+' AS source');
    db.exec('BEGIN');
    for(const table of TABLES){
      const row=db.prepare("SELECT sql FROM source.sqlite_master WHERE type='table' AND name=?").get(table);
      if(!row)throw Error('Missing catalog table: '+table);
      db.exec(row.sql);
      db.exec('INSERT INTO main.'+table+' SELECT * FROM source.'+table+' ORDER BY rowid');
      counts[table]=db.prepare('SELECT count(*) AS n FROM main.'+table).get().n;
      for(const index of db.prepare("SELECT sql FROM source.sqlite_master WHERE type='index' AND sql IS NOT NULL AND tbl_name=?").all(table))db.exec(index.sql);
    }
    db.exec('CREATE TABLE metadata (key TEXT PRIMARY KEY, updated_at INTEGER NOT NULL)');
    db.exec("INSERT INTO metadata SELECT key,updated_at FROM source.metadata WHERE key IN ('regions','verified-catalog-additions') OR key LIKE 'brands:%' OR key LIKE 'series:%' OR key LIKE 'models:%'");
    db.exec('COMMIT');
    if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('Catalog check failed');
  }finally{db.close();}
  fs.renameSync(tmp,destination);
  return counts;
}
module.exports={publicSeed,TABLES};
