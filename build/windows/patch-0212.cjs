'use strict';
// node build/windows/patch-0212.cjs <app.asar from the published v0.2.12 update>
// Reuse only the original archive layout and pinned vendor files. All application
// sources come from Git. Only the digest-pinned male B asset is supplied separately.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),dist=path.join(root,'dist');
const git=(args,input)=>execFileSync('git',args,{cwd:root,input,maxBuffer:64*1024*1024});
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const ref=git(['rev-parse','--verify','--end-of-options',(process.env.RELEASE_REF||'HEAD')+'^{tree}']).toString().trim();
const original=fs.readFileSync(process.argv[2]);
assert.equal(sha(original),'e16920c340096054848b7b7a7b226414c88d847915730af0fe24ef0ed4fd07c2','Wrong 0.2.12 ASAR');
const dataStart=8+original.readUInt32LE(4);
const tree=JSON.parse(original.subarray(16,16+original.readUInt32LE(12)));
function* files(directory,prefix=''){
  for(const [name,item] of Object.entries(directory.files)){
    const relative=prefix+name;
    if(item.files)yield* files(item,relative+'/');
    else yield [relative,item];
  }
}
// The 0.2.12 archive predates the floating mechanic and audio routing. Include new modules
// explicitly, from the same committed tree, not from an untracked local app.
const voices=require('../release-voice.cjs');
const routing=['audio-driver.js','app/voice-output.js','app/voice-output-view.js','app/live-topics.js',
  'app/tts/voice-pack.js','app/tts/male-upgrade.js',voices.manifest];
const extra=git(['ls-tree','-r','--name-only','-z',ref,'--','app/garage-cat','app/featured-photo.mjs',...routing])
  .toString().split('\0').filter(Boolean);
for(const required of ['app/featured-photo.mjs','app/garage-cat/view.js','app/garage-cat/view.css',
  'app/garage-cat/worker.mjs','app/garage-cat/three.mjs','app/garage-cat/THREE-LICENSE.txt'])
  assert.ok(extra.includes(required),'Missing board module: '+required);
for(const file of routing)assert.ok(extra.includes(file),'Missing update module: '+file);
extra.push(voices.asset);
for(const name of extra){
  if(name!==voices.asset&&!routing.includes(name))assert.match(name,/^app\/(?:featured-photo\.mjs|garage-cat\/(?:[a-z-]+\.(?:mjs|css|js)|THREE-LICENSE\.txt))$/);
  const parts=name.split('/'),leaf=parts.pop();
  let dir=tree;
  for(const part of parts)dir=dir.files[part]??={files:{}};
  assert.ok(!Object.hasOwn(dir.files,leaf),'Duplicate archive file: '+name);
  dir.files[leaf]={};
}
const project=[...files(tree)].map(([name])=>name).filter(name=>name!==voices.asset&&!name.startsWith('node_modules/'));
const batch=git(['cat-file','--batch'],project.map(name=>ref+':'+name+'\n').join(''));
let cursor=0;
const source=new Map();
for(const name of project){
  assert.doesNotMatch(name,/\.sqlite|\.wav|\.env|\.log|screen\.json|installed-defaults\.js|^data\//i);
  const end=batch.indexOf(10,cursor),line=batch.toString('utf8',cursor,end);
  assert.match(line,/^[0-9a-f]+ blob \d+$/,name);
  const size=Number(line.split(' ')[2]);
  source.set(name,batch.subarray(end+1,end+1+size));
  cursor=end+size+2;
}
assert.equal(cursor,batch.length);
source.set(voices.asset,voices.read(source.get(voices.manifest)));
if(source.get('main.js').includes("require('./audio-driver')")){
  for(const file of routing)assert.ok(source.has(file),'Missing audio routing module: '+file);
}
const {name,version,main}=JSON.parse(source.get('package.json'));
assert.match(version,/^\d+\.\d+\.\d+$/);
source.set('package.json',Buffer.from(JSON.stringify({name,productName:'2CatPrice',version,main})));
const payload=[];
let offset=0;
for(const [name,item] of files(tree)){
  const added=extra.includes(name);
  const start=dataStart+Number(item.offset);
  const previous=added?null:original.subarray(start,start+item.size);
  const bytes=source.get(name)||previous;
  if(item.unpacked){
    assert.equal(sha(bytes),item.integrity.hash,'Requires full update: '+name);
    continue;
  }
  if(!added)assert.equal(sha(previous),item.integrity.hash,name);
  if(added||!bytes.equals(previous)){
    const blockSize=4194304,blocks=[];
    for(let i=0;i<bytes.length;i+=blockSize)blocks.push(sha(bytes.subarray(i,i+blockSize)));
    item.integrity={algorithm:'SHA256',hash:sha(bytes),blockSize,blocks};
    item.size=bytes.length;
  }
  item.offset=String(offset);
  payload.push(bytes);offset+=item.size;
}
// ASAR uses two Chromium Pickles with 4-byte alignment.
const json=Buffer.from(JSON.stringify(tree)),aligned=(json.length+3)&~3;
const header=Buffer.alloc(16+aligned);
[4,aligned+8,aligned+4,json.length].forEach((v,i)=>header.writeUInt32LE(v,4*i));
json.copy(header,16);
const out=path.join(dist,'windows-work','patch-'+version);
fs.mkdirSync(out,{recursive:true});
const archive=path.join(out,'app.asar'),setup=path.join(dist,'2CatPrice-Update-'+version+'-win-x64.exe');
fs.writeFileSync(archive,Buffer.concat([header,...payload]));
const flag=process.platform==='win32'?'/':'-';
const defines={VERSION:version,SETUP:setup,ASAR:archive,ICON:path.join(root,'build/icon.ico')};
execFileSync(process.env.MAKENSIS||'makensis',[flag+'V2',flag+'INPUTCHARSET','UTF8',
  ...Object.entries(defines).map(([key,value])=>flag+'D'+key+'='+value),
  path.join(__dirname,'patch-0212.nsi')],{stdio:'inherit'});
execFileSync(process.env.PYTHON||'python3',[path.join(__dirname,'verify-installer.py'),setup,out],{stdio:'inherit'});
const checksum=sha(fs.readFileSync(setup))+'  '+path.basename(setup)+'\n';
fs.writeFileSync(setup+'.sha256',checksum);
console.log(ref,sha(fs.readFileSync(archive)),checksum);
