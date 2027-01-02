const state = {
  category: 'passenger',
  brand: null,
  series: null,
  model: null,
  registrationYear: '',
  registrationMonth: '',
  brands: [],
  seriesList: [],
  models: [],
  location: null
};

const catalogCache = {};
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const seenLogIds = new Set();
const $ = (selector) => document.querySelector(selector);

const vehicleDialog = $('#vehicleDialog');
const configurationDialog = $('#configurationDialog');
const configurationField = $('#configurationField');
const configurationValue = $('#configurationValue');
let modelOptionsRequest = null;
const brandIndex = $('#brandIndex');
const brandList = $('#brandList');
const seriesList = $('#seriesList');
const trimList = $('#trimList');
const vehicleValue = $('#vehicleValue');
const registrationYearSelect = $('#registrationYearSelect');
const registrationMonthSelect = $('#registrationMonthSelect');
const provinceSelect = $('#provinceSelect');
const citySelect = $('#citySelect');
let regionSelectRequest = null;
const formMessage = $('#formMessage');
const resultCard = $('#resultCard');

function createPickerSearch(dialog, placeholder) {
  const shell = dialog?.querySelector('.picker-dialog');
  const header = shell?.querySelector('.picker-header');
  if (!shell || !header) return null;
  const input = document.createElement('input');
  input.type = 'search';
  input.className = 'picker-search-input';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  input.autocomplete = 'off';
  header.classList.add('picker-header-with-search');
  header.insertBefore(input, header.querySelector('.close-button'));
  return input;
}

function filterPickerItems(container, keyword) {
  const query = String(keyword || '').trim().toLocaleLowerCase('zh-CN');
  const items = [...container.querySelectorAll('.picker-item')];
  items.forEach(item => {
    item.hidden = Boolean(query) && !item.textContent.toLocaleLowerCase('zh-CN').includes(query);
  });
  container.querySelectorAll('.brand-letter-heading').forEach(heading => {
    let sibling = heading.nextElementSibling;
    let hasVisibleItem = false;
    while (sibling && !sibling.classList.contains('brand-letter-heading')) {
      if (sibling.classList.contains('picker-item') && !sibling.hidden) hasVisibleItem = true;
      sibling = sibling.nextElementSibling;
    }
    heading.hidden = !hasVisibleItem;
  });
}

const vehicleSearchInput = createPickerSearch(vehicleDialog, '搜索品牌或车型');
const configurationSearchInput = createPickerSearch(configurationDialog, '搜索年份、配置或价格');
let vehicleSearchTimer = 0;
let vehicleSearchRevision = 0;

function applyVehicleSearch() {
  clearTimeout(vehicleSearchTimer);
  const keyword = String(vehicleSearchInput?.value || '').trim();
  const revision = ++vehicleSearchRevision;
  if (!keyword) {
    renderBrands();
    if (state.brand) renderSeries();
    else pickerStatus(seriesList, '请选择品牌');
    return;
  }

  const query = keyword.toLocaleLowerCase('zh-CN');
  renderBrandSearchResults(state.brands.filter(brand => brand.name.toLocaleLowerCase('zh-CN').includes(query)));
  pickerStatus(seriesList, '搜索中…');
  vehicleSearchTimer = setTimeout(async () => {
    try {
      const matches = await window.desktop.searchSeries(state.category, keyword);
      if (revision !== vehicleSearchRevision || keyword !== String(vehicleSearchInput?.value || '').trim()) return;
      renderSeriesSearchResults(matches);
    } catch {
      if (revision === vehicleSearchRevision) pickerStatus(seriesList, '搜索失败');
    }
  }, 120);
}

function applyConfigurationSearch() {
  filterPickerItems(trimList, configurationSearchInput?.value || '');
}

vehicleSearchInput?.addEventListener('input', applyVehicleSearch);
configurationSearchInput?.addEventListener('input', applyConfigurationSearch);
new MutationObserver(applyConfigurationSearch).observe(trimList, { childList: true });

let estimateTimer;
let estimateRunning = false;
let manualLoginRunning = false;
let lastSubmittedKey = '';
let lastSuccessfulQuote = null;
let estimateRevision = 0;
let pendingEstimateKey = '';
let latestQuoteRequestId = null;
const earlyQuoteUpdates = new Map();
const logOutput = $('#logOutput');
let regions = [];
let pendingProvinceId = '';
const cheQuotePool={key:'',revision:-1,accounts:[],poolAccounts:[]};

const loginPanel = $('#loginPanel');
const loginPanelHost = $('#loginPanelHost');
window.desktop.onLoginFormState(data => {
  if (loginPanel.hidden) return;
  const canShowLoginContent = data.ready || data.challenge;
  loginPanelHost.hidden = !canShowLoginContent;
  loginPanelHost.classList.toggle('has-challenge', data.challenge);
  $('#loginPanelSpinner').hidden = canShowLoginContent;
  $('#retryLoginPanel').hidden = data.notice !== 'error';
  $('#authNotice').textContent = data.challenge ? '请完成安全验证' :
    data.notice === 'error' ? (data.errorMessage || '发送未完成，请重试') :
    data.notice === 'timeout' ? '尚未确认验证码发送成功，请重试' : '';
  syncLoginPanelBounds();
});
let loginPanelFrame = 0;
function syncLoginPanelBounds() {
  if (loginPanelFrame) return;
  loginPanelFrame = requestAnimationFrame(() => {
    loginPanelFrame = 0;
    if (loginPanel.hidden || panelResizePointer !== null) return;
    if ($('#accountSettings').hidden || !$('#accountSettings').open || document.body.classList.contains('right-overlay-open')) {
      window.desktop.setLoginPanelBounds({x:0,y:0,width:0,height:0});
      return;
    }
    const { x, y, width, height } = loginPanelHost.getBoundingClientRect();
    const settingsNav = $('#settingsNav');
    if (settingsNav && !settingsNav.hidden && y < settingsNav.getBoundingClientRect().bottom) {
      window.desktop.setLoginPanelBounds({x:0,y:0,width:0,height:0});
      return;
    }
    window.desktop.setLoginPanelBounds({ x, y, width, height:document.body.classList.contains('has-win-update')?Math.max(0,Math.min(height,innerHeight-44-y)):height });
  });
}
window.desktop.onLoginPanelState(({ phase }) => {
  loginPanel.hidden = phase === 'closed';
  $('.app-shell').classList.toggle('login-open', !loginPanel.hidden);
  $('#loginPanelSpinner').hidden = phase !== 'loading';
  $('#retryLoginPanel').hidden = phase !== 'failed';
  loginPanelHost.hidden = phase !== 'ready';
  if (phase === 'closed') {
    $('#authNotice').textContent = '';
    refreshLoginStatus();
  }
  syncLoginPanelBounds();
});
$('#closeLoginPanel').addEventListener('click', window.ButtonLoading.wrap(() => window.desktop.closeLoginPanel()));
$('#retryLoginPanel').addEventListener('click', window.ButtonLoading.wrap(() => window.desktop.retryLoginPanel().catch(error=>appendLocalLog('登录页重试失败：'+error.message))));
new ResizeObserver(syncLoginPanelBounds).observe(loginPanelHost);
document.querySelectorAll('.settings-group').forEach(group=>group.addEventListener('toggle',syncLoginPanelBounds));
window.addEventListener('resize', syncLoginPanelBounds);
window.addEventListener('right-overlay-change', syncLoginPanelBounds);
window.addEventListener('settings-category-change', syncLoginPanelBounds);
window.addEventListener('scroll', syncLoginPanelBounds, true);

const panelShell = $('.app-shell');
const panelDivider = $('#panelDivider');
let panelResizePointer = null;
let preferredAccountWidth = 400;
let observedShellWidth = 0;
try {
  const saved = Number(localStorage.getItem('account-panel-width'));
  if (Number.isFinite(saved) && saved > 0) preferredAccountWidth = saved;
} catch {}

function panelWidthLimits() {
  const style = getComputedStyle(panelShell);
  const available = Math.max(0, panelShell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - panelDivider.offsetWidth);
  return {
    min: Math.min(260, available * 0.4),
    max: Math.max(0, available - Math.min(280, available * 0.45))
  };
}

