'use strict';
// Release workstation only. The application contains the public key, never the
// signing key, an API token, a Git credential or a publisher's account data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {verifyIndex}=require('./update-index.cjs');
const {MAX_INDEX}=require('../../windows-blockmap');
const privateDir=path.join(os.homedir(),'Library','Application Support','2CatPrice Release');
const keyFile=path.join(privateDir,'windows-update-ed25519.pem');
function loadKey(){
  const stat=fs.lstatSync(keyFile);
  if(!stat.isFile()||stat.nlink!==1||(stat.mode&0o077)!==0)throw Error('签名文件必须是仅当前用户可读的独立文件');
  const key=crypto.createPrivateKey(fs.readFileSync(keyFile));
  if(key.asymmetricKeyType!=='ed25519')throw Error('签名密钥类型不匹配');
  return key;
}
function init(){
  fs.mkdirSync(privateDir,{recursive:true,mode:0o700});
  if(!fs.existsSync(keyFile)){
    const {privateKey}=crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(keyFile,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx',flush:true});
  }
  console.log('Public key:',crypto.createPublicKey(loadKey()).export({type:'spki',format:'der'}).toString('base64'));
}
function publicationOffer(githubRelease,v){
  const {offerFor}=require('../../windows-update');
  if(githubRelease.tag_name!=='v'+v||githubRelease.prerelease)throw Error('GitHub 版本不匹配');
  // GitHub gives draft assets a temporary untagged-<hex> URL. Resolve only
  // this segment for the publisher, never in the client or for public assets.
  const matches=githubRelease.assets?.filter(a=>a.name==='2CatPrice-Update-'+v+'-win-x64.exe');
  if(matches?.length!==1)throw Error('需要唯一的 Windows 更新附件');
  const a={...matches[0]};
  if(githubRelease.draft===true&&typeof a.browser_download_url==='string'){
    a.browser_download_url=a.browser_download_url.replace(/\/releases\/download\/untagged-[a-f0-9]+\//,
      '/releases/download/'+githubRelease.tag_name+'/');
  }
  const offer=offerFor({...githubRelease,assets:[a],draft:false},'0.0.0');
  if(!offer?.apiUrl)throw Error('缺少有效的 GitHub 附件编号');
  return offer;
}
async function verifyAttachments(githubRelease,dir,v){
  const offer=publicationOffer(githubRelease,v);
  const file=path.join(dir,offer.name),index=await verifyIndex(file,offer);
  const checksum=fs.readFileSync(file+'.sha256');
  if(checksum.toString('utf8').trim()!==offer.hash+'  '+offer.name)throw Error('本地校验文件不匹配');
  for(const [ext,data] of [['.blockmap',index],['.sha256',checksum]]){
    const found=githubRelease.assets.filter(a=>a.name===offer.name+ext);
    if(found.length!==1||found[0].state!=='uploaded'||found[0].size!==data.length||
       found[0].digest!=='sha256:'+crypto.createHash('sha256').update(data).digest('hex'))
      throw Error('GitHub 缺少匹配的 '+ext+' 附件');
  }
  return offer;
}
async function signRelease(githubRelease,dir){
  const updater=require('../../windows-update');
  const v=require('../../package.json').version;
  const offer=await verifyAttachments(githubRelease,dir,v);
  const githubAssetId=githubRelease.assets.find(a=>a.name===offer.name).id;
  const manifest={version:v,size:offer.size,sha256:offer.hash,githubAssetId,notes:offer.notes};
  manifest.signature=crypto.sign(null,updater.manifestBytes(manifest),loadKey()).toString('base64');
  const body=JSON.stringify(manifest,null,2)+'\n';
  if(Buffer.byteLength(body)>updater.MAX_FEED_BYTES)throw Error('更新清单过大');
  const check=updater.cnbOffer(JSON.parse(body),'0.0.0');
  if(check.hash!==offer.hash||check.apiUrl!==offer.apiUrl)throw Error('发布签名自检失败');
  fs.writeFileSync(path.join(dir,'latest.json'),body,{flush:true});
  console.log('Signed Windows release',v,check.size,check.hash);
  return check;
}
// This probe must succeed anonymously with GitHub unavailable. It runs the real
// updater in a clean cache instead of letting a local installer mask a bad URL.
async function verifyRelease(dir,checkFeed=true,request=fetch,{pointerOnly=false}={}){
  const {WindowsUpdater,cnbOffer,CNB_FEED}=require('../../windows-update');
  const local=JSON.parse(fs.readFileSync(path.join(dir,'latest.json'),'utf8'));
  const expected=cnbOffer(local,'0.0.0');
  if(!expected||expected.version!==require('../../package.json').version)throw Error('本地清单与项目版本不一致');
  const cache=fs.mkdtempSync(path.join(os.tmpdir(),'twocat-cnb-'));
  try{
    const domestic=async(url,options)=>{
      if(url===CNB_FEED&&!checkFeed)return Response.json(local);
      if(url!==CNB_FEED&&url!==expected.cnbUrl&&url!==expected.cnbUrl+'.blockmap')throw Error('国内源验证失败，不允许借用 GitHub');
      const response=await request(url,options);
      const last=new URL(response.url||url);
      if(last.protocol!=='https:'||!(last.hostname==='cnb.cool'||last.hostname.endsWith('.cnb.cool')))throw Error('意外的下载域名');
      return response;
    };
    const u=new WindowsUpdater({current:'0.0.0',dir:cache,domesticOnly:true,request:domestic});
    await u.check();
    if(u.state.phase!=='available'||JSON.stringify(u.offer)!==JSON.stringify(expected))throw Error('国内清单尚未同步 '+u.state.error);
    if(pointerOnly&&checkFeed){
      console.log('Verified CNB signed pointer',expected.version);
      return;
    }
    const r=await domestic(expected.cnbUrl+'.blockmap',{signal:AbortSignal.timeout(30000),cache:'no-store',credentials:'omit'});
    const index=await verifyIndex(path.join(dir,expected.name),expected);
    if(r.status!==200||!r.body||Number(r.headers.get('content-length'))>MAX_INDEX)throw Error('国内增量索引不可用');
    let offset=0;
    for await(const b of r.body){
      if(!index.subarray(offset,offset+b.length).equals(b))throw Error('国内增量索引不一致');
      offset+=b.length;
    }
    if(offset!==index.length)throw Error('国内增量索引未下载完整');
    await u.fetchPackage();
    if(u.state.phase!=='ready')throw Error('匿名整包校验失败 '+u.state.error);
    console.log('Verified',expected.name,expected.size,expected.hash);
  }finally{fs.rmSync(cache,{recursive:true,force:true});}
}
if(require.main===module){
  const [command,release]=process.argv.slice(2);
  const dir=path.resolve(__dirname,'../../dist');
  if(command==='init')init();
  else if(command==='sign'&&release)signRelease(JSON.parse(fs.readFileSync(release,'utf8')),dir)
    .catch(e=>{console.error(e.message);process.exitCode=1;});
  else if(['verify','verify-file'].includes(command))verifyRelease(dir,command==='verify')
    .catch(e=>{console.error(e.message);process.exitCode=1;});
  else throw Error('Usage: node build/windows/cnb-manifest.cjs init | sign <github-release.json> | verify-file | verify');
}
module.exports={publicationOffer,verifyAttachments,signRelease,verifyRelease};
