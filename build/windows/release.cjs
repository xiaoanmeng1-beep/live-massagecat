'use strict';
// Personalised macOS -> Windows release using the pinned, prepared cross-toolchain.
// No copy of the live database, credentials or browser profile enters the installer.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),t=path.join(root,'dist/win-tools'),w=path.join(root,'dist/windows-work'),defaults=path.join(w,'defaults'),bin=path.join(t,'toolsvenv/bin');
const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,ZIG_GLOBAL_CACHE_DIR:path.join(t,'zig-cache'),GO111MODULE:'off',GOCACHE:path.join(t,'go-cache')};
const run=(cmd,args,extra={})=>execFileSync(cmd,args,{cwd:root,stdio:'inherit',env:{...env,...extra}});
fs.mkdirSync(defaults,{recursive:true});
const check=(sub,sha)=>assert.equal(execFileSync('git',['-C',path.join(t,sub),'rev-parse','HEAD'],{encoding:'utf8'}).trim(),sha);
check('qwentts','2edb35f87b709a070b2d5379f77e5c52a1daa585');check('qwentts/ggml','ef4555b7aede4467a5de803b103615e0a5f30dd8');
const fetcher=path.join(__dirname,'fetch');
assert.ok(fs.readFileSync(path.join(root,'app/tts/windows-model.json')).equals(fs.readFileSync(path.join(fetcher,'models.json'))),'Model manifests differ');
run('go',['test','./build/windows/fetch']);run('go',['build','-trimpath','-ldflags=-s -w','-o',path.join(t,'model-fetch.exe'),'./build/windows/fetch'],{GOOS:'windows',GOARCH:'amd64',CGO_ENABLED:'0'});
const z=name=>path.join(t,'zig-bin',name);
run('cmake',['-S',path.join(__dirname,'worker'),'-B',path.join(t,'obj'),'-G','Ninja','-DCMAKE_BUILD_TYPE=Release','-DCMAKE_SYSTEM_NAME=Windows','-DCMAKE_SYSTEM_PROCESSOR=AMD64','-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY','-DCMAKE_RC_COMPILER=/usr/bin/true','-DCMAKE_C_COMPILER='+z('cc'),'-DCMAKE_CXX_COMPILER='+z('c++'),'-DCMAKE_AR='+z('ar'),'-DCMAKE_RANLIB='+z('ranlib'),'-DQWEN_SOURCE='+path.join(t,'qwentts'),'-DGGML_SOURCE_DIR='+path.join(t,'qwentts/ggml'),...['BUILD_SHARED_LIBS','QWEN_SHARED','GGML_NATIVE','GGML_METAL','GGML_BLAS','GGML_OPENMP','GGML_BACKEND_DL','GGML_CUDA','GGML_AVX512','GGML_BMI2'].map(k=>'-D'+k+'=OFF'),...['GGML_F16C','GGML_FMA','GGML_AVX','GGML_AVX2'].map(k=>'-D'+k+'=ON')]);
run('cmake',['--build',path.join(t,'obj'),'--target','valuation-voice','-j','3']);
run('python3',[path.join(__dirname,'personal-seed.py'),path.join(root,'data/valuation.sqlite'),path.join(defaults,'catalog-seed.sqlite')]);
run(require('electron'),[path.join(__dirname,'export-screen.cjs'),path.join(defaults,'screen.json')]);
run(process.execPath,[path.join(__dirname,'stage.cjs')]);
run(process.execPath,[path.join(__dirname,'finish.cjs')]);
run('python3',[path.join(__dirname,'verify-installer.py'),path.join(root,'dist','2CatPrice-Setup-'+require('../../package.json').version+'-win-x64.exe'),path.join(w,'program'),path.join(t,'model-fetch.exe')]);