function applyPanelWidth(width) {
  const limits = panelWidthLimits();
  const next = Math.round(Math.max(limits.min, Math.min(limits.max, width)));
  panelShell.style.setProperty('--account-width', `${next}px`);
  panelDivider.setAttribute('aria-valuemin', String(Math.round(limits.min)));
  panelDivider.setAttribute('aria-valuemax', String(Math.round(limits.max)));
  panelDivider.setAttribute('aria-valuenow', String(next));
  panelDivider.setAttribute('aria-valuetext', `右侧宽度 ${next} 像素`);
  syncLoginPanelBounds();
  return next;
}

function savePanelWidth() {
  try { localStorage.setItem('account-panel-width', String(preferredAccountWidth)); } catch {}
}

panelDivider.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  panelResizePointer = event.pointerId;
  panelDivider.setPointerCapture(event.pointerId);
  document.body.classList.add('resizing-panels');
  if (!loginPanel.hidden) window.desktop.setLoginPanelBounds({ x: 0, y: 0, width: 0, height: 0 });
});
panelDivider.addEventListener('pointermove', event => {
  if (panelResizePointer !== event.pointerId) return;
  const bounds = panelShell.getBoundingClientRect();
  const padding = parseFloat(getComputedStyle(panelShell).paddingRight);
  preferredAccountWidth = applyPanelWidth(bounds.right - padding - event.clientX - panelDivider.offsetWidth / 2);
});
function finishPanelResize(event) {
  if (panelResizePointer !== event.pointerId) return;
  panelResizePointer = null;
  document.body.classList.remove('resizing-panels');
  if (panelDivider.hasPointerCapture(event.pointerId)) panelDivider.releasePointerCapture(event.pointerId);
  savePanelWidth();
  syncLoginPanelBounds();
}
panelDivider.addEventListener('pointerup', finishPanelResize);
panelDivider.addEventListener('pointercancel', finishPanelResize);
panelDivider.addEventListener('lostpointercapture', finishPanelResize);
panelDivider.addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const limits = panelWidthLimits();
  const current = Number(panelDivider.getAttribute('aria-valuenow'));
  const next = event.key === 'Home' ? limits.max : event.key === 'End' ? limits.min : current + (event.key === 'ArrowLeft' ? 20 : -20);
  preferredAccountWidth = applyPanelWidth(next);
  savePanelWidth();
});
new ResizeObserver(() => {
  if (observedShellWidth === panelShell.clientWidth) return;
  observedShellWidth = panelShell.clientWidth;
  applyPanelWidth(preferredAccountWidth);
}).observe(panelShell);
applyPanelWidth(preferredAccountWidth);

const inlinePickers = [
  { panel: vehicleDialog, field: $('#vehicleField') },
  { panel: configurationDialog, field: configurationField },
];
inlinePickers.forEach(({ panel, field }) => {
  field.after(panel);
  panel.classList.add('inline-picker');
  field.setAttribute('aria-controls', panel.id);
  field.setAttribute('aria-expanded', 'false');
  panel.addEventListener('close', () => field.setAttribute('aria-expanded', String(panel.open)));
});

function toggleInlinePicker(panel) {
  const selected = inlinePickers.find(item => item.panel === panel);
  if (panel.open) {
    panel.close();
    selected.field.setAttribute('aria-expanded', 'false');
    return false;
  }
  inlinePickers.forEach(item => {
    if (item.panel.open) item.panel.close();
    item.field.setAttribute('aria-expanded', 'false');
  });
  panel.show();
  selected.field.setAttribute('aria-expanded', 'true');
  return true;
}

document.addEventListener('pointerdown', event => {
  inlinePickers.forEach(({ panel, field }) => {
    if (panel.open && !panel.contains(event.target) && !field.contains(event.target)) {
      panel.close();
      field.setAttribute('aria-expanded', 'false');
    }
  });
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const selected = inlinePickers.find(item => item.panel.open);
  if (!selected) return;
  event.preventDefault();
  selected.panel.close();
  selected.field.setAttribute('aria-expanded', 'false');
  selected.field.focus({ preventScroll: true });
});

function formatLogTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString('zh-CN', { hour12: false });
}

function appendLog(entry) {
  if (entry.id && seenLogIds.has(entry.id)) return;
  if (entry.id) seenLogIds.add(entry.id);
  const safeMessage = String(entry.message || '')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[服务地址]')
    .replace(/车\s*300|che300/gi, '数据服务');
  const line = '[' + formatLogTime(entry.time || Date.now()) + '] ' + safeMessage;
  logOutput.textContent += (logOutput.textContent ? '\n' : '') + line;
  const lines = logOutput.textContent.split('\n');
  if (lines.length > 200) logOutput.textContent = lines.slice(-200).join('\n');
  logOutput.scrollTop = logOutput.scrollHeight;
}

function appendLocalLog(message) {
  appendLog({ time: Date.now(), message });
}

const douyinRoomInput = $('#douyinRoomInput');
const connectDouyinBridgeButton = $('#connectDouyinBridge');
const disconnectDouyinBridgeButton = $('#disconnectDouyinBridge');
let liveConnectAttempt=0;
let liveConnectOperation=null,liveConnectError='';
const douyinBridgeMessage = $('#douyinBridgeMessage');
const douyinBridgeBadge = $('#douyinBridgeBadge');
const douyinProcessStatus = $('#douyinProcessStatus');
const douyinConnectionStatus = $('#douyinConnectionStatus');
const douyinLastComment = $('#douyinLastComment');

function setDouyinBridgeMessage(message, level = 'info') {
  douyinBridgeMessage.textContent = message || '';
  douyinBridgeMessage.className = 'douyin-bridge-message' + (message ? ` ${level}` : '');
}

function renderDouyinBridgeStatus(status = {}) {
  const processState = status.process?.state || 'idle';
  const connectionState = status.state || 'idle';
  const capture=status.process?.capture?.room===status.room ? status.process?.capture : null;
  const phase=capture?.phase;
  const mode=capture?.mode;
  const anchor=capture?.anchor ? '「'+capture.anchor+'」' : '';
  const roomState=connectionState==='connected'&&({'offline':'未开播','ended':'已下播','not-found':'未找到'})[phase];
  const listening=connectionState==='connected' && phase==='listening';
  const processLabels = {
    idle: '未启动', 'waiting-room': '等待直播间号', starting: '启动中', running: '运行中',
    stopping: '停止中', stopped: '已停止', error: '启动失败'
  };
  const connectionLabels = {
    idle: '未连接', connecting: '连接中', connected: '已连接',
    disconnected: '已断开，自动重连', error: '连接异常', closed: '已断开'
  };
  const waitingForRoom = ['idle', 'waiting-room', 'stopped'].includes(processState)
    && ['idle', 'closed'].includes(connectionState);
  const badgeState = processState === 'error' || connectionState === 'error' || roomState==='未找到'
    ? 'error' : listening ? 'connected' : waitingForRoom ? 'idle' : 'pending';
  const badgeLabels = {
    connected: '采集中', pending: connectionState==='connected'?'准备采集':'启动中', error: '有异常',
    idle: status.room ? '已断开' : '待配置'
  };
  douyinBridgeBadge.className = `douyin-bridge-badge ${badgeState}`;
  douyinBridgeBadge.textContent = roomState || badgeLabels[badgeState];
  douyinProcessStatus.textContent = processLabels[processState] || processState;
  douyinConnectionStatus.textContent = connectionState==='connected'?'本地桥已连接':connectionLabels[connectionState] || connectionState;
  if (status.room && document.activeElement !== douyinRoomInput) douyinRoomInput.value = status.room;

  const errorMessage = processState === 'error'
    ? status.process?.lastError
    : connectionState === 'error' ? status.lastError : '';
  // Periodic idle/closed events describe the collector, not the pending login
  // check. Keep its progress (or failure) instead of erasing it with "已断开".
  if(waitingForRoom&&(liveConnectOperation||liveConnectError)){
    setDouyinBridgeMessage(liveConnectOperation?.message||liveConnectError,liveConnectOperation?'info':'error');
    return;
  }
  if (errorMessage) setDouyinBridgeMessage(errorMessage, 'error');
  else if (roomState) {
    if(phase==='not-found')setDouyinBridgeMessage('未找到直播间，请核对抖音号或粘贴直播间链接。','error');
    else setDouyinBridgeMessage(anchor+(phase==='ended'?'直播已结束，继续处理队列。':'暂未开播，开播后自动连接。'),'info');
  }
  else if (listening) setDouyinBridgeMessage(mode==='direct'?'已直连'+anchor+'，正在监听新评论。':mode==='browser'?'网页采集中，正在监听新评论。':'正在监听新评论，匹配成功后才会报价。', 'success');
  else if (connectionState==='connected' && mode==='direct') setDouyinBridgeMessage('正在直连直播间…','info');
  else if (connectionState==='connected' && mode==='browser' && phase==='opening') setDouyinBridgeMessage('正在连接备用网页…','info');
  else if (connectionState==='connected') setDouyinBridgeMessage(phase==='waiting-chat'
    ?'已打开直播间，等待读到评论区。首次显示的已有留言不会报价。'
    :'本地桥已连通，正在打开或重连直播间…','info');
  else if (waitingForRoom && status.room) setDouyinBridgeMessage('已断开，点击「连接直播间」开始采集。', 'info');
  else if (processState === 'waiting-room') setDouyinBridgeMessage('请填写抖音号、直播间号或链接。', 'info');
  else if (processState === 'starting' || connectionState === 'connecting') setDouyinBridgeMessage('正在启动内置桥接并连接直播间…', 'info');
  else if (connectionState === 'disconnected') setDouyinBridgeMessage('桥接连接断开，正在自动重连…', 'error');
}

