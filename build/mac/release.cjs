'use strict';
// Public Apple Silicon app: committed source and catalog-only seed. No live profile/model data.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),ref=process.env.RELEASE_REF||'HEAD';
const git=(...args)=>execFileSync('git',args,{cwd:root,maxBuffer:64*1024*1024});
const pkg=JSON.parse(git('show',ref+':package.json'));
const dist=path.join(root,'dist'),work=path.join(dist,'mac-release',pkg.version),source=path.join(work,'source');
const sourceFile=process.env.SEED_SOURCE||path.join(root,'data/valuation.sqlite');
const run=(cmd,args)=>execFileSync(cmd,args,{cwd:root,stdio:'inherit'});
async function main(){
  assert.equal(process.platform,'darwin');assert.equal(process.arch,'arm64');
  fs.mkdirSync(source,{recursive:true});
  const files=new Set([...pkg.build.files.filter(f=>!f.includes('*')),
    ...git('ls-tree','-r','--name-only',ref,'--','integrations/douyin-im').toString().trim().split('\n').filter(Boolean),
    ...git('ls-tree','-r','--name-only',ref,'--','app').toString().trim().split('\n').filter(f=>!f.includes('.sqlite'))]);
  // Start fresh in this generated directory; nothing in the running installation is touched.
  fs.rmSync(source,{recursive:true,force:true});fs.mkdirSync(source,{recursive:true});
  for(const f of files){const dest=path.join(source,f);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,git('show',ref+':'+f));}
  const voices=require('../release-voice.cjs');voices.stage(source);
  if(fs.existsSync(path.join(source,'integrations/douyin-im/go.mod')))
    run(process.execPath,[path.join(root,'scripts/build-douyin-im.cjs'),'--source',path.join(source,'integrations/douyin-im'),'--out',path.join(source,'app/douyin-im/darwin-arm64/notifier')]);
  const liveBinary='app/douyin-live/darwin-arm64/collector';
  if(files.has('douyin-direct.mjs')){
    const liveDir=path.join(work,'live-source');
    fs.rmSync(liveDir,{recursive:true,force:true});fs.mkdirSync(liveDir,{recursive:true});
    for(const f of git('ls-tree','-r','--name-only',ref,'--','integrations/douyin-live').toString().split('\n').filter(Boolean)){
      const dest=path.join(liveDir,path.relative('integrations/douyin-live',f));
      fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,git('show',ref+':'+f));
    }
    run(process.execPath,[path.join(root,'scripts/build-douyin-live.cjs'),'--platform','darwin','--arch','arm64','--source',liveDir,'--out',path.join(source,liveBinary)]);
  }
  const counts=require('./public-seed.cjs').publicSeed(sourceFile,path.join(source,'app/catalog-seed.sqlite'));
  const dependencies=Object.fromEntries(['@paper-design/shaders','pinyin-pro'].map(n=>[n,pkg.dependencies[n]]));
  for(const name of Object.keys(dependencies)){
    const target=path.join(source,'node_modules',name);fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.cpSync(path.join(root,'node_modules',name),target,{recursive:true,dereference:true});
  }
  fs.writeFileSync(path.join(source,'package.json'),JSON.stringify({name:pkg.name,version:pkg.version,main:'main.js',private:true,
    description:'2CatPrice live valuation',author:'2CatPrice',dependencies},null,2));
  const {build,Platform,Arch}=require('electron-builder');
  await build({projectDir:source,targets:Platform.MAC.createTarget(['dir'],Arch.arm64),publish:'never',config:{
    appId:pkg.build.appId,productName:pkg.build.productName,directories:{output:path.join(work,'output')},
    electronVersion:require('electron/package.json').version,electronDist:path.join(root,'node_modules/electron/dist'),
    // Native SQLite ATTACH needs a real seed path, not Electron's virtual ASAR filesystem.
    // Keep all app resources as ordinary files; the Python worker also runs directly here.
    npmRebuild:false,files:['**/*'],asar:false,
    mac:{icon:path.join(root,'build/icon.icns'),category:'public.app-category.utilities',identity:null,hardenedRuntime:false}
  }});
  const app=path.join(work,'output/mac-arm64/2CatPrice.app');
  run('codesign',['--force','--deep','--sign','-',app]);
  run('codesign',['--verify','--deep','--strict',app]);
  const resources=path.join(app,'Contents/Resources/app');
  if(files.has('douyin-direct.mjs')){
    fs.accessSync(path.join(resources,liveBinary),fs.constants.X_OK);
    fs.accessSync(path.join(resources,path.dirname(liveBinary),'licenses.txt'));
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(resources,'package.json'))).version,pkg.version);
  for(const f of files)assert.ok(fs.readFileSync(path.join(resources,f)).equals(git('show',ref+':'+f)),f);
  voices.read(fs.readFileSync(path.join(source,voices.manifest)),path.join(resources,voices.asset));
  for(const f of ['resident.py','reference_cache.py'])assert.ok(fs.existsSync(path.join(resources,'app/tts',f)));
  for(const f of ['data','app/installed-defaults.js','feishu-alerts.json','app/voice-health-view.js'])assert.ok(!fs.existsSync(path.join(resources,f)));
  const {DataStore}=require(path.join(resources,'data-store.js'));
  const probe=new DataStore(':memory:');
  try{probe.mergeCatalogFrom(path.join(resources,'app/catalog-seed.sqlite'));assert.equal(probe.db.prepare('SELECT count(*) AS n FROM models').get().n,counts.models);}
  finally{probe.db.close();}
  const media=path.join(work,'media');fs.rmSync(media,{recursive:true,force:true});fs.mkdirSync(media);
  const {copyBundle,verifyBundleLinks}=require('./copy-bundle.cjs');
  copyBundle(app,path.join(media,'2CatPrice.app'));
  run('codesign',['--verify','--deep','--strict',path.join(media,'2CatPrice.app')]);
  fs.copyFileSync(path.join(__dirname,'INSTALL-zh.txt'),path.join(media,'安装说明.txt'));
  const file=path.join(dist,'2CatPrice-'+pkg.version+'-mac-arm64.dmg');
  run('hdiutil',['create','-volname','2CatPrice '+pkg.version,'-srcfolder',media,'-ov','-format','UDZO',file]);
  run('hdiutil',['verify',file]);
  // Validate what users actually mount, not only the pre-copy build output.
  const mount=path.join(work,'mounted-check');fs.mkdirSync(mount,{recursive:true});
  run('hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mount,file]);
  try{verifyBundleLinks(path.join(mount,'2CatPrice.app'));run('codesign',['--verify','--deep','--strict',path.join(mount,'2CatPrice.app')]);}
  finally{run('hdiutil',['detach',mount]);}
  const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);
  fs.writeFileSync(file+'.sha256',hash.digest('hex')+'  '+path.basename(file)+'\n');
  fs.writeFileSync(path.join(work,'verification.json'),JSON.stringify({version:pkg.version,commit:git('rev-parse',ref).toString().trim(),
    architecture:'arm64',sourceFilesVerified:files.size,catalogOnlySeed:counts,signature:'ad-hoc',notarized:false,
    mediaSignatureVerified:true,mountedSignatureVerified:true},null,2));
  console.log('Mac package ready:',file);
}
main().catch(e=>{console.error(e);process.exitCode=1});
