'use strict';
// Replay two public Windows Update installers through the app's downloader.
// Only a loopback HTTP range server. No installer is executed, no publication,
// no real user profile and no credentials. Historical indexes are derived in memory.
const fs=require('node:fs'),fsp=fs.promises,os=require('node:os'),path=require('node:path'),http=require('node:http');
const {once}=require('node:events'),assert=require('node:assert/strict');
const {generateKeyPairSync,sign}=require('node:crypto');
const {blockMap,installerName}=require('../windows-blockmap');
const {WindowsUpdater,manifestBytes,CNB_FEED,CNB_REPO,API,newer}=require('../windows-update');
const {digest}=require('../windows-transfer');
function version(file){
  const m=/^2CatPrice-Update-(\d+\.\d+\.\d+)-win-x64\.exe$/.exec(path.basename(file));
  assert(m,'Pass two 2CatPrice public Update EXEs');return m[1];
}
async function replay(from,to){
  const current=version(from),target=version(to);assert(newer(target,current));
  const file=installerName(target),map=await blockMap(to);
  const index=Buffer.from(JSON.stringify(map)+'\n');
  if(fs.existsSync(to+'.blockmap'))assert(index.equals(await fsp.readFile(to+'.blockmap')),'stale published index');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const feed={version:target,sha256:map.sha256,size:map.size,githubAssetId:184,notes:'offline'};
  feed.signature=sign(null,manifestBytes(feed),privateKey).toString('base64');
  const url='https://cnb.cool/'+CNB_REPO+'/-/releases/download/v'+target+'/'+file;
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'2cat-blocks-'));
  let active=0,peak=0,wire=0,indexBytes=0,requests=0,receipt;
  const server=http.createServer((req,res)=>{
    if(req.url==='/'+file+'.blockmap'){
      indexBytes+=index.length;
      res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':index.length});
      res.end(index);return;
    }
    const m=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
    if(!m||req.url!=='/'+file){res.writeHead(400);res.end();return}
    const a=Number(m[1]),b=Number(m[2]);
    requests++;wire+=b+1-a;peak=Math.max(peak,++active);
    res.once('close',()=>active--);
    res.writeHead(206,{'Content-Type':'application/octet-stream','Accept-Ranges':'bytes',
      'Content-Length':b+1-a,'Content-Range':'bytes '+a+'-'+b+'/'+map.size});
    res.flushHeaders();
    const input=fs.createReadStream(to,{start:a,end:b});
    res.once('close',()=>input.destroy());
    setTimeout(()=>input.pipe(res),55);
  });
  try{
    await fsp.copyFile(from,path.join(dir,installerName(current)),fs.constants.COPYFILE_FICLONE);
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const u=new WindowsUpdater({dir,current,publicKey,
      changed:s=>{if(s.transfer?.stage==='verify')receipt=s.transfer},
      request:async(s,options)=>{
        if(s===API)throw Error('GitHub disabled for replay');
        if(s===CNB_FEED)return Response.json(feed);
        assert(s===url||s===url+'.blockmap','unexpected network target');
        return fetch('http://127.0.0.1:'+server.address().port+'/'+file+s.slice(url.length),options);
      }});
    await u.check();assert.equal(u.state.phase,'available',u.state.error);
    await u.fetchPackage();assert.equal(u.state.phase,'ready',u.state.error);
    assert.equal(await digest(u.file),map.sha256);
    assert.equal(receipt.receivedBytes,wire);
    assert.equal(receipt.totalBytes,wire);
    assert.equal(receipt.reusedBytes+wire,map.size);
    assert(peak<=4);
    assert.equal(indexBytes,index.length);
    return {current,target,installerBytes:map.size,requests,peak,wire,indexBytes,
      savedPercent:Number((100*(1-(wire+indexBytes)/map.size)).toFixed(2)),sha256:map.sha256};
  }finally{
    if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r))}
    await fsp.rm(dir,{force:true,recursive:true});
  }
}
if(require.main===module)replay(...process.argv.slice(2)).then(r=>console.log(JSON.stringify(r)))
  .catch(e=>{console.error(e);process.exitCode=1});
module.exports={replay};
