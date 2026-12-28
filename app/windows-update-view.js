'use strict';
(async()=>{
  const api=window.desktop?.winUpdate;if(!api)return;
  const $=id=>document.getElementById(id),entry=$('winUpdateEntry'),dialog=$('winUpdateDialog');
  let state,action;
  function render(s){
    state=s;const p=s.phase;
    const has=!!s.version,notes=has?s.notes:'';
    entry.textContent=p==='ready'?'重启并更新':p==='downloading'?'下载 '+s.progress+'%':has&&!s.skipped?'更新到 v'+s.version:'检查更新';
    entry.classList.toggle('attention',has&&!s.skipped);
    $('wuTitle').textContent=has?'发现新版本':'软件更新';
    $('wuVersion').textContent='v'+(s.version||s.current);
    const copy={checking:'正在检查 GitHub 正式版…',empty:'此仓库暂未发布正式版本。',current:'已是最新正式版本。',
      available:s.resumable?'已保留下载进度。':'新版本已可用。',downloading:(s.resumable?'正在续传：':'正在下载：')+s.progress+'%。可以关闭弹窗，继续直播。',
      ready:'更新包已校验。重启会结束本次直播采集，请在方便时安装。',installing:'正在校验并启动安装程序…',
      'check-error':'检查失败：'+s.error,'download-error':s.resumable?'下载中断，进度已保留。'+s.error:'更新失败：'+s.error};
    $('wuStatus').textContent='当前版本 v'+s.current+'。'+(copy[p]||'');
    $('wuChanges').hidden=!notes;if($('wuNotes').textContent!==notes)$('wuNotes').textContent=notes;
    $('wuProgress').hidden=p!=='downloading'&&!s.resumable;$('wuProgress').value=s.progress;
    $('wuSkip').hidden=p!=='available'||s.skipped;
    const actions={available:[s.resumable?'继续下载':'立即更新','download'],ready:['重启并安装','install'],'download-error':[s.resumable?'继续下载':'重新下载','download'],
      downloading:['下载中…',null],installing:['正在安装…',null],checking:['检查中…',null]};
    const [label,method]=actions[p]||['重新检查','check'];action=method;$('wuAction').textContent=label;$('wuAction').disabled=!method;
  }
  async function invoke(method){try{render(await api[method]());}catch{render({...state,phase:'check-error',error:'更新服务未响应，请重试。'});}}
  try{render(await api.state());}catch{return;} // source runs and other platforms have no installed updater
  api.onState(render);entry.hidden=false;document.body.classList.add('has-win-update');
  entry.onclick=window.ButtonLoading.wrap(()=>{
    if(!dialog.open)window.RightFeedback.openPanel(dialog);
    if(!['downloading','ready','installing','download-error','checking'].includes(state.phase))return invoke('check');
  });
  dialog.addEventListener('close',()=>{window.RightFeedback.closePanel(dialog);entry.focus({preventScroll:true});});
  dialog.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();dialog.close();}});
  $('wuCancel').onclick=$('wuClose').onclick=window.ButtonLoading.wrap(()=>dialog.close());
  $('wuSkip').onclick=window.ButtonLoading.wrap(async()=>{await invoke('skip');dialog.close();});
  $('wuAction').onclick=window.ButtonLoading.wrap(()=>{if(action)return invoke(action);});
  window.addEventListener('online',()=>{
    if(state.phase==='download-error'&&state.resumable)void invoke('download');
    else if(state.phase==='check-error')void invoke('check');
  });
  // Background checks only update the permanent entry; never pop up over the live board.
  void invoke('check');setInterval(()=>{if(!dialog.open&&['current','empty','available','check-error'].includes(state.phase))void invoke('check');},4*3600000);
})()