async function connectDouyinBridgeFromForm() {
  const attempt=++liveConnectAttempt;
  const operation=window.LiveConnectWait.createScope();
  liveConnectOperation=operation;liveConnectError='';
  operation.message='正在检查登录账号…';
  connectDouyinBridgeButton.disabled = true;
  setDouyinBridgeMessage(operation.message, 'info');
  try {
    const access=await operation.wait(()=>window.desktop.checkLiveAccounts(),{
      timeoutMs:window.LiveConnectWait.ACCOUNT_IPC_TIMEOUT_MS,
      message:'登录账号检查未响应，请在“账号管理”刷新账号后重试。'});
    if(attempt!==liveConnectAttempt)return;
    if(!access.ok){
      liveConnectError=access.message;
      setDouyinBridgeMessage(access.message,'error');
      return;
    }
    const value = douyinRoomInput.value.trim();
    if (!value) {
      liveConnectError='请先填写抖音号、直播间号或链接。';
      setDouyinBridgeMessage(liveConnectError, 'error');
      douyinRoomInput.focus();
      return;
    }
    operation.message='正在启动内置桥接…';
    setDouyinBridgeMessage(operation.message, 'info');
    const status=await operation.wait(()=>window.desktop.setLiveRoom(value),{
      timeoutMs:window.LiveConnectWait.CONNECT_TIMEOUT_MS,message:'直播连接超时，请重试。'});
    if(attempt!==liveConnectAttempt)return;
    liveConnectOperation=null;
    renderDouyinBridgeStatus(status);
    // Only this accepted user action enables playback and replies. A bridge
    // heartbeat/reconnect must not turn a manually disabled switch back on.
    if(status?.captureRequested){
      const current=()=>attempt===liveConnectAttempt;
      window.enableLiveVoice?.(current);
      void window.enableLiveDoubao?.(current);
    }
  } catch (error) {
    if(attempt!==liveConnectAttempt||error.code==='LIVE_CONNECT_CANCELLED')return;
    // Issue cancellation now, before allowing a new click. Never apply the
    // late response, which may belong to a newer connect/disconnect operation.
    if(error.code==='LIVE_CONNECT_TIMEOUT')void window.desktop.disconnectLiveBridge().catch(()=>{});
    const accountError=String(error.message||'').split('LIVE_ACCOUNT_REQUIRED: ')[1];
    const message=accountError||error.message||'连接前检查失败，请重试。';
    liveConnectError=message;
    setDouyinBridgeMessage(message, 'error');
  } finally {
    operation.cancel();
    if(attempt===liveConnectAttempt){
      liveConnectOperation=null;
      connectDouyinBridgeButton.disabled = false;
    }
  }
}

async function disconnectDouyinBridgeFromForm() {
  const attempt=++liveConnectAttempt;
  window.cancelLiveDoubaoStart?.();
  liveConnectOperation?.cancel();liveConnectOperation=null;liveConnectError='';
  connectDouyinBridgeButton.disabled=false;
  const operation=window.LiveConnectWait.createScope();
  disconnectDouyinBridgeButton.disabled = true;
  try {
    const status=await operation.wait(()=>window.desktop.disconnectLiveBridge(),{
      timeoutMs:window.LiveConnectWait.DISCONNECT_TIMEOUT_MS,message:'断开请求未响应，请重试。'});
    if(attempt!==liveConnectAttempt)return;
    renderDouyinBridgeStatus(status);
    setDouyinBridgeMessage('已断开抖音评论桥。', 'info');
  } catch (error) {
    if(attempt!==liveConnectAttempt)return;
    liveConnectError=error.message || '断开操作未完成。';
    setDouyinBridgeMessage(error.message || '断开操作未完成。', 'error');
  } finally {
    operation.cancel();
    disconnectDouyinBridgeButton.disabled = false;
  }
}

connectDouyinBridgeButton.addEventListener('click', window.ButtonLoading.wrap(connectDouyinBridgeFromForm));
disconnectDouyinBridgeButton.addEventListener('click', window.ButtonLoading.wrap(disconnectDouyinBridgeFromForm));
douyinRoomInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    window.ButtonLoading.run(connectDouyinBridgeButton,connectDouyinBridgeFromForm);
  }
});
window.desktop.onLiveStatus(renderDouyinBridgeStatus);
let lastCommentEvent=null;
window.desktop.onLiveComment(comment => {
  lastCommentEvent=comment;
  const name = String(comment?.name || '直播观众');
  const text = String(comment?.text || '').trim();
  douyinLastComment.textContent = text ? `${name}：${text}` : `${name}：收到评论，但正文为空`;
});
// Only update the latest comment if the quote belongs to that exact event.
window.desktop.onQuoteBoard(({current,pending=[],history=[]})=>{
  const c=lastCommentEvent;
  if(!c?.eventId)return;
  const job=[current,...pending,...history].find(j=>j?.avatar && j.id===c.id && j.eventId===c.eventId && j.room===c.room);
  if(!job || douyinLastComment.querySelector('img')?.src===job.avatar)return;
  const img=document.createElement('img');
  img.alt='';img.referrerPolicy='no-referrer';img.addEventListener('error',()=>img.remove(),{once:true});
  img.src=job.avatar;douyinLastComment.prepend(img);
});
window.desktop.getLiveStatus()
  .then(renderDouyinBridgeStatus)
  .catch(error => setDouyinBridgeMessage('读取抖音桥状态失败：' + error.message, 'error'));

function clearPrices(message = '完成车辆信息并估值后显示收车价') {
  setPriceLoading(false);
  $('#vehiclePhotoCard').hidden = true;
  $('#vehiclePhoto').removeAttribute('src');
  $('#primaryPrice').textContent = '--';
  $('#resultBody').textContent = message;
  resultCard.hidden = false;
}

function pickerStatus(container, text) {
  container.replaceChildren();
  const status = document.createElement('span');
  status.className = 'picker-status';
  if (/失败|超时|错误|error|ERR_|timeout|车\s*300|che300/i.test(String(text))) {
    appendLocalLog('选项加载异常：' + text);
    status.textContent = '';
  } else status.textContent = text;
  container.append(status);
}

function createPickerItem(item, active, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'picker-item' + (active ? ' active' : '');
  button.textContent = item.name;
  button.title = item.name;
  if (item.catalogPrice) {
    const name = document.createElement('span');
    name.className = 'picker-item-name';
    name.textContent = item.name;
    const price = document.createElement('span');
    price.className = 'picker-item-price';
    price.textContent = item.catalogPrice;
    button.classList.add('priced-model');
    button.replaceChildren(name, price);
    button.title = item.name + ' ' + item.catalogPrice;
  }
  button.addEventListener('click', window.ButtonLoading.wrap(onClick));
  return button;
}

function centerSelectedItem(container) {
  const active = container.querySelector('.picker-item.active, .date-option.active');
  if (!active) return;
  const top = active.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
  container.scrollTo({ top: Math.max(0, top - (container.clientHeight - active.offsetHeight) / 2), behavior: 'instant' });
}

function restoreVehiclePickerPosition() {
  requestAnimationFrame(() => {
    centerSelectedItem(brandList);
    centerSelectedItem(seriesList);
    centerSelectedItem(trimList);
  });
}



