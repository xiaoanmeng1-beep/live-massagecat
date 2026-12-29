'use strict';
// Optional publisher-side sync, run after preparing the GitHub draft. This is
// never packaged. It never clones the app into CNB, starts CI, or enables billing.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {CNB_REPO,cnbOffer,newer}=require('../../windows-update');
const {signRelease,verifyRelease}=require('./cnb-manifest.cjs');
const api='https://api.cnb.cool/'+CNB_REPO+'/-/releases';
const repo='https://cnb.cool/'+CNB_REPO+'.git';
async function mirror(release,dir,token){
  if(!token)throw Error('缺少仅限更新仓库的 CNB_TOKEN；可用网页上传并验证，不要将令牌写入仓库或客户端');
  const offer=await signRelease(release,dir);
  const tag='v'+offer.version;
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'twocat-publisher-'));
  // An isolated checkout with a fixed remote and a per-command credential.
  // No personal repository name, email or global Git credential is published.
  const git=(...args)=>execFileSync('git',['-c','credential.helper=','-c',
    'credential.helper=!f() { if test "$1" = get; then printf "username=cnb\\npassword=%s\\n" "$CNB_TOKEN"; fi; }; f',
    '-c','http.followRedirects=false','-c','core.hooksPath=/dev/null',...args],{
    cwd:tmp,env:{...process.env,CNB_TOKEN:token,GIT_TERMINAL_PROMPT:'0'},
    stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:90000}).trim();
  async function call(url,data,allowMissing=false){
    const u=new URL(url,'https://api.cnb.cool/');
    if(u.origin!=='https://api.cnb.cool'||!u.pathname.startsWith('/'+CNB_REPO+'/-/'))throw Error('意外的 CNB API 地址');
    const r=await fetch(u,{method:data===undefined?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{Authorization:'Bearer '+token,Accept:'application/json','Content-Type':'application/json'},
      body:data==null?undefined:JSON.stringify(data)});
    if(allowMissing&&r.status===404)return null;
    if(!r.ok)throw Error('CNB API HTTP '+r.status);
    const body=await r.text();
    const obj=body?JSON.parse(body):{};
    if(obj.errcode)throw Error('CNB API errcode '+obj.errcode);
    return obj;
  }
  try{
    git('init','-q','-b','main');
    git('remote','add','origin',repo);
    git('fetch','-q','--no-tags','--depth=1','origin','main');
    git('checkout','-q','-B','main','FETCH_HEAD');
    const head=git('rev-parse','HEAD');
    if(git('ls-tree','--name-only','HEAD').split('\n').some(f=>!['README.md','latest.json'].includes(f)))
      throw Error('更新仓库包含预期以外的内容，请核对');
    const pointer=path.join(tmp,'latest.json');
    if(fs.existsSync(pointer)){
      if(!fs.lstatSync(pointer).isFile())throw Error('清单不是普通文件');
      const old=cnbOffer(JSON.parse(fs.readFileSync(pointer,'utf8')),'0.0.0');
      if(!old||newer(old.version,offer.version)||(old.version===offer.version&&old.hash!==offer.hash))
        throw Error('禁止降级或覆盖已发布的同版本文件');
    }
    const lookup=api+'/tags/'+tag;
    let r=await call(lookup,undefined,true);
    if(!r){
      await call(api,{tag_name:tag,target_commitish:head,name:'2CatPrice '+offer.version,
        body:offer.notes,draft:false,prerelease:false,make_latest:'true'});
      r=await call(lookup);
    }
    if(!r||r.tag_name!==tag||r.draft||r.prerelease||!/^\d+$/.test(String(r.id))||
       (typeof r.id==='number'&&!Number.isSafeInteger(r.id)))throw Error('CNB 发布信息异常');
    for(const name of [offer.name,offer.name+'.sha256',offer.name+'.blockmap']){
      const file=path.join(dir,name),stat=fs.lstatSync(file);
      if(!stat.isFile())throw Error('只允许上传常规文件');
      const found=r.assets?.find(a=>a.name===name);
      if(found){
        if(Number(found.size)!==stat.size)throw Error('同名文件大小不匹配，停止覆盖');
        continue;
      }
      const slot=await call(api+'/'+r.id+'/asset-upload-url',{asset_name:name,size:stat.size,overwrite:false,ttl:0});
      const u=new URL(slot.upload_url);
      if(u.protocol!=='https:'||!/(?:^|\.)(cnb\.cool|myqcloud\.com)$/.test(u.hostname))throw Error('意外的 CNB 存储地址');
      const upload=await fetch(u,{method:'PUT',body:fs.createReadStream(file),duplex:'half',redirect:'error',
        headers:{'Content-Type':'application/octet-stream','Content-Length':String(stat.size)},signal:AbortSignal.timeout(1800000)});
      if(!upload.ok)throw Error('上传失败 HTTP '+upload.status);
      await call(slot.verify_url,null);
    }
    const sum=await fetch(offer.cnbUrl+'.sha256',{signal:AbortSignal.timeout(30000)});
    if(!sum.ok||(await sum.text()).trim()!==offer.hash+'  '+offer.name)throw Error('国内校验文件不符');
    // Update the pointer only after an independent anonymous full download.
    await verifyRelease(dir,false);
    fs.copyFileSync(path.join(dir,'latest.json'),pointer);
    git('add','--','latest.json');
    if(git('diff','--cached','--name-only')){
      git('-c','user.name=2CatPrice','-c','user.email=release@2catprice.invalid','commit','-qm',tag+' Windows x64');
      git('push','origin','HEAD:refs/heads/main');
    }
    // The exact EXE and its block map were verified before publishing.
    // Re-read the signed public pointer, not another 360 MB of identical data.
    await verifyRelease(dir,true,fetch,{pointerOnly:true});
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
if(require.main===module){
  const release=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
  mirror(release,path.resolve(__dirname,'../../dist'),process.env.CNB_TOKEN)
    .catch(e=>{console.error('CNB 同步未完成：',String(e.message).replace(/https?:\/\/\S+/g,'[URL]').slice(0,200));process.exitCode=1;});
}
