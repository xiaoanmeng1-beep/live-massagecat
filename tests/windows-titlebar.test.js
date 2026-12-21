'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const titlebar = require('../app/window-titlebar');
const { windowOptions } = require('../app/background-opacity');
const { windowQuitPolicy } = require('../windows-quit');

function board(platform = 'win32', cursor) {
  const calls = [], updates = [];
  const contents = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(), mainFrame: {}, isDestroyed: () => win.dead,
    send: (name, value) => updates.push([name, value])
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: contents, dead: false, maximized: false,
    isDestroyed() { return this.dead; },
    isMaximized() { return this.maximized; },
    minimize() { calls.push('minimize'); this.emit('minimize'); },
    maximize() { this.maximized = true; calls.push('maximize'); this.emit('maximize'); },
    unmaximize() { this.maximized = false; calls.push('unmaximize'); this.emit('unmaximize'); },
    close() { calls.push('close'); this.dead = true; this.emit('closed'); }
  });
  const app = new EventEmitter();
  app.quit = () => { calls.push('quit'); app.emit('before-quit'); };
  windowQuitPolicy({ app, platform, windows: () => [win], tasks: [], onError: assert.fail }).bindMain(win);
  titlebar.bind(win, platform, cursor);
  const click = (action, senderFrame = contents.mainFrame) =>
    contents.ipc.emit('titlebar:action', { senderFrame }, action);
  return { win, contents, click, calls, updates };
}

test('Windows 主窗口无边框但保留透明背景，Mac 仍用原生按钮', () => {
  const opts = { ...titlebar.options('win32'), ...windowOptions() };
  assert.equal(opts.frame, false);
  assert.equal(opts.transparent, true);
  assert.equal(opts.backgroundColor, '#00000000');
  assert.equal(opts.titleBarStyle, undefined);
  assert.equal(opts.trafficLightPosition, undefined);
  assert.deepEqual(titlebar.options('darwin'), {
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 15, y: 15 }
  });
  assert.equal(board('darwin').contents.ipc.listenerCount('titlebar:action'), 0);
});

test('主窗口最小化不退出，最大化和还原来回切换，关闭走原有退出流程且只执行一次', () => {
  const { contents, click, calls, updates } = board();
  contents.emit('did-finish-load');
  click('minimize');
  assert.deepEqual(calls, ['minimize']);
  click('toggle-maximize');
  click('toggle-maximize');
  assert.deepEqual(updates, [false, true, false].map(v => ['titlebar:maximized', v]));
  click('close');
  click('close');
  assert.deepEqual(calls, ['minimize', 'maximize', 'unmaximize', 'close', 'quit']);
});

test('外部窗口状态变化与重新加载也同步还原图标', () => {
  const { win, contents, updates } = board();
  win.maximized = true;
  win.emit('restore');
  contents.emit('did-finish-load');
  win.maximized = false;
  win.emit('resized');
  assert.deepEqual(updates.map(([, value]) => value), [true, true, false]);
});

test('拒绝子帧、其他窗口、失效帧和非白名单命令，不暴露任意窗口操作', () => {
  const a = board(), b = board();
  a.click('close', {});
  a.click('close', null);
  a.click('close', b.contents.mainFrame);
  a.click('maximize');
  a.click('destroy');
  assert.deepEqual(a.calls, []);
  assert.deepEqual(b.calls, []);
});

function resizer(platform = 'win32') {
  let point = { x: -500, y: 150 };
  const {win, contents} = board(platform, () => point);
  const start = {x: -920, y: 50, width: 920, height: 760};
  const changes = [];
  win.getBounds = () => changes.at(-1) || start;
  win.getMinimumSize = () => [400, 350];
  win.setBounds = value => changes.push(value);
  const send = (phase, edge, senderFrame = contents.mainFrame) =>
    contents.ipc.emit('titlebar:resize', {senderFrame}, phase, edge);
  const move = (x, y, phase = 'move') => {point = {x: -500+x, y: 150+y}; send(phase);};
  return {win, contents, start, changes, send, move};
}

test('Windows 透明窗口四边四角可拖动，DIP 位移只算一次，对边保持不动', () => {
  for (const edge of ['w','e','n','s','nw','ne','sw','se']) {
    const {send, move, win, start, changes} = resizer();
    const l=edge.includes('w'), r=edge.includes('e'), t=edge.includes('n'), b=edge.includes('s');
    send('start', edge);
    move(25,-20);
    move(80,-60,'end');
    assert.deepEqual(win.getBounds(), {
      x:start.x + (l ? 80 : 0), y:start.y - (t ? 60 : 0),
      width:start.width + (r ? 80 : l ? -80 : 0), height:start.height + (b ? -60 : t ? 60 : 0)
    },edge);
    move(120,-100);
    assert.equal(changes.length,2,edge);
  }
});
test('左上拖到最小仍固定右下角，拖回可放大；放开或取消后不再跟手', () => {
  const {send,move,win,changes} = resizer();
  send('start','nw');move(3000,3000);
  assert.deepEqual(win.getBounds(),{x:-400,y:460,width:400,height:350});
  move(-40,-80);send('cancel');move(-100,-100);
  assert.deepEqual(win.getBounds(),{x:-960,y:-30,width:960,height:840});
  assert.equal(changes.length,2);
});
test('拖动不跨失焦、最大化、刷新和关窗，拒绝无效边、其他页面、全屏和 Mac', () => {
  const {win,contents,changes,send,move} = resizer();
  for (const side of ['left','ns','ne ',"__proto__",{},null]) { send('start',side);move(12,24); }
  send('start','e',{});move(1,2);
  send('start','n',null);move(3,4);
  send('start','sw');win.emit('blur');move(5,6);
  send('start','se');win.maximize();win.unmaximize();move(7,8);
  win.maximize();send('start','se');move(9,10);win.unmaximize();move(11,12);
  send('start','se');contents.emit('did-start-navigation');move(13,14);
  win.isFullScreen = () => true;send('start','se');move(15,16);
  win.isFullScreen = () => false;send('start','se');win.close();move(17,18);
  assert.deepEqual(changes,[]);
  const mac=resizer('darwin');
  assert.equal(mac.contents.ipc.listenerCount('titlebar:resize'),0);
});
