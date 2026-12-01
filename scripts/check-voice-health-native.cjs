'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),up=path.join(root,'dist/win-tools/qwentts'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'health-native-'));
try{
 const obj=path.join(tmp,'json.o'),bin=path.join(tmp,'native');
 execFileSync('cc',['-c',path.join(up,'vendor/yyjson/yyjson.c'),'-o',obj]);
 execFileSync('c++',['-std=c++17','-Wall','-Wextra','-Wno-unused-parameter','-pthread',
  '-I'+path.join(up,'src'),'-I'+path.join(up,'vendor/yyjson'),'-I'+path.join(root,'build/windows/worker'),
  path.join(root,'tests/fixtures/voice-health-native.cpp'),obj,'-o',bin]);
 const rows=execFileSync(bin,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim().split('\n').map(JSON.parse);
 const one=rows.filter(r=>r.id==='one').map(r=>r.health),two=rows.filter(r=>r.id==='two').map(r=>r.health);
 assert.ok(one.some(h=>h.operation==='prefill'&&h.operationMs>=5&&h.frames===0));
 assert.ok(one.some(h=>h.operation==='predictor'&&h.frames===7&&h.prefillMs>=5));
 assert.ok(one.some(h=>h.phase==='decode-compute'&&h.operation==='decode-compute'));
 assert.equal(two.at(-1).frames,0);assert.equal(two.at(-1).prefillMs,0);assert.equal(two.at(-1).diagnosticVersion,1);
 // Confirm instrumentation is anchored to completed frames and native calls.
 const derived=require('../build/windows/instrument-voice.cjs')(path.dirname(up)),source=fs.readFileSync(path.join(derived,'src/pipeline-tts.cpp'),'utf8');
 assert.match(source,/s\.all_codes\.push_back\(codes\);\s*qt_log\(QT_LOG_INFO, "\[VoiceHealth\] frame %zu", s\.all_codes\.size\(\)\)/);
 for(const op of ['prompt','prefill','talker','predictor-build','predictor'])assert.ok(source.includes('[VoiceHealth] op '+op));
 console.log('Native health protocol passed: real-frame marker, function timings, codec location, task reset. Host smoke only, not Windows synthesis.');
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
