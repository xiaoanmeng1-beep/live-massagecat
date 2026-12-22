'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const asar=require('@electron/asar'),pe=require('resedit');
const updateOnly=process.argv.includes('--update-only');
const root=path.resolve(__dirname,'../..'),D=path.join(root,'dist'),work=path.join(D,'windows-work'),tools=path.join(D,'win-tools'),src=path.join(work,updateOnly?'update-source':'source'),out=path.join(work,updateOnly?'update-program':'program');
const sourceRef=process.env.RELEASE_REF||'HEAD';
const pkg=updateOnly?JSON.parse(execFileSync('git',['show',sourceRef+':package.json'],{cwd:root,encoding:'utf8'})):require('../../package.json');
async function run(){
 for(const p of [src,out]){fs.rmSync(p,{recursive:true,force:true});fs.mkdirSync(p,{recursive:true});}
 const zip=path.join(tools,'downloads','electron-cn.zip');
 assert.equal(crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex'),'366ae2b4aa9e6bc89b98c8b5831d46303e45cd49b2970c2b3921de5f2fcfc2e1');
 execFileSync('tar',['-xf',zip,'-C',out]);
 const cp=(a,b)=>{fs.mkdirSync(path.dirname(b),{recursive:true});fs.cpSync(a,b,{recursive:true,dereference:true,filter:p=>!p.endsWith('.DS_Store')&&!p.includes('__pycache__')});};
 const cpSource=f=>{
  if(!updateOnly)return cp(path.join(root,f),path.join(src,f));
  // Public releases contain committed source only, not concurrent local edits.
  const bytes=execFileSync('git',['show',sourceRef+':'+f],{cwd:root,maxBuffer:32*1024*1024});
  fs.mkdirSync(path.dirname(path.join(src,f)),{recursive:true});fs.writeFileSync(path.join(src,f),bytes);
 };
 for(const f of pkg.build.files){if(f.includes('*'))continue;cpSource(f);}
 // Do not ever stage the old, unsanitized seed or a raw live database.
 if(updateOnly){
   // Public payload: never sweep local recordings, screenshots or untracked files into a release.
   const files=execFileSync('git',['ls-tree','-r','--name-only','-z',sourceRef,'--','app'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
   for(const f of files){
     if(!f.includes('.sqlite'))cpSource(f);
   }
   require('../release-voice.cjs').stage(src);
 }else for(const f of fs.readdirSync(path.join(root,'app')))if(!f.includes('.sqlite')&&f!=='.DS_Store')cp(path.join(root,'app',f),path.join(src,'app',f));
 if(!updateOnly)cp(path.join(work,'defaults/catalog-seed.sqlite'),path.join(out,'resources/defaults/catalog-seed.sqlite'));
 for(const name of ['@paper-design/shaders','pinyin-pro'])cp(path.join(root,'node_modules',name),path.join(src,'node_modules',name));
 fs.writeFileSync(path.join(src,'package.json'),JSON.stringify({name:pkg.name,productName:'2CatPrice',version:pkg.version,main:'main.js'}));
 if(!updateOnly){
 const prefs=JSON.parse(fs.readFileSync(path.join(work,'defaults/screen.json'),'utf8'));
 // Windows ships only Base. Preserve existing user-edited settings on upgrades.
 const voice=JSON.parse(prefs.settings['live-voice-rules-v2']||'{}');voice.engine='base';
 prefs.settings['live-voice-rules-v2']=JSON.stringify(voice);
 fs.writeFileSync(path.join(src,'app/installed-defaults.js'),"'use strict';(()=>{const p="+JSON.stringify(prefs)+";window.valuationInstallBanner=p.banner;try{if(!localStorage.getItem('win-install-initialized-v1')){for(const [k,v] of Object.entries(p.settings))if(localStorage.getItem(k)===null)localStorage.setItem(k,v);localStorage.setItem('win-install-initialized-v1','1');}}catch{}})();");
 const html=path.join(src,'app/index.html');fs.writeFileSync(html,fs.readFileSync(html,'utf8').replace('<script src="./board-banner.js">','<script src="./installed-defaults.js"></script>\n  <script src="./board-banner.js">'));
 }
 const resources=path.join(out,'resources');fs.rmSync(path.join(resources,'default_app.asar'),{force:true});
 await asar.createPackageWithOptions(src,path.join(resources,'app.asar'),{unpack:'{feishu-worker.js,douyin-bridge-service.mjs,douyin-chat-avatars.mjs,douyin-viewer-identity.mjs,bridge-ws.mjs,bridge-browser.cjs,app/douyin-im/**/*}'});
 for(const [dir,file] of [['obj-compat','valuation-voice.exe'],['obj-compat','voice-compat.dll'],['obj','voice-fast.dll']]){
   cp(path.join(tools,dir,file),path.join(resources,'voice-win',file));
 }
 require('./stage-cuda.cjs')(root,path.join(resources,'voice-win/cuda'));
 for(const [from,name] of [['LICENSE','qwentts-LICENSE.txt'],['ggml/LICENSE','ggml-LICENSE.txt']])cp(path.join(tools,'qwentts',from),path.join(resources,'voice-win',name));
 const yy=fs.readFileSync(path.join(tools,'qwentts/vendor/yyjson/yyjson.h'),'utf8');fs.writeFileSync(path.join(resources,'voice-win/yyjson-notice.txt'),yy.slice(0,yy.indexOf('*/')+2));
 const apache=fs.readdirSync(path.join(root,'node_modules')).map(n=>path.join(root,'node_modules',n,'LICENSE')).find(p=>fs.existsSync(p)&&fs.statSync(p).isFile()&&/Apache License\s+Version 2.0/.test(fs.readFileSync(p,'utf8')));
 assert.ok(apache);cp(apache,path.join(resources,'voice-win/Apache-2.0.txt'));
 fs.writeFileSync(path.join(resources,'voice-win/NOTICE.txt'),'Qwen3-TTS-12Hz-1.7B-Base, Qwen Team, Apache-2.0. GGUF conversion: Serveurperso/Qwen3-TTS-GGUF; see app/tts/windows-model.json for pinned revision. Native engine qwentts.cpp 2edb35f87b709a070b2d5379f77e5c52a1daa585, ggml ef4555b7aede4467a5de803b103615e0a5f30dd8.\n');
 // Update icon/version for this unsigned personal distribution.
 const raw=path.join(out,'electron.exe'),exe=pe.NtExecutable.from(fs.readFileSync(raw),{ignoreCert:true}),res=pe.NtExecutableResource.from(exe);
 const icon=pe.Data.IconFile.from(fs.readFileSync(path.join(root,'build/icon.ico')));
 for(const e of res.entries.filter(e=>e.type===14))pe.Resource.IconGroupEntry.replaceIconsForResource(res.entries,e.id,e.lang,icon.icons.map(i=>i.data));
 for(const vi of pe.Resource.VersionInfo.fromEntries(res.entries)){
  for(const lang of vi.getAllLanguagesForStringValues())vi.setStringValues(lang,{ProductName:'2CatPrice',FileDescription:'2CatPrice 直播估价',InternalName:'2CatPrice',OriginalFilename:'2CatPrice.exe',CompanyName:'2CatPrice'});
  vi.setProductVersion(pkg.version);vi.setFileVersion(pkg.version);vi.outputToResourceEntries(res.entries);
 }
 res.outputResource(exe);fs.writeFileSync(path.join(out,'2CatPrice.exe'),Buffer.from(exe.generate()));fs.unlinkSync(raw);
 console.log('Windows application staged:',out);
}
run().catch(e=>{console.error(e);process.exitCode=1});
