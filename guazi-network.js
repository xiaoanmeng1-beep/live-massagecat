'use strict';

const GUAZI_DOMESTIC_URL = 'https://www.guazi.com/gujia/';
const DOMESTIC_HOSTS = new Set(['guazi.com', 'www.guazi.com', 'uc.guazi.com']);
const preparedSessions = new WeakMap();

function isDomesticGuaziPage(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      !url.port && DOMESTIC_HOSTS.has(url.hostname);
  } catch { return false; }
}

// Only Guazi's account partition is changed. Never touch the default session,
// system proxy, cookies or local storage. Login and background quotes share it.
function prepareGuaziSession(accountSession) {
  if (preparedSessions.has(accountSession)) return preparedSessions.get(accountSession);
  const task = Promise.resolve().then(async () => {
    accountSession.webRequest.onBeforeRequest({ urls: ['*://en.guazi.com/*'] }, (_details, callback) => {
      callback({ cancel: true });
    });
    await accountSession.setProxy({ mode: 'direct' });
    // Do not reuse a connection or a cached permanent redirect from the proxy.
    await accountSession.closeAllConnections();
    await accountSession.clearCache();
  }).catch(cause => {
    preparedSessions.delete(accountSession);
    const error = new Error('瓜子国内站直连初始化失败，请重试；未切换国际站', { cause });
    error.code = 'GUAZI_DIRECT_FAILED';
    throw error;
  });
  preparedSessions.set(accountSession, task);
  return task;
}

function guardGuaziNavigation(webContents, onBlocked = () => {}) {
  let blockedError = null;
  const guard = (event, url, _inPlace, isMainFrame = true) => {
    if (!isMainFrame || isDomesticGuaziPage(url)) return;
    event.preventDefault();
    blockedError = new Error('瓜子页面跳向非国内站，已停止跳转，请重试国内登录');
    blockedError.code = 'GUAZI_DOMESTIC_ONLY';
    onBlocked(blockedError);
  };
  webContents.on('will-navigate', guard);
  webContents.on('will-redirect', guard);
  return () => blockedError;
}

module.exports = { GUAZI_DOMESTIC_URL, isDomesticGuaziPage, prepareGuaziSession, guardGuaziNavigation };