function resetRegistration() {
  state.registrationYear = '';
  state.registrationMonth = '';
  renderRegistrationYears();
}

function replaceSelectOptions(select, items, placeholder, selected = '') {
  select.replaceChildren(new Option(placeholder, ''));
  for (const item of items) select.add(new Option(item.name, String(item.id)));
  const value = String(selected || '');
  select.value = items.some(item => String(item.id) === value) ? value : '';
  select.disabled = !items.length;
}

function registrationYearRange() {
  const currentYear = new Date().getFullYear();
  const modelYear = Number.parseInt(state.model?.year, 10) || currentYear;
  const rawMin = Number.parseInt(state.model?.minRegistrationYear, 10) || modelYear;
  const rawMax = Number.parseInt(state.model?.maxRegistrationYear, 10) || modelYear;
  const minimum = Math.min(rawMin, rawMax);
  const maximum = Math.max(rawMin, rawMax);
  return Array.from({ length: maximum - minimum + 1 }, (_item, index) => minimum + index);
}

function renderRegistrationYears() {
  const years = state.model ? registrationYearRange() : [];
  replaceSelectOptions(registrationYearSelect, years.map(year => ({ id: year, name: String(year) })), '年份', state.registrationYear);
  if (state.registrationYear !== registrationYearSelect.value) {
    state.registrationYear = registrationYearSelect.value;
    state.registrationMonth = '';
  }
  renderRegistrationMonths();
}

function renderRegistrationMonths() {
  const months = state.registrationYear ? Array.from({ length: 12 }, (_, index) => ({ id: index + 1, name: String(index + 1).padStart(2, '0') })) : [];
  replaceSelectOptions(registrationMonthSelect, months, '月份', state.registrationMonth);
  state.registrationMonth = registrationMonthSelect.value;
}

function brandGroupId(initial) {
  return 'brand-group-' + initial;
}

function renderBrands() {
  brandList.replaceChildren();
  brandIndex.replaceChildren();
  brandList.scrollTop = 0;

  const groups = new Map(alphabet.map((letter) => [letter, []]));
  state.brands.forEach((brand) => {
    const initial = String(brand.initial || '').toUpperCase();
    if (groups.has(initial)) groups.get(initial).push(brand);
  });

  alphabet.forEach((initial) => {
    const brands = groups.get(initial);
    const indexButton = document.createElement('button');
    indexButton.type = 'button';
    indexButton.textContent = initial;
    indexButton.classList.toggle('unavailable', brands.length === 0);
    indexButton.disabled = brands.length === 0;
    indexButton.setAttribute('aria-label', '跳转到' + initial + '开头的品牌');
    indexButton.addEventListener('click', window.ButtonLoading.wrap(() => {
      const heading = document.getElementById(brandGroupId(initial));
      if (!heading) return;
      const top = heading.getBoundingClientRect().top - brandList.getBoundingClientRect().top + brandList.scrollTop;
      brandList.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
      brandIndex.querySelectorAll('button').forEach(button => button.classList.toggle('active', button === indexButton));
      appendLocalLog('品牌列表定位到：' + initial);
    }));
    brandIndex.append(indexButton);

    if (!brands.length) return;
    const heading = document.createElement('div');
    heading.className = 'brand-letter-heading';
    heading.id = brandGroupId(initial);
    heading.textContent = initial;
    brandList.append(heading);

    brands.forEach((brand) => {
      const brandButton = createPickerItem(brand, state.brand?.id === brand.id, () => selectBrand(brand));
      brandList.append(brandButton);
    });
  });

}

async function selectBrand(brand) {
  if (state.brand?.id === brand.id && state.seriesList.length) {
    renderBrands();
    renderSeries();
    return;
  }
  state.brand = brand;
  state.series = null;
  state.model = null;
  state.seriesList = [];
  state.models = [];
  resetRegistration();
  syncVehicleFields();
  scheduleEstimate();
  pickerStatus(seriesList, '加载中…');
  trimList.replaceChildren();
  appendLocalLog('选择品牌：' + brand.name + '，开始加载车系');
  try {
    const loaded = await window.desktop.getSeries(state.category, brand.id);
    if (state.brand?.id !== brand.id) return;
    state.seriesList = loaded;
    renderBrands();
    renderSeries();
  } catch (error) {
    if (state.brand?.id === brand.id) pickerStatus(seriesList, error.message || '加载失败');
  }
}

async function selectSeries(series, brand = state.brand) {
  if (!brand) return;
  let availableSeries = state.brand?.id === brand.id ? state.seriesList : [];
  if (!availableSeries.some(item => String(item.id) === String(series.id))) {
    pickerStatus(seriesList, '加载中…');
    availableSeries = await window.desktop.getSeries(state.category, brand.id);
  }
  const selectedSeries = availableSeries.find(item => String(item.id) === String(series.id)) || series;
  const changed = state.brand?.id !== brand.id || state.series?.id !== selectedSeries.id;
  state.brand = brand;
  state.seriesList = availableSeries;
  state.series = selectedSeries;
  if (changed) {
    state.model = null;
    state.models = [];
    resetRegistration();
    scheduleEstimate();
  }
  syncVehicleFields();
  vehicleDialog.close();
  toggleInlinePicker(configurationDialog);
  appendLocalLog('选择车系：' + selectedSeries.name + '，开始选择配置');
  await loadModelOptions();
  requestAnimationFrame(() => centerSelectedItem(trimList));
}

function renderBrandSearchResults(brands) {
  brandIndex.replaceChildren();
  brandList.replaceChildren();
  if (!brands.length) {
    pickerStatus(brandList, '未找到品牌');
    return;
  }
  brands.forEach(brand => brandList.append(createPickerItem(brand, state.brand?.id === brand.id, () => selectBrand(brand))));
}

function renderSeriesSearchResults(seriesItems) {
  seriesList.replaceChildren();
  if (!seriesItems.length) {
    pickerStatus(seriesList, '未找到车系');
    return;
  }
  seriesItems.forEach(series => {
    const brand = state.brands.find(item => String(item.id) === String(series.brandId)) || {
      id: String(series.brandId), name: series.brandName, initial: series.brandInitial || '#'
    };
    const button = createPickerItem({ ...series, name: series.name + ' · ' + series.brandName },
      state.series?.id === series.id && state.brand?.id === brand.id,
      () => selectSeries(series, brand));
    button.classList.add('series-search-result');
    button.title = series.brandName + ' · ' + series.name;
    seriesList.append(button);
  });
}

function shortConfigurationName(model) {
  const fullName = String(model.name || '').trim();
  const year = fullName.match(/^\d{4}\s*款\s*/);
  let name = year ? fullName.slice(year[0].length) : fullName;
  const brand = String(state.brand?.name || '').trim();
  const series = String(state.series?.name || '').trim();
  const prefixes = [...new Set([brand && series ? brand + ' ' + series : '', series, brand])]
    .filter(Boolean).sort((a, b) => b.length - a.length);
  for (let pass = 0; pass < 2; pass += 1) {
    for (const prefix of prefixes) {
      const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
      const next = name.replace(new RegExp('^' + escaped + '(?=\\s|$)\\s*', 'i'), '').trim();
      if (next !== name) { name = next; break; }
    }
  }
  if (!name) return fullName;
  return (year ? year[0].trim() + ' ' : '') + name;
}

function syncVehicleFields() {
  vehicleValue.textContent = state.series?.name || '请选择车型';
  vehicleValue.title = state.series?.name || '';
  vehicleValue.classList.toggle('placeholder', !state.series);
  configurationField.disabled = !state.series;
  configurationValue.textContent = state.model
    ? shortConfigurationName(state.model) + (state.model.catalogPrice ? ' · ' + state.model.catalogPrice : '')
    : state.series ? '请选择配置' : '请先选择车型';
  configurationValue.title = state.model?.name || '';
  configurationValue.classList.toggle('placeholder', !state.model);
}

async function loadModelOptions() {
  if (!state.brand || !state.series) return;
  if (state.models.length) { renderModels(); return; }
  const { category } = state;
  const brandId = state.brand.id;
  const seriesId = state.series.id;
  const key = JSON.stringify([category, brandId, seriesId]);
  if (modelOptionsRequest?.key === key) return modelOptionsRequest.task;
  pickerStatus(trimList, '加载中…');
  const request = { key };
  request.task = window.desktop.getModels(category, brandId, seriesId).then(loaded => {
    if (state.category !== category || state.brand?.id !== brandId || state.series?.id !== seriesId) return;
    state.models = loaded;
    renderModels();
  }).catch(error => {
    if (state.category === category && state.brand?.id === brandId && state.series?.id === seriesId) {
      pickerStatus(trimList, error.message || '加载失败');
    }
  }).finally(() => {
    if (modelOptionsRequest === request) modelOptionsRequest = null;
  });
  modelOptionsRequest = request;
  return request.task;
}

