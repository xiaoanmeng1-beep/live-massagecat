'use strict';
// Release workstation only. The application contains the public key, never the
// signing key, an API token, a Git credential or a publisher's account data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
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
async function signRelease(githubRelease,dir){
  const updater=require('../../windows-update');
  const v=require('../../package.json').version;
  if(githubRelease.tag_name!=='v'+v||githubRelease.prerelease)throw Error('GitHub 版本不匹配');
  // It is OK to prepare a signed manifest for a draft; publish the pointer last.
  const offer=updater.offerFor({...githubRelease,draft:false},'0.0.0');
  const file=path.join(dir,offer.name),hash=crypto.createHash('sha256');
  for await(const piece of fs.createReadStream(file))hash.update(piece);
  if(fs.statSync(file).size!==offer.size||hash.digest('hex')!==offer.hash)throw Error('本机与 GitHub 更新包不一致');
  if(fs.readFileSync(file+'.sha256','utf8').trim()!==offer.hash+'  '+offer.name)throw Error('本地校验文件不匹配');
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
async function verifyRelease(dir,checkFeed=true,request=fetch){
  const {WindowsUpdater,cnbOffer,CNB_FEED}=require('../../windows-update');
  const local=JSON.parse(fs.readFileSync(path.join(dir,'latest.json'),'utf8'));
  const expected=cnbOffer(local,'0.0.0');
  if(!expected||expected.version!==require('../../package.json').version)throw Error('本地清单与项目版本不一致');
  const cache=fs.mkdtempSync(path.join(os.tmpdir(),'twocat-cnb-'));
  try{
    const u=new WindowsUpdater({current:'0.0.0',dir:cache,request:async(url,options)=>{
      if(url===CNB_FEED&&!checkFeed)return Response.json(local);
      if(url!==CNB_FEED&&url!==expected.cnbUrl)throw Error('国内源验证失败，不允许借用 GitHub');
      const response=await request(url,options);
      const last=new URL(response.url||url);
      if(last.protocol!=='https:'||!(last.hostname==='cnb.cool'||last.hostname.endsWith('.cnb.cool')))throw Error('意外的下载域名');
      console.log('CNB',last.hostname,response.status);
      return response;
    }});
    await u.check();
    if(u.state.phase!=='available'||JSON.stringify(u.offer)!==JSON.stringify(expected))throw Error('国内清单尚未同步 '+u.state.error);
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
module.exports={signRelease,verifyRelease};
