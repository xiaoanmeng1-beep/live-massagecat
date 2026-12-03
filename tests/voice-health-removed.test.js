'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
test('移除语音自检界面和桥接接口，保留正常生成和运行日志',()=>{
  const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
  assert.doesNotMatch(read('app/index.html'),/voiceHealth|voice-health-view|检查语音问题/);
  assert.doesNotMatch(read('preload.js'),/voiceHealth|voice:health/);
  assert.doesNotMatch(read('app/styles.css'),/voiceHealth|voice-health/);
  assert.equal(fs.existsSync(path.join(__dirname,'../app/voice-health-view.js')),false);
  assert.match(read('app/index.html'),/运行日志/);assert.match(read('preload.js'),/voice:generate/);
});
test('主进程不注册自检和报告复制，不启动自检扫描',()=>{
  const calls=[],window={webContents:{mainFrame:{}}};
  const library={pool:{},health:{scan:()=>calls.push('scan')}};
  require('../voice-library').registerVoiceIpc({handle:k=>calls.push(k)},library,()=>window,null);
  assert.ok(calls.includes('voice:generate'));assert.ok(calls.includes('voice:channels'));
  assert.ok(!calls.includes('scan'));assert.ok(!calls.some(k=>k.startsWith('voice:health')));
});
