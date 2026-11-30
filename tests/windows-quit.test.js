'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {windowQuitPolicy}=require('../windows-quit');
const {CaptureBrowserOwner}=require('../bridge-browser.cjs');
const {DouyinBridgeSession}=require('../douyin-bridge-process');
function fixture(platform='win32'){
 const app=new EventEmitter(),calls=[],errors=[];
 const make=()=>Object.assign(new EventEmitter(),{dead:false,isDestroyed(){return this.dead},destroy(){if(!this.dead){this.dead=true;this.emit('closed')}}});
 const board=make(),hidden=make(),another=make();app.quit=()=>{calls.push('quit');app.emit('before-quit');board.destroy()};
 const policy=windowQuitPolicy({app,platform,windows:()=>[board,hidden,another],
  tasks:[['voice',()=>calls.push('voice')],['failed',()=>{throw Error('test')}],['capture',()=>calls.push('capture')]],onError:label=>errors.push(label)});
 policy.bindMain(board);return {app,board,hidden,another,calls,errors,policy};
}
test('Windows: closing the board initiates quit even with hidden windows; one failed cleanup does not strand the rest',()=>{
 const f=fixture();f.board.destroy();f.app.emit('window-all-closed');f.app.emit('before-quit');
 assert.deepEqual(f.calls,['quit','voice','capture']);assert.deepEqual(f.errors,['failed']);assert.ok(f.hidden.dead&&f.another.dead);
});
test('Windows: minimize and closing a helper do not quit; menu-driven quit does not recurse',()=>{
 const f=fixture();f.board.emit('minimize');f.hidden.destroy();assert.deepEqual(f.calls,[]);f.app.quit();
 assert.deepEqual(f.calls,['quit','voice','capture']);assert.ok(f.another.dead);
});
test('macOS: closing the board does not request a process exit',()=>{
 const f=fixture('darwin');f.board.destroy();f.app.emit('window-all-closed');assert.deepEqual(f.calls,[]);assert.equal(f.hidden.dead,false);
});
test('quit owns only the private capture browser launched by that app, even across a disconnect',()=>{
 let kills=0,launches=0;const make=()=>Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,kill(){kills++}});
 const child=make(),owner=new CaptureBrowserOwner('/test',()=>{launches++;return child});
 const session=new DouyinBridgeSession({stop(){},snapshot(){return {}}},{close(){},snapshot(){return {}}});
 owner.open('12345',assert.fail);owner.open('12345',assert.fail);session.disconnect();
 assert.equal(kills,0);owner.close();owner.close();owner.open('12345',assert.fail);assert.equal(launches,1);assert.equal(kills,1);
});
test('never terminate a borrowed browser or PID that already exited',()=>{
 const owner=new CaptureBrowserOwner('/test',()=>{throw Error('unexpected')});owner.close();
 let kills=0;const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,kill(){kills++}});
 const other=new CaptureBrowserOwner('/test',()=>child);other.open('12345',assert.fail);child.emit('exit',0);other.close();
 assert.equal(kills,0);
});