function renderSeries() {
  seriesList.replaceChildren();
  state.seriesList.forEach((series) => {
    const seriesButton = createPickerItem(series, state.series?.id === series.id, () => selectSeries(series));
    seriesList.append(seriesButton);
  });
}

function renderModels() {
  trimList.replaceChildren();
  state.models.forEach((model) => {
    trimList.append(createPickerItem({ ...model, name: shortConfigurationName(model) }, state.model?.id === model.id, () => {
      const changedModel = state.model?.id !== model.id;
      state.model = model;
      if (changedModel) renderRegistrationYears();
      renderModels();
      syncVehicleFields();
      formMessage.textContent = '';
      clearPrices();
      appendLocalLog('具体车型已确认：' + model.name + '，可选上牌年份 ' + model.minRegistrationYear + '-' + model.maxRegistrationYear);
      configurationDialog.close();
      scheduleEstimate();
    }));
  });
}

async function loadBrands() {
  const cached = catalogCache[state.category];
  if (cached) {
    state.brands = cached;
    renderBrands();
    if (state.brand) renderSeries();
    if (state.series) renderModels();
    return;
  }

  brandIndex.replaceChildren();
  pickerStatus(brandList, '加载中…');
  seriesList.replaceChildren();
  trimList.replaceChildren();

  try {
    state.brands = await window.desktop.getBrands(state.category);
    catalogCache[state.category] = state.brands;
    if (state.brands.length) {
      renderBrands();
    } else {
      pickerStatus(brandList, '暂无品牌');
    }
  } catch (error) {
    pickerStatus(brandList, '加载失败');
    formMessage.textContent = '';
    appendLocalLog('加载失败：' + error.message);
  }
}

$('#vehicleField').addEventListener('click', window.ButtonLoading.wrap(async () => {
  formMessage.textContent = '';
  if (!toggleInlinePicker(vehicleDialog)) return;
  appendLocalLog('打开车型选择器');
  await loadBrands();
  restoreVehiclePickerPosition();
}));

configurationField.addEventListener('click', window.ButtonLoading.wrap(async () => {
  if (!state.series || !toggleInlinePicker(configurationDialog)) return;
  await loadModelOptions();
  requestAnimationFrame(() => centerSelectedItem(trimList));
}));

registrationYearSelect.addEventListener('change', () => {
  state.registrationYear = registrationYearSelect.value;
  renderRegistrationMonths();
  scheduleEstimate();
});
registrationMonthSelect.addEventListener('change', () => {
  state.registrationMonth = registrationMonthSelect.value;
  scheduleEstimate();
});


function renderCities() {
  const province = regions.find(item => String(item.id) === pendingProvinceId);
  replaceSelectOptions(citySelect, province?.cities || [], '城市', state.location?.cityId);
  citySelect.title = state.location?.cityName || '';
}

function renderProvinces() {
  pendingProvinceId = state.location ? String(state.location.provinceId) : pendingProvinceId;
  replaceSelectOptions(provinceSelect, regions, '省份', pendingProvinceId);
  pendingProvinceId = provinceSelect.value;
  provinceSelect.title = regions.find(item => String(item.id) === pendingProvinceId)?.name || '';
  renderCities();
}

async function loadRegionSelects() {
  if (regions.length) return;
  if (regionSelectRequest) return regionSelectRequest;
  provinceSelect.disabled = true;
  regionSelectRequest = window.desktop.getRegions().then(items => {
    regions = items;
    renderProvinces();
  }).catch(error => {
    provinceSelect.replaceChildren(new Option('点击重试', ''));
    provinceSelect.disabled = false;
    appendLocalLog('地区加载失败：' + error.message);
  }).finally(() => { regionSelectRequest = null; });
  return regionSelectRequest;
}
provinceSelect.addEventListener('focus', loadRegionSelects);
provinceSelect.addEventListener('pointerdown', loadRegionSelects);
provinceSelect.addEventListener('change', () => {
  pendingProvinceId = provinceSelect.value;
  state.location = null;
  provinceSelect.title = regions.find(item => String(item.id) === pendingProvinceId)?.name || '';
  renderCities();
  scheduleEstimate();
});
citySelect.addEventListener('change', () => {
  const province = regions.find(item => String(item.id) === pendingProvinceId);
  const city = province?.cities.find(item => String(item.id) === citySelect.value);
  state.location = city ? { provinceId: String(province.id), cityId: String(city.id), provinceName: province.name, cityName: city.name } : null;
  citySelect.title = city?.name || '';
  scheduleEstimate();
});
loadRegionSelects();
renderRegistrationYears();

const movableVehiclePhoto = $('#vehiclePhotoEditor');
const vehiclePhotoImage = $('#vehiclePhoto');
const vehiclePhotoStage = $('#vehiclePhotoStage');
const vehiclePhotoResizeHandles = [...document.querySelectorAll('.vehicle-photo-resize-handle')];
const defaultVehiclePhotoPosition = { x: 0.5, y: 0 };
const defaultVehiclePhotoScale = 1;
const minimumVehiclePhotoScale = 0.25;
const maximumVehiclePhotoScale = 5;
const vehiclePhotoBaseWidth = 280;
let vehiclePhotoPosition = { ...defaultVehiclePhotoPosition };
let vehiclePhotoScale = defaultVehiclePhotoScale;
let vehiclePhotoDrag = null;
let vehiclePhotoResize = null;
try {
  const saved = JSON.parse(localStorage.getItem('vehicle-photo-position'));
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    vehiclePhotoPosition = { x: Math.max(0, Math.min(1, saved.x)), y: Math.max(0, Math.min(1, saved.y)) };
    if (Number.isFinite(saved.scale)) {
      vehiclePhotoScale = Math.max(minimumVehiclePhotoScale, Math.min(maximumVehiclePhotoScale, saved.scale));
    }
  }
} catch {}

function vehiclePhotoMovementRange() {
  return {
    x: vehiclePhotoStage.clientWidth - movableVehiclePhoto.offsetWidth,
    y: vehiclePhotoStage.clientHeight - movableVehiclePhoto.offsetHeight
  };
}

function applyVehiclePhotoPosition() {
  if (!vehiclePhotoStage.clientWidth) return;
  const range = vehiclePhotoMovementRange();
  movableVehiclePhoto.style.left = `${range.x * vehiclePhotoPosition.x}px`;
  movableVehiclePhoto.style.top = `${range.y * vehiclePhotoPosition.y}px`;
}

function saveVehiclePhotoPosition() {
  try {
    localStorage.setItem('vehicle-photo-position', JSON.stringify({ ...vehiclePhotoPosition, scale: vehiclePhotoScale }));
  } catch {}
}

function setVehiclePhotoScale(nextScale, preserveCenter = true) {
  const oldRange = vehiclePhotoMovementRange();
  const oldLeft = oldRange.x * vehiclePhotoPosition.x;
  const oldTop = oldRange.y * vehiclePhotoPosition.y;
  const oldCenter = {
    x: oldLeft + movableVehiclePhoto.offsetWidth / 2,
    y: oldTop + movableVehiclePhoto.offsetHeight / 2
  };
  vehiclePhotoScale = Math.max(minimumVehiclePhotoScale, Math.min(maximumVehiclePhotoScale, nextScale));
  movableVehiclePhoto.style.width = `${vehiclePhotoBaseWidth * vehiclePhotoScale}px`;
  const ratio = vehiclePhotoImage.naturalWidth ? vehiclePhotoImage.naturalHeight / vehiclePhotoImage.naturalWidth : 170 / 280;
  movableVehiclePhoto.style.height = `${vehiclePhotoBaseWidth * vehiclePhotoScale * ratio}px`;
  const range = vehiclePhotoMovementRange();
  const desiredLeft = preserveCenter ? oldCenter.x - movableVehiclePhoto.offsetWidth / 2 : oldLeft;
  const desiredTop = preserveCenter ? oldCenter.y - movableVehiclePhoto.offsetHeight / 2 : oldTop;
  vehiclePhotoPosition.x = range.x ? Math.max(0, Math.min(1, desiredLeft / range.x)) : 0.5;
  vehiclePhotoPosition.y = range.y ? Math.max(0, Math.min(1, desiredTop / range.y)) : 0.5;
  applyVehiclePhotoPosition();
  saveVehiclePhotoPosition();
}

