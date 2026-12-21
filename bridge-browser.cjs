'use strict';
const fs = require('node:fs'), path = require('node:path');
const {spawn} = require('node:child_process');
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
];

// This creates only the package's private capture profile; never accepts an
// executable or arbitrary arguments via child IPC.
function spawnPrivateBrowser(directory, room, detached, spawnChild=spawn) {
  if (!/^\d{5,25}$/.test(room)) throw Error('无效房间');
  const exe = CHROME_CANDIDATES.find(p => fs.existsSync(p));
  if (!exe) throw new Error('没有可用的 CDP 浏览器，也未找到 Chrome/Edge 可执行文件');
  const dir = path.join(directory, '.bridge-profile');
  fs.mkdirSync(dir, { recursive: true });
  return spawnChild(exe, [
    '--remote-debugging-port=9223', '--user-data-dir=' + dir,
    '--no-first-run', '--no-default-browser-check', '--lang=zh-CN',
    '--window-position=120,90', '--window-size=1180,800',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling', '--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion',
    'https://live.douyin.com/' + room
  ], { detached, stdio: 'ignore' });
}

// Hold the actual ChildProcess, not a recyclable PID. Reusing a browser
// already supplied by the operator never calls open() and gives no ownership.
class CaptureBrowserOwner {
  constructor(directory, launch=spawnPrivateBrowser) {
    this.directory=directory; this.launch=launch; this.child=null; this.closed=false;
  }
  open(room, onError) {
    if(this.closed || this.child) return;
    const child=this.launch(this.directory,room,false);this.child=child;
    const clear=()=>{if(this.child===child)this.child=null;};
    child.once('exit',clear);
    child.once('error',error=>{clear();onError(error);});
  }
  close() {
    this.closed=true;
    const child=this.child;this.child=null;
    if(child && child.exitCode===null && child.signalCode===null && !child.killed) child.kill();
  }
}
module.exports={spawnPrivateBrowser,CaptureBrowserOwner,findChrome:()=>CHROME_CANDIDATES.find(p=>fs.existsSync(p))};
