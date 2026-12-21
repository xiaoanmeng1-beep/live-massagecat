'use strict';

// Electron on Windows only honours CSS drag rectangles on frameless windows.
// Keep the translucent backing window, but let the existing opaque strip host
// the controls. On macOS the native traffic lights still belong to the system.
function options(platform) {
  if (platform === 'win32') {
    return { frame: false, autoHideMenuBar: true, minimizable: true, closable: true };
  }
  if (platform === 'darwin') {
    return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 15, y: 15 } };
  }
  return {};
}

function bind(win, platform) {
  if (platform !== 'win32') return;
  const contents = win.webContents;
  const update = () => {
    if (!win.isDestroyed() && !contents.isDestroyed()) {
      contents.send('titlebar:maximized', win.isMaximized());
    }
  };
  // No global IPC handler: only the main board's top frame may act on it.
  contents.ipc.on('titlebar:action', (event, action) => {
    if (win.isDestroyed() || contents.isDestroyed() || event.senderFrame !== contents.mainFrame) return;
    switch (action) {
      case 'minimize': win.minimize(); break;
      case 'toggle-maximize':
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
        break;
      case 'close': win.close(); break; // use the normal Windows shutdown policy
    }
  });
  contents.on('did-finish-load', update);
  for (const event of ['maximize', 'unmaximize', 'restore', 'moved', 'resized']) {
    win.on(event, update);
  }
}

module.exports = { options, bind };
