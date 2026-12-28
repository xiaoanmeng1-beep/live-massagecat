'use strict';
const {DatabaseSync}=require('node:sqlite');
class VoiceStore{
  constructor(file){
    this.file=file;this.db=new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS app_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS voice_source(slot INTEGER PRIMARY KEY CHECK(slot=1),id TEXT NOT NULL UNIQUE,name TEXT NOT NULL,seconds REAL NOT NULL,ref_text TEXT NOT NULL DEFAULT '',wav BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS voice_scene_audio(clip TEXT PRIMARY KEY,wav BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS voice_catalog(slot INTEGER PRIMARY KEY CHECK(slot=1),json TEXT NOT NULL);`);
  }
  // Old Windows builds accepted "2" without running two jobs. Do not turn
  // that stale value into an opt-in on upgrade. Keep macOS preferences intact.
  channelKey(){return process.platform==='win32'?'voice.windowsBatchLimit':'voice.maxChannels'}
  channelLimit(){return this.db.prepare("SELECT value FROM app_settings WHERE key=?").get(this.channelKey())?.value==='2'?2:1}
  windowsGpuEngine(){
    const value=this.db.prepare("SELECT value FROM app_settings WHERE key='voice.windowsGpuEngine'").get()?.value;
    return value==='legacy'?'legacy':'optimized';
  }
  saveWindowsGpuEngine(value){
    if(!['legacy','optimized'].includes(value))throw Error('未知的显卡引擎');
    this.db.prepare("INSERT INTO app_settings(key,value) VALUES('voice.windowsGpuEngine',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(value);
  }
  hasVehiclePrefix(text){
    const word=text.match(/^[\p{L}\p{N}·-]+/u)?.[0].toLowerCase();
    if(!word||word.length<2)return false;
    const names=this.knownVehicleNames();
    for(let n=2;n<=word.length;n++)if(names.has(word.slice(0,n)))return true;
    return false;
  }
  knownVehicleNames(){
    // Voice-only installations need no vehicle seed. Load the local names
    // lazily, once, and only for an otherwise ambiguous short year.
    if(!this.vehicleNames){
      const names=new Set();
      for(const table of ['brands','series']){
        if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
        for(const {name} of this.db.prepare('SELECT name FROM '+table).iterate()){
          if(name?.length>=2)names.add(name.toLowerCase());
        }
      }
      this.vehicleNames=names;
    }
    return this.vehicleNames;
  }
  saveChannelLimit(n){
    if(n!==1&&n!==2)throw Error('合成通道数只能选 1 或 2');
    this.db.prepare("INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(this.channelKey(),String(n));
  }
  read(){const r=this.db.prepare('SELECT json FROM voice_catalog WHERE slot=1').get();return r?JSON.parse(r.json):null}
  source(){return this.db.prepare('SELECT id,name,seconds,ref_text AS refText FROM voice_source WHERE slot=1').get()||null}
  replaceSource(id,name,seconds,wav,refText=''){this.db.prepare("INSERT INTO voice_source VALUES(1,?,?,?,?,?) ON CONFLICT(slot) DO UPDATE SET id=excluded.id,name=excluded.name,seconds=excluded.seconds,ref_text=excluded.ref_text,wav=excluded.wav").run(id,name,seconds,refText,wav)}
  sourceText(id,text){return this.db.prepare('UPDATE voice_source SET ref_text=? WHERE slot=1 AND id=?').run(text,id).changes===1}
  sourceAudio(id){const r=this.db.prepare('SELECT wav FROM voice_source WHERE slot=1 AND id=?').get(id);if(!r)throw Error('参考录音已更换');return Buffer.from(r.wav)}
  audio(id){const r=this.db.prepare('SELECT wav FROM voice_scene_audio WHERE clip=?').get(id);if(!r)throw Error('这条语音已失效');return Buffer.from(r.wav)}
  save(state,lookup,guard){
    const ids=new Set(Object.values(state.scenes).flatMap(s=>s.rows.map(r=>r.clip)));
    this.db.exec('BEGIN IMMEDIATE');
    try{
      guard?.();
      const stored=new Set(this.db.prepare('SELECT clip FROM voice_scene_audio').all().map(r=>r.clip));
      const put=this.db.prepare('INSERT INTO voice_scene_audio(clip,wav) VALUES(?,?)'),drop=this.db.prepare('DELETE FROM voice_scene_audio WHERE clip=?');
      for(const id of ids)if(!stored.has(id))put.run(id,lookup(id));
      for(const id of stored)if(!ids.has(id))drop.run(id);
      this.db.prepare('INSERT INTO voice_catalog VALUES(1,?) ON CONFLICT(slot) DO UPDATE SET json=excluded.json').run(JSON.stringify({...state,draft:null}));
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }
  close(){this.db.close()}
}
module.exports=VoiceStore;
