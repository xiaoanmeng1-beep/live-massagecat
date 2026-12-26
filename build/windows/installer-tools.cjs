'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),tools=path.join(root,'dist/win-tools');

// Do not build a slim installer against an outdated downloader or a different
// version of cuBLAS. The verifier also hashes the actual staged DLL bytes.
function prepareInstaller(program,online,compactSeed){
  assert.ok(fs.readFileSync(path.join(root,'app/tts/windows-model.json')).equals(
    fs.readFileSync(path.join(__dirname,'fetch/models.json'))),'Model manifests differ');
  if(online){
    const {archive,files}=require('./fetch/cuda.json');
    const pkg=require('./cuda-toolkit.json').packages.libcublas;
    assert.equal('libcublas/windows-x86_64/'+archive.name,pkg.relative_path);
    assert.equal(archive.size,Number(pkg.size));
    assert.equal(archive.sha256,pkg.sha256);
    const cuda=JSON.parse(fs.readFileSync(path.join(program,'resources/voice-win/cuda/manifest.json'),'utf8'));
    assert.deepEqual(files.map(f=>f.name),['cublas64_12.dll','cublasLt64_12.dll']);
    for(const f of files)assert.deepEqual(cuda.files.find(d=>d.name===f.name),f,'CUDA runtime mismatch: '+f.name);
  }
  const fetcher=path.join(tools,online?'model-fetch-online.exe':'model-fetch.exe');
  const env={...process.env,GO111MODULE:'off',GOCACHE:path.join(tools,'go-cache')};
  const opts={cwd:root,stdio:'inherit',env};
  execFileSync('go',['test','./build/windows/fetch'],opts);
  execFileSync('go',['build','-trimpath','-ldflags=-s -w','-o',fetcher,'./build/windows/fetch'],
    {...opts,env:{...env,GOOS:'windows',GOARCH:'amd64',CGO_ENABLED:'0'}});
  const defines=['-DFETCHER='+fetcher,...(online?['-DGPU_ONLINE=1']:[])];
  if(compactSeed){
    assert.ok(online,'Compact seed requires an online personal setup');
    const seed=path.join(program,'resources/defaults/catalog-seed.sqlite');
    const runtime=path.join(program,'resources/voice-win/prosody');
    for(const file of ['python.exe','_sqlite3.pyd','sqlite3.dll','_lzma.pyd','python312.zip',
      'packages/parselmouth.cp312-win_amd64.pyd','packages/numpy/__init__.py']){
      assert.ok(fs.existsSync(path.join(runtime,file)), 'Missing seed restoration dependency: '+file);
    }
    execFileSync('python3',['-B',path.join(__dirname,'compact-seed.py'),'build',seed,compactSeed],opts);
    const sha=crypto.createHash('sha256').update(fs.readFileSync(compactSeed)).digest('hex');
    defines.push('-DCOMPACT_SEED='+compactSeed,'-DSEED_SHA256='+sha,
      '-DSEED_KIB='+Math.ceil(fs.statSync(seed).size/1024));
  }
  const verify=(exe,personal)=>execFileSync('python3',[path.join(__dirname,'verify-installer.py'),
    exe,program,fetcher,...(personal?[personal]:[]),...(online?['--online']:[]),
    ...(compactSeed?['--compact-seed',compactSeed]:[])],opts);
  return {defines,verify};
}
module.exports={prepareInstaller};
