'use strict';

const {randomUUID}=require('node:crypto');
const {PROFILE,LIVE,liveCookies,header,isLogin}=require('./douyin-capture-account');

function official(url){
  try{
    const u=new URL(url);
    return u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&
      (u.hostname==='douyin.com'||u.hostname.endsWith('.douyin.com'));
  }catch{return false;}
}

// Runs only on Douyin's own account page. Inspect public presentation (name,
// avatar and explicit login UI), never inputs, page storage or other profiles.
function ownProfile(){
  if(location.origin!=='https://www.douyin.com'||!location.pathname.startsWith('/user/'))return {};
  const visible=el=>el&&el.getClientRects().length>0;
  const text=el=>(el?.innerText||'').trim();
  const body=text(document.body);
  if(!body||/安全验证|验证后继续|请完成验证|网络连接异常|加载失败，请重试/.test(body.slice(0,350)))return {};
  const detail=document.querySelector('[data-e2e="user-detail"]');
  const box=document.querySelector('[data-e2e="user-info"]')||detail;
  const self=location.pathname.replace(/\/$/,'')==='/user/self';
  const editable=/编辑(?:个人)?资料|编辑主页/.test(text(box)||body);
  if(!self&&!editable)return {};
  const title=box?.querySelector('[data-e2e="user-info-nickname"],[data-e2e="user-title"],h1')||
    document.querySelector('[data-e2e="user-info-nickname"],[data-e2e="user-title"]');
  const name=visible(title)?text(title).split('\n')[0].trim():'';
  // The signed-out screen also contains a full user profile with an h1
  // "未登录", tabs, and the regular followers / likes labels.
  const guest=/^(未登录|登录|点击登录|请先登录|登录后查看)$/.test(name)||/^未登录(?:\s|$)/.test(text(box));
  const loginPrompt=/扫码登录|抖音扫码|登录后(?:查看|即可|体验|解锁)|使用抖音.*扫一扫/.test(body);
  if(guest)return {signedOut:self&&!!detail&&loginPrompt};
  const avatarSelector='[data-e2e="user-avatar"] img,[data-e2e="user-info-avatar"] img,img[data-e2e="user-avatar"],img[class*="avatar" i],img[alt*="头像"]';
  // The avatar is a sibling of user-info in the current desktop layout.
  const img=box?.querySelector(avatarSelector)||box?.parentElement?.querySelector(avatarSelector)||
    detail?.querySelector('[data-e2e="user-avatar"] img,[data-e2e="user-info-avatar"] img')||
    [...(box?.parentElement?.querySelectorAll('img')||[])].find(i=>visible(i)&&i.width>=60&&i.width===i.height&&i.width<280);
  const hasProfile=!!name&&(editable||!!(self&&/抖音号[：:]|获赞/.test(text(box))));
  if(hasProfile&&(editable||!loginPrompt))return {self:true,nickname:name.slice(0,64),avatar:img?.currentSrc||img?.src||''};
  return {};
}

function setDetails(c){
  const {hostOnly,...details}=c;
  if(hostOnly)delete details.domain;
  return {...details,url:LIVE};
}

