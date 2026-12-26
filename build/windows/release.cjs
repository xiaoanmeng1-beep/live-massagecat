'use strict';
// Personalised macOS -> Windows release using the pinned, prepared cross-toolchain.
// No copy of the live database, credentials or browser profile enters the installer.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),t=path.join(root,'dist/win-tools'),w=path.join(root,'dist/windows-work'),defaults=path.join(w,'defaults'),bin=path.join(t,'toolsvenv/bin');
const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,ZIG_GLOBAL_CACHE_DIR:path.join(t,'zig-cache'),GO111MODULE:'off',GOCACHE:path.join(t,'go-cache'),GOMODCACHE:process.env.GOMODCACHE||path.join(t,'mod-cache')};
const run=(cmd,args,extra={})=>execFileSync(cmd,args,{cwd:root,stdio:'inherit',env:{...env,...extra}});
fs.mkdirSync(defaults,{recursive:true});
const check=(sub,sha)=>assert.equal(execFileSync('git',['-C',path.join(t,sub),'rev-parse','HEAD'],{encoding:'utf8'}).trim(),sha);
check('qwentts','2edb35f87b709a070b2d5379f77e5c52a1daa585');check('qwentts/ggml','ef4555b7aede4467a5de803b103615e0a5f30dd8');
run(process.execPath,[path.join(__dirname,'build-voice.cjs')]);
run('python3',[path.join(__dirname,'personal-seed.py'),path.join(root,'data/valuation.sqlite'),path.join(defaults,'catalog-seed.sqlite')]);
run(require('electron'),[path.join(__dirname,'export-screen.cjs'),path.join(defaults,'screen.json')]);
run(process.execPath,[path.join(__dirname,'stage.cjs')]);
const offline=process.argv.includes('--offline'),compact=process.argv.includes('--compact');
run(process.execPath,[path.join(__dirname,'finish.cjs'),...(offline?['--offline']:[]),...(compact?['--compact']:[])],
  compact?{PATH:process.env.PATH}:{});
if(offline)run('python3',[path.join(__dirname,'offline-package.py')]);
