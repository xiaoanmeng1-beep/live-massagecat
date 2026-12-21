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

// Windows does not consistently expose native resize hit targets for a
// transparent, frameless BrowserWindow. The renderer can request an edge,
// never supply coordinates or bounds. Both screen and window use DIPs.
const edges = new Set(['n','ne','e','se','s','sw','w','nw']);
function resizeBounds({edge, bounds, start, min}, point) {
  const dx = point.x - start.x, dy = point.y - start.y;
  const left = edge.includes('w'), top = edge.includes('n');
  const width = Math.max(min[0], bounds.width + (left ? -dx : edge.includes('e') ? dx : 0));
  const height = Math.max(min[1], bounds.height + (top ? -dy : edge.includes('s') ? dy : 0));
  return { x: left ? bounds.x + bounds.width - width : bounds.x,
    y: top ? bounds.y + bounds.height - height : bounds.y, width, height };
}

function bind(win, platform, cursor = () => require('electron').screen.getCursorScreenPoint()) {
  if (platform !== 'win32') return;
  const contents = win.webContents;
  let drag = null;
  const cancel = () => { drag = null; };
  const update = () => {
    if (!win.isDestroyed() && !contents.isDestroyed()) {
      contents.send('titlebar:maximized', win.isMaximized(), !!win.isFullScreen?.());
    }
  };
  const allowed = event => !win.isDestroyed() && !contents.isDestroyed() &&
    !!event.senderFrame && event.senderFrame === contents.mainFrame;
  // No global IPC handler: only the main board's top frame may act on it.
  contents.ipc.on('titlebar:action', (event, action) => {
    if (!allowed(event)) return;
    switch (action) {
      case 'minimize': win.minimize(); break;
      case 'toggle-maximize':
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
        break;
      case 'close': win.close(); break; // use the normal Windows shutdown policy
    }
  });
  contents.ipc.on('titlebar:resize', (event, phase, edge) => {
    if (!allowed(event)) return;
    if (phase === 'cancel' || win.isMaximized() || win.isFullScreen?.() || win.isMinimized?.()) return cancel();
    if (phase === 'start') {
      if (!edges.has(edge)) return;
      drag = {edge, bounds: win.getBounds(), start: cursor(), min: win.getMinimumSize()};
      return;
    }
    if (!drag || (phase !== 'move' && phase !== 'end')) return;
    const next = resizeBounds(drag, cursor());
    const last = drag.last || drag.bounds;
    drag.last = next;
    if (phase === 'end') cancel();
    if (next.width !== last.width || next.height !== last.height) win.setBounds(next);
  });
  contents.on('did-start-navigation', cancel);
  for (const event of ['blur', 'hide', 'minimize', 'maximize', 'enter-full-screen', 'closed']) win.on(event, cancel);
  contents.on('did-finish-load', update);
  for (const event of ['maximize', 'unmaximize', 'restore', 'moved', 'resized', 'enter-full-screen', 'leave-full-screen']) {
    win.on(event, update);
  }
}

module.exports = { options, bind };
