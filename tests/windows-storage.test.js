'use strict';
const {test} = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {configureWindowsStorage, resolveDataDirectory, initializePortableDatabase} = require('../portable-data');
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'valuation-path-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const install = path.join(tmp,'直播 估价'), directory = path.join(install,'data');
  fs.mkdirSync(install);
  const paths = {};
  const app = {setPath(k,v){paths[k]=v;},setAppLogsPath(v){paths.logs=v;}};
  return {tmp,install,directory,app,paths};
}
test('安装版根目录取自 exe，不由启动位置或便携环境变量决定；源码及 Mac 保持原规则',t=>{
  const {tmp,install,directory} = fixture(t);
  const ctx={platform:'win32',packaged:true,executable:path.join(install,'2CatPrice.exe'),projectRoot:tmp,portableDirectory:path.join(tmp,'elsewhere')};
  assert.equal(resolveDataDirectory(ctx),directory);
  assert.equal(resolveDataDirectory({...ctx,packaged:false}),path.join(tmp,'data'));
  assert.equal(resolveDataDirectory({...ctx,platform:'darwin',executable:path.join(install,'name.app','Contents','MacOS','name')}),directory);
});
test('路径集中、二次运行保留设置和用户库，两个安装相互隔离',t=>{
  const {tmp,directory,app,paths}=fixture(t);
  configureWindowsStorage(app,directory);
  assert.deepEqual(paths,{userData:path.join(directory,'electron-profile'),sessionData:path.join(directory,'electron-profile'),logs:path.join(directory,'logs'),crashDumps:path.join(directory,'crash-dumps'),temp:path.join(directory,'temp')});
  const marker=path.join(paths.userData,'Local State');fs.writeFileSync(marker,'persist');
  const seed=path.join(tmp,'seed.sqlite'),seedDB=new DatabaseSync(seed);
  seedDB.exec('create table own(value);');seedDB.close();
  const init=()=>initializePortableDatabase(directory,path.join(paths.userData,'legacy.sqlite'),seed);
  let db=new DatabaseSync(init());db.exec("insert into own values ('keep')");db.close();
  configureWindowsStorage(app,directory);
  assert.equal(fs.readFileSync(marker,'utf8'),'persist');
  db=new DatabaseSync(init());assert.equal(db.prepare('select value from own').get().value,'keep');db.close();
  const other=fixture(t);
  configureWindowsStorage(other.app,other.directory);
  assert.equal(fs.existsSync(path.join(other.paths.userData,'Local State')),false);
  for(const p of new Set([directory,...Object.values(paths)]))assert.ok(!fs.readdirSync(p).some(n=>n.startsWith('.write-test-')));
});
test('路径冲突时停止，不覆盖已有文件，也不启用部分路径',t=>{
  const {directory,app,paths}=fixture(t);fs.mkdirSync(directory);
  const occupied=path.join(directory,'logs');fs.writeFileSync(occupied,'keep');
  assert.throws(()=>configureWindowsStorage(app,directory));
  assert.equal(fs.readFileSync(occupied,'utf8'),'keep');assert.deepEqual(paths,{});
});
test('data 或配置目录被重定向到安装目录外时不在外面落文件',t=>{
  for(const leaf of ['', 'electron-profile']){
    const {tmp,directory,app,paths}=fixture(t),outside=path.join(tmp,'outside');fs.mkdirSync(outside);
    if(leaf)fs.mkdirSync(directory);
    fs.symlinkSync(outside,path.join(directory,leaf),process.platform==='win32'?'junction':'dir');
    assert.throws(()=>configureWindowsStorage(app,directory),/安装位置之外/);
    assert.deepEqual(fs.readdirSync(outside),[]);assert.deepEqual(paths,{});
  }
});
