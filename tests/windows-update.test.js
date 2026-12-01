'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{tmpdir}=require('node:os');
const fs=require('node:fs/promises'),path=require('node:path'),{createHash}=require('node:crypto');
const {WindowsUpdater,offerFor,newer,API}=require('../windows-update');
const data=Buffer.from('synthetic installer'),v='0.10.0',name='2CatPrice-Update-'+v+'-win-x64.exe';
const asset={name,state:'uploaded',size:data.length,digest:'sha256:'+createHash('sha256').update(data).digest('hex'),browser_download_url:'https://github.com/xiaoanmeng1-beep/live-massagecat/releases/download/v'+v+'/'+name};
const release={tag_name:'v'+v,body:'新增\n- 新版说明 <script>',assets:[asset]};
test('只认准确仓库、稳定版本、x64 程序包及 API 提供的摘要',()=>{
  assert.ok(newer('1.10.3','1.9.99'));assert.ok(!newer('0.2.1','0.2.2'));assert.throws(()=>newer('1.2.3/..','0.2.2'));
  for(const args of [{prerelease:true},{draft:true},{tag_name:'v0.1.0'}])assert.equal(offerFor({...release,...args},'0.2.2'),null);
  for(const a of [{digest:null},{size:-2},{browser_download_url:'https://example.org/setup.exe'},{name:name.replace('Update','Setup')}]){
    assert.throws(()=>offerFor({...release,assets:[{...asset,...a}]},'0.2.2'));
  }
  assert.equal(offerFor(release,'0.2.2').hash,asset.digest.slice(7));
});
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(tmpdir(),'wu-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const events=[];let skip='';const u=new WindowsUpdater({current:'0.2.2',dir,
    request:async url=>url===API?Response.json(release):new Response(data),
    getSkip:()=>skip,setSkip:v=>skip=v,changed:s=>events.push(s.phase),install:async()=>events.push('spawn'),quit:()=>events.push('quit')});
  return {u,events,dir};
}
test('发现新版→跳过仍可手动更新→校验→只有明确安装才退出，安装失败不退出',async t=>{
  const {u,events}=await fixture(t);await u.check();assert.equal(u.state.phase,'available');u.skip();await u.check();assert.ok(u.state.skipped);
  await u.apply();assert.ok(!events.includes('spawn'));await Promise.all([u.fetchPackage(),u.fetchPackage()]);
  assert.equal(u.state.phase,'ready');assert.ok(!events.includes('quit'));await fs.writeFile(u.file,'changed');
  await u.apply();assert.equal(u.state.phase,'download-error');assert.ok(!events.includes('spawn'));
  await u.fetchPackage();u.install=async()=>{throw Error('安装器未启动');};await u.apply();assert.ok(!events.includes('quit'));
  await u.fetchPackage();u.install=async()=>events.push('spawn');await u.apply();assert.deepEqual(events.slice(-2),['spawn','quit']);
});
test('没有 Release、限流、网络失败、更新包损坏分别处理，临时文件不残留',async t=>{
  const {u,dir}=await fixture(t),request=u.request;
  for(const [status,phase] of [[404,'empty'],[403,'check-error']]){
    u.request=async()=>new Response(null,{status});await u.check();assert.equal(u.state.phase,phase);
  }
  u.request=async()=>{throw Error('连接超时')};await u.check();assert.equal(u.state.phase,'check-error');
  u.request=request;await u.check();for(const body of [new Uint8Array(data.length),data.subarray(1),Buffer.concat([data,data])]){
    u.request=async()=>new Response(body);await u.fetchPackage();assert.equal(u.state.phase,'download-error');assert.deepEqual(await fs.readdir(dir),[]);
  }
});
