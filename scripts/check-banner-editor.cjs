// Isolated offline Electron regression using the actual renderer and Chromium image codecs.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
async function check(w,reload) {
  const run = s => w.webContents.executeJavaScript(s);
  const waitFor = async expr => {
    for (let i=0; i<150; i++) {
      if (await run(expr)) return;
      await new Promise(r=>setTimeout(r,20));
    }
    throw Error('Timed out: '+expr+'; '+await run('bannerCopyHint.textContent'));
  };
  const upload = async (name,type,width) => run(`(async()=>{
    const canvas=document.createElement('canvas');canvas.width=${width};canvas.height=8;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#f20';ctx.fillRect(0,0,1,1);
    const blob=await new Promise(r=>canvas.toBlob(r,${JSON.stringify(type)}));
    if(blob.type!==${JSON.stringify(type)})throw Error('test codec missing');
    const dt=new DataTransfer();dt.items.add(new File([blob],${JSON.stringify(name)},{type:blob.type}));
    bannerFile.files=dt.files;bannerFile.dispatchEvent(new Event('change'));return true;
  })()`);
  const size = (id,v)=>run(`${id}.value=${v};${id}.dispatchEvent(new Event('input',{bubbles:true}));true`);
  const layout = ()=>run(`(async()=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const r=e=>e.getBoundingClientRect(),host=r(document.querySelector('.board-host')),card=r(valuationBanner);
    const z=parseFloat(getComputedStyle(boardContent).zoom)||1;
    return {width:card.width/z,height:card.height/z,hostX:host.left,hostWidth:host.width/z,clear:host.right<=card.left};
  })()`);
  await run("localStorage.setItem('valuation-banner-delta-v2','original copy');bannerFile.closest('details').open=true;true");
  await waitFor('!bannerChoose.disabled');
  await upload('透明横图.png','image/png',32);
  await waitFor("valuationBanner.firstElementChild?.naturalWidth===32");
  assert.equal(await run(`(()=>{
    const img=valuationBanner.firstElementChild,c=document.createElement('canvas');c.width=32;c.height=8;
    const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
    return ctx.getImageData(0,0,1,1).data[3]===255 && ctx.getImageData(3,3,1,1).data[3]===0
      && getComputedStyle(img).objectFit==='contain' && bannerCopyHint.textContent.includes('透明横图.png');
  })()`),true);
  const before=await layout();await size('bannerWidth',55);const narrow=await layout();
  assert.ok(narrow.clear && Math.abs(narrow.width/before.width-.55)<.02);
  assert.ok(Math.abs(narrow.height-before.height)<1 && Math.abs(narrow.hostWidth-before.hostWidth)<1 && Math.abs(narrow.hostX-before.hostX)<1);
  await size('bannerHeight',96);const short=await layout();
  assert.ok(Math.abs(short.height-96)<1 && Math.abs(short.width-narrow.width)<2 && short.clear);
  await upload('替换.webp','image/webp',16);
  await waitFor("valuationBanner.firstElementChild?.naturalWidth===16 && bannerCopyHint.textContent.includes('替换.webp')");
  await run(`const dt=new DataTransfer();dt.items.add(new File(['not an image'],'bad.png',{type:'image/png'}));bannerFile.files=dt.files;bannerFile.dispatchEvent(new Event('change'));true`);
  await waitFor("bannerCopyHint.textContent.includes('未更换')");
  assert.equal(await run('valuationBanner.firstElementChild.naturalWidth'),16);
  await reload();
  await waitFor("valuationBanner.firstElementChild?.naturalWidth===16 && bannerCopyHint.textContent.includes('替换.webp')");
  assert.deepEqual(await run("[bannerWidth.value,bannerHeight.value,localStorage.getItem('valuation-banner-delta-v2'),valuationBanner.textContent.trim()]"),['55','96','original copy','']);
  // Leave default geometry for the host and quote regressions that reuse this window.
  await size('bannerWidth',100);await size('bannerHeight',200);
  console.log('PASS: transparent PNG, WebP replacement, invalid upload preserves image, independent size, reload persistence.');
}
module.exports=check;
if(path.resolve(process.argv[1] || '.')===__filename){
  const {app,BrowserWindow,session}=require('electron');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'quote-banner-ui-'));app.setPath('userData',path.join(tmp,'profile'));
  app.whenReady().then(async()=>{
    const dir=path.resolve(__dirname,'../app');
    const file=path.join(tmp,'screen.html');
    const html=fs.readFileSync(path.join(dir,'index.html'),'utf8').replace('<head>','<head><base href="'+require('node:url').pathToFileURL(dir+'/').href+'">')
      .replace(/<script src="\.\/(?!button-loading|quote-amount|board-view|board-height|board-banner|host-guide)[^"]+"><\/script>/g,'')
      .replace('<script src="./board-view.js">','<script>window.desktop={onQuoteBoard(){},getQuoteBoard(){return Promise.resolve({rev:0,pending:[],history:[]})}}</script><script src="./board-view.js">');
    fs.writeFileSync(file,html);
    const w=new BrowserWindow({show:false,width:1040,height:830,useContentSize:true,webPreferences:{backgroundThrottling:false}});
    session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_d,cb)=>cb({cancel:true}));
    const load=()=>w.loadFile(file);console.log('Loading isolated banner image window');
    await load();await check(w,load);w.destroy();app.quit();
  }).catch(e=>{console.error(e);app.exit(1)});
}