// Disposable official login surface. Only the authenticated LIVE site's
// session is retained in the operating system vault; no shared disk profile.
class CapturePortal{
  constructor(electron,getWindow){
    this.electron=electron;this.getWindow=getWindow;this.task=null;
  }
  cancel(){this.task?.finish({state:'cancelled'});}
  focus(){
    const w=this.task?.win;
    if(!w||w.isDestroyed())return;
    if(w.isMinimized())w.restore();
    w.show();w.focus();
  }
  run({visible,cookies=[]}){
    this.cancel();
    const {session,BrowserWindow}=this.electron;
    const ses=session.fromPartition('capture-'+randomUUID(),{cache:false});
    ses.setPermissionCheckHandler(()=>false);
    ses.setPermissionRequestHandler((_w,_p,done)=>done(false));
    ses.on('will-download',event=>event.preventDefault());
    ses.webRequest.onBeforeRequest({urls:['<all_urls>']},(req,done)=>{
      const cancel=req.resourceType==='mainFrame'?!official(req.url):
        req.resourceType==='media'||(!visible&&['image','font'].includes(req.resourceType));
      done({cancel});
    });
    const title=visible?'2CatPrice · 登录抖音采集账号':'2CatPrice · 确认采集账号';
    const parent=this.getWindow?.();
    const win=new BrowserWindow({title,width:1060,height:780,minWidth:640,minHeight:510,show:false,
      backgroundColor:'#161823',autoHideMenuBar:true,
      ...(visible&&parent&&!parent.isDestroyed()?{parent}:{}),
      webPreferences:{session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true,
        devTools:false,webSecurity:true,backgroundThrottling:false,spellcheck:false}});
    win.removeMenu();
    const wc=win.webContents;
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    wc.on('will-navigate',(event,url)=>{if(!official(url))event.preventDefault();});
    wc.on('will-redirect',(event,url,_inPlace,main)=>{if(main&&!official(url))event.preventDefault();});
    win.on('page-title-updated',event=>event.preventDefault());
    return new Promise(resolve=>{
      let ended=false,busy=false,loggedOutAt=0,acceptedAt=0,refreshed=false,documentReady=false;
      let poll,timeout;
      const finish=result=>{
        if(ended)return;
        ended=true;clearInterval(poll);clearTimeout(timeout);
        this.task=null;
        if(!win.isDestroyed())win.destroy();
        ses.clearStorageData().catch(()=>{});
        ses.closeAllConnections().catch(()=>{});
        resolve(result);
      };
      const unknown=()=>finish({state:'unknown'});
      this.task={win,finish};
      win.once('closed',()=>finish({state:visible?'cancelled':'unknown'}));
      wc.once('render-process-gone',unknown);
      wc.on('did-start-navigation',(_e,_url,inPlace,main)=>{
        if(main&&!inPlace){documentReady=false;loggedOutAt=0;}
      });
      wc.on('dom-ready',()=>{documentReady=true;void read();});
      const read=async()=>{
        if(ended||busy||!documentReady||!official(wc.getURL()))return;
        busy=true;
        try{
          const jar=liveCookies(await ses.cookies.get({url:LIVE}));
          if(ended)return;
          const active=jar.some(isLogin)&&!!header(jar);
          if(visible&&!active)return;
          // Read the loaded top frame, not the load event for every unrelated
          // asset on this page. A stalled video or font must not look like logout.
          const frame=wc.mainFrame;
          const page=await frame.executeJavaScript('('+ownProfile.toString()+')()',false);
          if(ended||!documentReady||frame!==wc.mainFrame||!official(wc.getURL()))return;
          if(active&&page?.self){
            return finish({state:'verified',nickname:page.nickname,avatar:page.avatar,cookies:jar});
          }
          if(!visible){
            // The SSR placeholder can be a fully rendered "未登录" profile
            // for several seconds. Even a persistent wall isn't sufficient
            // to delete a saved session. The account owner rechecks separately.
            loggedOutAt=page?.signedOut?(loggedOutAt||Date.now()):0;
            if(loggedOutAt&&Date.now()-loggedOutAt>=10000)
              return finish({state:active?'login-wall':'revoked'});
          }else if(active){
            // Some successful QR logins return to the feed. Navigate back
            // once to confirm *our* profile rather than reading the feed.
            acceptedAt||=Date.now();
            if(!refreshed&&Date.now()-acceptedAt>=2800){
              refreshed=true;void wc.loadURL(PROFILE).catch(()=>{});
            }
          }
        }catch{/* Page transition or a network failure, not a logout. */}
        finally{busy=false;}
      };
      timeout=setTimeout(unknown,visible?12*60*1000:30000);
      const open=async()=>{
        if(!visible){
          for(const c of liveCookies(cookies)){
            if(ended)return;
            await ses.cookies.set(setDetails(c));
          }
          if(!header(await ses.cookies.get({url:LIVE})))return unknown();
        }
        if(ended)return;
        if(visible)this.focus();
        poll=setInterval(read,900);
        await wc.loadURL(PROFILE);
        await read();
      };
      open().catch(err=>{if(err?.code!=='ERR_ABORTED')unknown();});
    });
  }
}

module.exports={CapturePortal,official,ownProfile,setDetails};