function finishVehiclePhotoDrag(event) {
  if (!vehiclePhotoDrag || vehiclePhotoDrag.pointerId !== event.pointerId) return;
  vehiclePhotoDrag = null;
  movableVehiclePhoto.classList.remove('is-dragging');
  if (movableVehiclePhoto.hasPointerCapture(event.pointerId)) movableVehiclePhoto.releasePointerCapture(event.pointerId);
  saveVehiclePhotoPosition();
}

movableVehiclePhoto.addEventListener('dragstart', event => event.preventDefault());
movableVehiclePhoto.addEventListener('pointerdown', event => {
  if (event.button !== 0 || vehiclePhotoDrag || vehiclePhotoResize || event.target.closest('.vehicle-photo-resize-handle')) return;
  event.preventDefault();
  const range = vehiclePhotoMovementRange();
  vehiclePhotoDrag = {
    pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY,
    left: range.x * vehiclePhotoPosition.x, top: range.y * vehiclePhotoPosition.y
  };
  movableVehiclePhoto.setPointerCapture(event.pointerId);
  movableVehiclePhoto.focus({ preventScroll: true });
  movableVehiclePhoto.classList.add('is-dragging');
});
movableVehiclePhoto.addEventListener('pointermove', event => {
  if (!vehiclePhotoDrag || vehiclePhotoDrag.pointerId !== event.pointerId) return;
  const range = vehiclePhotoMovementRange();
  const left = vehiclePhotoDrag.left + event.clientX - vehiclePhotoDrag.clientX;
  const top = vehiclePhotoDrag.top + event.clientY - vehiclePhotoDrag.clientY;
  if (range.x) vehiclePhotoPosition.x = Math.max(0, Math.min(1, left / range.x));
  if (range.y) vehiclePhotoPosition.y = Math.max(0, Math.min(1, top / range.y));
  applyVehiclePhotoPosition();
});
movableVehiclePhoto.addEventListener('pointerup', finishVehiclePhotoDrag);
movableVehiclePhoto.addEventListener('pointercancel', finishVehiclePhotoDrag);
movableVehiclePhoto.addEventListener('lostpointercapture', finishVehiclePhotoDrag);
function resetVehiclePhotoPosition() {
  vehiclePhotoPosition = { ...defaultVehiclePhotoPosition };
  vehiclePhotoScale = defaultVehiclePhotoScale;
  movableVehiclePhoto.style.width = `${vehiclePhotoBaseWidth}px`;
  const ratio = vehiclePhotoImage.naturalWidth ? vehiclePhotoImage.naturalHeight / vehiclePhotoImage.naturalWidth : 170 / 280;
  movableVehiclePhoto.style.height = `${vehiclePhotoBaseWidth * ratio}px`;
  applyVehiclePhotoPosition();
  saveVehiclePhotoPosition();
}
movableVehiclePhoto.addEventListener('dblclick', resetVehiclePhotoPosition);
movableVehiclePhoto.addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return;
  event.preventDefault();
  if (event.key === 'Home') { resetVehiclePhotoPosition(); return; }
  const range = vehiclePhotoMovementRange();
  const axis = event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? 'x' : 'y';
  if (!range[axis]) return;
  const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
  const nextPixels = range[axis] * vehiclePhotoPosition[axis] + direction * (event.shiftKey ? 10 : 2);
  vehiclePhotoPosition[axis] = Math.max(0, Math.min(1, nextPixels / range[axis]));
  applyVehiclePhotoPosition();
  saveVehiclePhotoPosition();
});
vehiclePhotoResizeHandles.forEach(handle => {
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || vehiclePhotoResize) return;
    event.preventDefault();
    event.stopPropagation();
    const range = vehiclePhotoMovementRange();
    vehiclePhotoResize = {
      handle,
      corner: handle.dataset.corner,
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      width: movableVehiclePhoto.offsetWidth,
      height: movableVehiclePhoto.offsetHeight,
      left: range.x * vehiclePhotoPosition.x,
      top: range.y * vehiclePhotoPosition.y
    };
    handle.setPointerCapture(event.pointerId);
    movableVehiclePhoto.focus({ preventScroll: true });
  });
  handle.addEventListener('pointermove', event => {
    if (!vehiclePhotoResize || vehiclePhotoResize.handle !== handle || vehiclePhotoResize.pointerId !== event.pointerId) return;
    const horizontalSign = vehiclePhotoResize.corner.includes('e') ? 1 : -1;
    const verticalSign = vehiclePhotoResize.corner.includes('s') ? 1 : -1;
    const aspect = vehiclePhotoResize.width / vehiclePhotoResize.height;
    const dx = (event.clientX - vehiclePhotoResize.clientX) * horizontalSign;
    const dyAsWidth = (event.clientY - vehiclePhotoResize.clientY) * verticalSign * aspect;
    const targetWidth = vehiclePhotoResize.width + (Math.abs(dx) >= Math.abs(dyAsWidth) ? dx : dyAsWidth);
    vehiclePhotoScale = Math.max(minimumVehiclePhotoScale, Math.min(maximumVehiclePhotoScale, targetWidth / vehiclePhotoBaseWidth));
    const nextWidth = vehiclePhotoBaseWidth * vehiclePhotoScale;
    const nextHeight = nextWidth / aspect;
    movableVehiclePhoto.style.width = `${nextWidth}px`;
    movableVehiclePhoto.style.height = `${nextHeight}px`;
    const desiredLeft = vehiclePhotoResize.corner.includes('w')
      ? vehiclePhotoResize.left + vehiclePhotoResize.width - nextWidth : vehiclePhotoResize.left;
    const desiredTop = vehiclePhotoResize.corner.includes('n')
      ? vehiclePhotoResize.top + vehiclePhotoResize.height - nextHeight : vehiclePhotoResize.top;
    const range = vehiclePhotoMovementRange();
    vehiclePhotoPosition.x = range.x ? Math.max(0, Math.min(1, desiredLeft / range.x)) : 0.5;
    vehiclePhotoPosition.y = range.y ? Math.max(0, Math.min(1, desiredTop / range.y)) : 0.5;
    applyVehiclePhotoPosition();
  });
});
function finishVehiclePhotoResize(event) {
  if (!vehiclePhotoResize || vehiclePhotoResize.pointerId !== event.pointerId) return;
  const handle = vehiclePhotoResize.handle;
  vehiclePhotoResize = null;
  if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
  saveVehiclePhotoPosition();
}
vehiclePhotoResizeHandles.forEach(handle => {
  handle.addEventListener('pointerup', finishVehiclePhotoResize);
  handle.addEventListener('pointercancel', finishVehiclePhotoResize);
  handle.addEventListener('lostpointercapture', finishVehiclePhotoResize);
});
new ResizeObserver(applyVehiclePhotoPosition).observe(vehiclePhotoStage);

function fitVehiclePhoto() {
  const photo = vehiclePhotoImage;
  if (!photo.naturalWidth) return;
  movableVehiclePhoto.style.width = `${vehiclePhotoBaseWidth * vehiclePhotoScale}px`;
  movableVehiclePhoto.style.height = `${vehiclePhotoBaseWidth * vehiclePhotoScale * photo.naturalHeight / photo.naturalWidth}px`;
  applyVehiclePhotoPosition();
}
$('#vehiclePhoto').addEventListener('load', fitVehiclePhoto);
window.addEventListener('resize', fitVehiclePhoto);
window.desktop.onVehiclePhotoUpdated(({ inputKey, previousImageUrl, vehicle }) => {
  const photo = $('#vehiclePhoto');
  if (currentEstimateKey() !== inputKey || photo.dataset.imageUrl !== previousImageUrl || !vehicle?.imageData) return;
  photo.dataset.imageUrl = vehicle.imageUrl;
  photo.src = vehicle.imageData;
  photo.hidden = false;
  movableVehiclePhoto.hidden = false;
  $('#vehiclePhotoCard').hidden = false;
  $('#vehiclePhotoNote').textContent = '车型参考图，非实车照片';
  if (lastSuccessfulQuote?.key === inputKey) lastSuccessfulQuote.result.vehicle = vehicle;
});
$('#vehiclePhoto').addEventListener('error', () => {
  $('#vehiclePhoto').hidden = true;
  movableVehiclePhoto.hidden = true;
  $('#vehiclePhotoNote').textContent = '车型参考图片暂时无法加载，不影响报价';
});

