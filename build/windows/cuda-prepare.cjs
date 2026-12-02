'use strict';
const path=require('node:path'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../dist/win-tools');
for(const [sub,sha] of [['qwentts','2edb35f87b709a070b2d5379f77e5c52a1daa585'],['qwentts/ggml','ef4555b7aede4467a5de803b103615e0a5f30dd8']])
 assert.equal(execFileSync('git',['-C',path.join(root,sub),'rev-parse','HEAD'],{encoding:'utf8'}).trim(),sha);
require('./instrument-voice.cjs')(root);
