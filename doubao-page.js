'use strict';

// These functions run in our dedicated Doubao window, never in an unrelated tab.
// Read/write visible chat controls only; no cookies, private APIs or app internals.
function inspectPage() {
  const visible = e => !!e && e.getClientRects().length > 0;
  const text = document.body?.innerText || '';
  const editor = [...document.querySelectorAll('[contenteditable="true"]')].find(visible);
  const messages = [...document.querySelectorAll('[data-testid="receive_message"]')];
  const replyContainer=messages.at(-1)?.closest('[data-testid="union_message"]')||messages.at(-1);
  const dialog = [...document.querySelectorAll('[role="dialog"]')].filter(visible);
  return {
    url: location.origin + location.pathname,
    title: document.title,
    editor: !!editor,
    input: editor?.textContent || '',
    canSend: visible(document.querySelector('[data-testid="chat_input_send_button"]')) && !document.querySelector('[data-testid="chat_input_send_button"]')?.disabled,
    mode: document.querySelector('[data-testid="chat_input_action_model"]')?.textContent?.trim() || '',
    controls: [...document.querySelectorAll('button,[role="button"]')].filter(visible).map(e=>({
      text:e.innerText?.slice(0,120)||'',label:e.getAttribute('aria-label')||'',testid:e.getAttribute('data-testid')||''
    })).slice(-60),
    loginButton: [...document.querySelectorAll('[data-testid="to_login_button"]')].some(visible),
    dialogText: dialog.map(e => e.innerText.slice(0, 800)).join('\n'),
    challenge: /请完成.{0,10}验证|拖动.{0,10}滑块|安全验证/.test(dialog.map(e => e.innerText).join('\n')),
    receivedCount: messages.length,
    reply: messages.at(-1)?.querySelector('[data-testid="message_text_content"]')?.innerText || '',
    endNotice: messages.at(-1)?.innerText?.includes('本回答由AI生成，内容仅供参考，请仔细甄别') || false,
    replyActions:[...(replyContainer?.querySelectorAll('button')||[])].map(e=>({testid:e.getAttribute('data-testid')||'',label:e.getAttribute('aria-label')||'',visible:visible(e)})),
    downloadPopup: text.includes('下载电脑版 新用户领 30 天订阅权益') && [...document.querySelectorAll('button[aria-label="关闭"]')].some(visible)
  };
}

function dismissDownload() {
  if (!document.body.innerText.includes('下载电脑版 新用户领 30 天订阅权益')) return false;
  const close = [...document.querySelectorAll('button[aria-label="关闭"]')].find(e => e.getClientRects().length);
  if (close) { close.click(); return true; }
  return false;
}

function newConversation() {
  const buttons = [...document.querySelectorAll('[data-testid="create_conversation_button"]')];
  // The sidebar test-id is on a wrapper, whose .click() misses its inner handler.
  // The header exposes an actual button with the same test-id.
  const button = buttons.find(e => e.tagName==='BUTTON' && e.getClientRects().length)
    || buttons.find(e => e.getClientRects().length && e.textContent.includes('新对话'))?.querySelector('button,[role="button"],a');
  if (!button) return false;
  button.click();
  return true;
}

function focusEditor() {
  const editor = [...document.querySelectorAll('[contenteditable="true"]')].find(e => e.getClientRects().length);
  if (!editor) return false;
  editor.focus();
  // Select only this new conversation's input. webContents.insertText performs input.
  const range = document.createRange(); range.selectNodeContents(editor);
  const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  return true;
}

function sendAndObserve({ prompt, timeoutMs, settleMs = 400 }) {
  return new Promise(resolve => {
    const origin = 'https://www.doubao.com';
    if (location.origin !== origin) return resolve({ok:false,code:'UNEXPECTED_PAGE',attempted:false});
    const visible = e => !!e && e.getClientRects().length > 0;
    const editor = [...document.querySelectorAll('[contenteditable="true"]')].find(visible);
    const button = document.querySelector('[data-testid="chat_input_send_button"]');
    if (!editor || editor.textContent !== prompt || !visible(button) || button.disabled) {
      return resolve({ok:false,code:'INPUT_NOT_READY',attempted:false});
    }
    if (document.querySelector('[data-testid="receive_message"]')) {
      return resolve({ok:false,code:'CONVERSATION_NOT_EMPTY',attempted:false});
    }
    const started = performance.now();
    let firstTextMs = null, lastText = '', changedAt = started, done = false, timer, observer;
    const finish = result => {
      if (done) return; done = true;
      clearInterval(timer); observer?.disconnect();
      resolve({...result,firstTextMs,elapsedMs:Math.round(performance.now()-started),attempted:true,
        url:location.origin+location.pathname});
    };
    const inspect = () => {
      const now = performance.now();
      if (location.origin !== origin) return finish({ok:false,code:'PAGE_CHANGED'});
      const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(visible).map(e=>e.innerText).join('\n');
      if (/请完成.{0,10}验证|拖动.{0,10}滑块|安全验证/.test(dialogs)) return finish({ok:false,code:'HUMAN_VERIFICATION_REQUIRED'});
      if (/登录|验证码/.test(dialogs)) return finish({ok:false,code:'LOGIN_REQUIRED'});
      const received = document.querySelector('[data-testid="receive_message"]');
      const text = received?.querySelector('[data-testid="message_text_content"]')?.innerText?.trim() || '';
      if (text && firstTextMs === null) firstTextMs = Math.round(now-started);
      if (text !== lastText) {lastText=text;changedAt=now;}
      const endNotice = received?.innerText?.includes('本回答由AI生成，内容仅供参考，请仔细甄别');
      const container=received?.closest('[data-testid="union_message"]')||received;
      const regenerate=container?.querySelector('[data-testid="message_action_regenerate"]');
      const readAloud=container?.querySelector('[data-testid="audio_play_button"]');
      const finishedActions=visible(regenerate)&&!regenerate.disabled&&visible(readAloud);
      // Guests expose an end notice; signed-in chat exposes regenerate/read-aloud actions.
      // A silent stream without either explicit completion UI is never treated as success.
      if (text && (endNotice||finishedActions) && now-changedAt>=settleMs) return finish({ok:true,code:'OK',reply:text,completion:endNotice?'site_end_notice':'reply_actions_ready'});
      if (now-started>=timeoutMs) finish({ok:false,code:'REPLY_TIMEOUT',partialReply:lastText});
    };
    observer = new MutationObserver(inspect);
    observer.observe(document.body,{childList:true,subtree:true,characterData:true});
    timer = setInterval(inspect,100);
    button.click();
    inspect();
  });
}

function script(fn, arg) {return `(${fn.toString()})(${arg===undefined?'':JSON.stringify(arg)})`;}
module.exports = {inspectPage,dismissDownload,newConversation,focusEditor,sendAndObserve,script};