$('#mileageInput').addEventListener('input', () => {
  scheduleEstimate(650);
});

async function refreshLoginStatus() {
  try {
    renderAccounts(await window.desktop.getAccounts());
  } catch (error) {
    appendLocalLog('检查会话失败：' + error.message);
  }
}

window.desktop.onAuthState(({ phase }) => {
  if (phase === 'login-required') formMessage.textContent = '';
  if (estimateRunning && !hasDisplayedPriceForCurrentEstimate() && phase === 'login-required') setPriceLoading(true);
  if (estimateRunning && !hasDisplayedPriceForCurrentEstimate() && phase === 'querying') setPriceLoading(true);
});

function showPrices(result) {
  setPriceLoading(false);
  const purchaseLow = result?.prices?.good?.low;
  const purchaseHigh = result?.prices?.good?.high;
  if (!Number.isFinite(purchaseLow) || !Number.isFinite(purchaseHigh)) {
    clearPrices('');
    appendLocalLog('忽略结构不完整的旧报价缓存');
    return false;
  }
  const vehicle = result.vehicle || {};
  const imageSource = vehicle.imageData || vehicle.imageUrl;
  $('#vehiclePhoto').dataset.imageUrl = vehicle.imageUrl || '';
  $('#vehiclePhotoCard').hidden = !imageSource;
  if (imageSource) {
    $('#vehiclePhoto').hidden = false;
    movableVehiclePhoto.hidden = false;
    $('#vehiclePhoto').alt = vehicle.name || '车型参考图片';
    $('#vehiclePhoto').style.width = '';
    $('#vehiclePhoto').src = imageSource;
    $('#vehiclePhotoTitle').textContent = vehicle.name || '车型参考图片';
    $('#vehiclePhotoNote').textContent = '车型参考图，非实车照片';
  }
  $('#primaryPrice').textContent = purchaseLow.toFixed(2) + '万 ～ ' + purchaseHigh.toFixed(2) + ' 万';
  $('#resultBody').textContent = '';
  resultCard.hidden = false;
  return true;
}

function currentEstimateInput() {
  const locationValue = state.location;
  const registration = state.registrationYear && state.registrationMonth
    ? state.registrationYear + '-' + state.registrationMonth.padStart(2, '0')
    : '';
  const mileage = Number($('#mileageInput').value);

  const month = Number(state.registrationMonth);
  const year = Number(state.registrationYear);
  if (!state.model || !locationValue || !registration || !Number.isFinite(mileage) || mileage <= 0 || mileage > 100
    || month < 1 || month > 12 || !registrationYearRange().includes(year)
    || !/^\d+(?:\.\d+)?$/.test($('#mileageInput').value.trim())) return null;
  const { provinceId, cityId } = locationValue;
  if (![provinceId, cityId, state.model.id].every(id => /^\d+$/.test(id))) return null;
  return { provinceId, cityId, modelId: state.model.id, registration, mileage };
}

function currentEstimateKey() {
  const input = currentEstimateInput();
  return input ? JSON.stringify(input) : '';
}

function hasDisplayedPriceForCurrentEstimate() {
  const key = currentEstimateKey();
  return Boolean(key && lastSuccessfulQuote?.key === key && !resultCard.hidden);
}

function scheduleEstimate(delay = 120) {
  clearTimeout(estimateTimer);
  const key = currentEstimateKey();
  if (key && key === pendingEstimateKey && estimateRunning) {
    if (!hasDisplayedPriceForCurrentEstimate()) setPriceLoading(true);
    return;
  }
  if (key && key === lastSubmittedKey && !estimateRunning && lastSuccessfulQuote?.key === key) {
    showPrices(lastSuccessfulQuote.result);
    return;
  }
  estimateRevision += 1;
  latestQuoteRequestId = null;
  earlyQuoteUpdates.clear();
  window.desktop.cancelEstimate();
  estimateRunning = false;
  pendingEstimateKey = key;
  lastSubmittedKey = '';
  clearPrices(key ? '正在准备报价…' : '填写完整后自动估价');
  formMessage.textContent = '';
  updateAccountButtons();
  if (!key) return;
  setPriceLoading(true);
  estimateTimer = setTimeout(runAutomaticEstimate, delay);
}

async function runAutomaticEstimate() {
  if (manualLoginRunning) return;
  const estimateInput = currentEstimateInput();
  if (!estimateInput) return;
  const key = JSON.stringify(estimateInput);
  if (estimateRunning && key === pendingEstimateKey) return;
  const revision = estimateRevision;
  pendingEstimateKey = key;
  lastSubmittedKey = key;
  estimateRunning = true;
  clearPrices('正在查询当前车辆…');
  setPriceLoading(true);
  updateAccountButtons();
  formMessage.textContent = '';
  appendLocalLog('自动估价：' + key);

  try {
    const result = await window.desktop.estimate(estimateInput);
    if (revision !== estimateRevision || currentEstimateKey() !== key) return;
    if (!result.ok) throw new Error(result.message || '暂时无法获取报价');
    latestQuoteRequestId = result.requestId;
    const displayedResult = earlyQuoteUpdates.get(result.requestId) || result;
    earlyQuoteUpdates.delete(result.requestId);
    lastSubmittedKey = key;
    lastSuccessfulQuote = { key, result: displayedResult };
    showPrices(displayedResult);
    formMessage.textContent = '';
    await refreshLoginStatus();
    appendLocalLog('估值完成，结果来源：' + (result.cached ? '本地缓存' : '实时数据'));
  } catch (error) {
    if (revision !== estimateRevision || currentEstimateKey() !== key) return;
    lastSubmittedKey = key;
    formMessage.textContent = '';
    clearPrices(error.message || '本次估值失败');
    appendLocalLog('估值失败：' + (error.message || '未知错误'));
  } finally {
    if (revision !== estimateRevision) return;
    estimateRunning = false;
    pendingEstimateKey = '';
    updateAccountButtons();
  }
}

function setPriceLoading(loading) {
  const price = $('#primaryPrice');
  price.classList.toggle('is-loading', loading);
  resultCard.setAttribute('aria-busy', String(loading));
  if (loading) {
    price.textContent = '';
    price.setAttribute('aria-label', '加载中');
  } else price.removeAttribute('aria-label');
}

function updateAccountButtons() {
  const busy = estimateRunning || manualLoginRunning;
  $('#addAccount').disabled = busy;
  document.querySelectorAll('.account-actions button').forEach(button => {
    button.disabled = busy || button.dataset.current === 'true' || button.dataset.checking === 'true';
  });
}

