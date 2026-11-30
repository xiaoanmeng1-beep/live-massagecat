'use strict';

// On Windows the user can close the board while invisible BrowserWindows are
// still working. Waiting for window-all-closed here would never start teardown.
function windowQuitPolicy({app, platform, windows, tasks, onError}) {
  let exiting = false, cleaned = false, board = null;
  function run(label, fn) {
    try { fn(); } catch (error) { onError(label, error); }
  }
  function quit() {
    if (exiting) return;
    exiting = true;
    app.quit();
  }
  app.on('before-quit', () => {
    exiting = true;
    if (cleaned) return;
    cleaned = true;
    for (const [label, fn] of tasks) run(label, fn);
    if (platform === 'win32') {
      // A remote hidden page may veto a regular close via beforeunload. It
      // must not veto exiting the entire app. Leave the board to Electron.
      for (const w of windows()) if (w !== board && !w.isDestroyed())
        run('关闭后台窗口', () => w.destroy());
    }
  });
  app.on('window-all-closed', () => { if (platform !== 'darwin') quit(); });
  return {
    get exiting() { return exiting; },
    bindMain(w) {
      board = w;
      if (platform === 'win32') w.once('closed', () => {
        if (board === w) quit();
      });
    }
  };
}
module.exports = {windowQuitPolicy};