function renderAccounts(accounts) {
  const feedback=renderAccounts.refreshFeedback||(renderAccounts.refreshFeedback=new Map());
  cheQuotePool.accounts=accounts;
  const container = $('#accountList');
  container.replaceChildren();
  const visible=accounts.filter(window.AccountState.hasLoginHistory);
  if (!visible.length) {
    const empty = document.createElement('p');
    empty.className = 'account-policy';
    empty.textContent = '暂无账号，请点击上方按钮添加并登录。';
    container.append(empty);
  }
  visible.forEach(account => {
    const view=window.AccountState.view(account,cheQuotePool.poolAccounts?.find(a=>a.provider==='che300'&&a.id===account.id));
    const current=cheQuotePool.key==='che300:'+account.id;
    const card = document.createElement('section');
    card.className = 'account-item' + (current ? ' current' : '');
    const loginBusy = Boolean(account.loginInProgress || ['authenticating', 'syncing'].includes(account.status));
    if (view.busy) {
      const spinner = document.createElement('span');
      spinner.className = 'account-login-spinner';
      spinner.setAttribute('role', 'status');
      spinner.setAttribute('aria-label', account.label + '处理中');
      card.append(spinner);
    }
    const heading = document.createElement('strong');
    heading.textContent = window.AccountIdentity.title(account)
      + (current ? ' · 当前使用' : '');
    const status = document.createElement('span');
    status.className = 'account-item-status '+view.kind;
    status.textContent = view.label;status.title=view.detail;status.hidden=view.busy;
    const actions = document.createElement('div');
    actions.className = 'account-actions';
    const login = document.createElement('button');
    login.dataset.loadingKey='che300:'+account.id+':login';
    login.type = 'button';
    login.textContent = account.hasSession || ['authenticated', 'cooldown'].includes(account.status) ? '重新登录' : '登录';
    login.addEventListener('click', window.ButtonLoading.wrap(() => {feedback.delete(account.id);return accountAction(() => window.desktop.loginAccount(account.id));}));
    const select = document.createElement('button');
    select.dataset.loadingKey='che300:'+account.id+':select';
    select.type = 'button';
    select.textContent = current ? '使用中' : '切换使用';
    select.dataset.current = String(current);
    select.dataset.checking=String(view.kind!=='authenticated'||loginBusy||view.busy);
    select.addEventListener('click', window.ButtonLoading.wrap(() => accountAction(() => window.desktop.selectAccount(account.id))));
    const refresh = document.createElement('button');
    refresh.dataset.loadingKey='che300:'+account.id+':refresh';
    refresh.type = 'button';
    const checking = account.status === 'checking' || account.status === 'unchecked';
    refresh.textContent = '刷新';
    refresh.dataset.checking = String(checking || account.loginInProgress);
    refresh.setAttribute('aria-label', '刷新' + account.label + '的登录状态');
    refresh.setAttribute('aria-busy', String(checking));
    refresh.addEventListener('click', window.ButtonLoading.wrap(async () => {
      if (refresh.disabled) return;
      refresh.disabled = true;
      feedback.set(account.id,{message:'正在检查登录状态…',pending:true});
      renderAccounts(cheQuotePool.accounts);
      const scope=window.LiveConnectWait.createScope();
      try {
        const rows=await scope.wait(()=>window.desktop.refreshAccount(account.id),{timeoutMs:15000,code:'ACCOUNT_REFRESH_TIMEOUT',message:'刷新未返回结果，请稍后重试；本次未确认账号是否失效。'});
        const updated=rows.find(a=>a.id===account.id);
        const message=updated?.lastCheckMessage||(updated?.status==='authenticated'?'检查完成：账号已登录，可用于估价。':'检查完成：未确认有效登录，请登录或稍后重试。');
        feedback.set(account.id,{message});renderAccounts(rows);
      } catch (error) {
        feedback.set(account.id,{message:error.message||'刷新失败，请稍后重试。',error:true});
        appendLocalLog('验证账号失败：' + (error.message || '未知错误'));
        // A failed/timeout IPC must not start another unbounded account read.
        // Preserve the visible cards and release this button for a real retry.
        renderAccounts(cheQuotePool.accounts);
      } finally {scope.cancel();refresh.disabled=false;}
    }));
    const remove = document.createElement('button');
    remove.dataset.loadingKey='che300:'+account.id+':remove';
    remove.type = 'button';
    remove.className = 'delete-account-button';
    remove.textContent = '删除';
    remove.setAttribute('aria-label', '删除' + account.label);
    remove.dataset.checking = String(checking || account.loginInProgress || account.status === 'deleting');
    remove.addEventListener('click', window.ButtonLoading.wrap(async () => {
      if (remove.disabled || estimateRunning || manualLoginRunning) return;
      manualLoginRunning = true;
      updateAccountButtons();
      try { renderAccounts(await window.desktop.deleteAccount(account.id)); }
      catch (error) {
        appendLocalLog('删除账号未完成：' + (error.message || '未知错误'));
        await refreshLoginStatus();
      } finally {
        manualLoginRunning = false;
        updateAccountButtons();
      }
    }));
    actions.append(login, select, refresh, remove);
    card.append(heading, status, actions);
    if(feedback.has(account.id)){
      const result=feedback.get(account.id),notice=document.createElement('small');
      notice.className='account-policy account-refresh-result';notice.setAttribute('role','status');
      notice.textContent=result.pending||result.error?result.message:account.lastCheckMessage||result.message;
      card.append(notice);
    }
    if(!window.AccountIdentity.normalizePhone(account.phone)){
      const hint=document.createElement('small');hint.className='account-policy';
      hint.textContent='重新登录一次即可补全并显示手机号。';card.append(hint);
    }
    container.append(card);
  });
  updateAccountButtons();
}

async function accountAction(task) {
  if (estimateRunning || manualLoginRunning) return;
  manualLoginRunning = true;
  updateAccountButtons();
  try {
    const result = await task();
    if (result?.authenticated) {
      lastSubmittedKey = '';
      formMessage.textContent = '';
    }
    await refreshLoginStatus();
  } catch (error) {
    formMessage.textContent = '';
    appendLocalLog('账号操作失败：' + (error.message || '未知错误'));
  } finally {
    manualLoginRunning = false;
    updateAccountButtons();
    scheduleEstimate();
  }
}

$('#addAccount').addEventListener('click', window.ButtonLoading.wrap(() => accountAction(async () => {
  const account = await window.desktop.addAccount();
  return window.desktop.loginAccount(account.id);
})));

$('#updateFullCatalog').addEventListener('click', window.ButtonLoading.wrap(async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await window.desktop.updateFullCatalog();
    button.textContent = '后台正在更新';
    if (result.running) renderCatalogUpdateProgress(result);
  } catch (error) {
    appendLocalLog('启动车型库更新失败：' + (error.message || '未知错误'));
    button.textContent = '启动失败，请重试';
    setTimeout(() => {
      button.disabled = false;
      button.textContent = '后台更新车型库';
    }, 1600);
  }
}));

function renderCatalogUpdateProgress(progress) {
  const panel = $('#catalogUpdateProgress');
  const button = $('#updateFullCatalog');
  const percent = Math.max(0, Math.min(100, Math.round(Number(progress?.percent) || 0)));
  panel.hidden = false;
  $('#catalogUpdateBar').style.width = percent + '%';
  $('#catalogUpdatePercent').textContent = percent + '%';
  $('#catalogUpdateLabel').textContent = progress?.label || '正在更新车型数据';
  button.disabled = Boolean(progress?.running);
  window.ButtonLoading.setBusy(button,Boolean(progress?.running));
  button.textContent = progress?.running ? '后台正在更新' : '后台更新车型库';
  if (!progress?.running) {
    setTimeout(() => { panel.hidden = true; }, 5000);
  }
}

window.desktop.onFullCatalogProgress(renderCatalogUpdateProgress);
window.desktop.onAccounts(renderAccounts);
function syncCheQuotePool(state){
  const revision=Number(state?.revision)||0;
  if(revision<cheQuotePool.revision)return;
  cheQuotePool.key=state.current||'';cheQuotePool.revision=revision;
  cheQuotePool.poolAccounts=state.accounts||[];
  renderAccounts(cheQuotePool.accounts);
}
window.desktop.onQuotePool(syncCheQuotePool);
window.desktop.getQuotePool().then(syncCheQuotePool).catch(()=>{});
window.desktop.onQuoteUpdated(({ requestId, inputKey, result }) => {
  if (!result?.ok || result.cached || currentEstimateKey() !== inputKey) return;
  if (requestId !== latestQuoteRequestId) {
    if (estimateRunning) {
      earlyQuoteUpdates.set(requestId, result);
      if (earlyQuoteUpdates.size > 4) earlyQuoteUpdates.delete(earlyQuoteUpdates.keys().next().value);
    }
    return;
  }
  if (lastSubmittedKey !== inputKey) return;
  lastSuccessfulQuote = { key: inputKey, result };
  showPrices(result);
});
window.desktop.onModelsUpdated(({ category, brandId, seriesId, items }) => {
  if (state.category !== category || state.brand?.id !== brandId || state.series?.id !== seriesId) return;
  const scrollTop = trimList.scrollTop;
  state.models = items;
  if (state.model) {
    const selected = items.find(item => item.id === state.model.id);
    if (selected) {
      state.model = selected;
      syncVehicleFields();
    }
  }
  renderModels();
  trimList.scrollTop = scrollTop;
});

$('#clearLog').addEventListener('click', window.ButtonLoading.wrap(() => {
  logOutput.textContent = '';
  seenLogIds.clear();
}));

window.desktop.onLog(appendLog);
window.desktop.getLogs()
  .then((entries) => entries.forEach(appendLog))
  .catch((error) => appendLocalLog('读取历史日志失败：' + error.message));

refreshLoginStatus();
clearPrices();
appendLocalLog('界面已就绪');
