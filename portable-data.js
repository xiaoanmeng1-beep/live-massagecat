const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');

function resolveDataDirectory({ packaged, platform, executable, projectRoot, portableDirectory }) {
  const root = !packaged ? projectRoot : platform === 'darwin'
    ? path.resolve(path.dirname(executable), '../../..')
    : platform === 'win32' ? path.dirname(executable) : portableDirectory || path.dirname(executable);
  return path.join(root, 'data');
}

// Must run before app.ready and before creating any session or BrowserWindow.
// The installed Windows build is anchored to its actual EXE, never the shell's
// working directory, AppData, or an inherited PORTABLE_EXECUTABLE_DIR.
function configureWindowsStorage(app, directory) {
  const install = fs.realpathSync(path.dirname(directory));
  const profile = path.join(directory, 'electron-profile');
  const paths = {
    userData: profile, sessionData: profile, logs: path.join(directory, 'logs'),
    crashDumps: path.join(directory, 'crash-dumps'), temp: path.join(directory, 'temp'),
  };
  for (const dir of new Set([directory, ...Object.values(paths)])) {
    fs.mkdirSync(dir, {recursive:true});
    const relative = path.relative(install, fs.realpathSync(dir));
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('数据目录指向安装位置之外：' + dir);
    }
    // W_OK alone doesn't reliably check Windows ACLs. Test creation/removal
    // with a unique new file, without opening any existing operator data.
    const file = path.join(dir, '.write-test-' + randomUUID());
    const fd = fs.openSync(file, 'wx');
    try { fs.writeSync(fd, '1'); }
    finally { fs.closeSync(fd); fs.unlinkSync(file); }
  }
  for (const [name, dir] of Object.entries(paths)) {
    if (name === 'logs') app.setAppLogsPath(dir);
    else app.setPath(name, dir);
  }
}

function initializePortableDatabase(directory, legacyFile, seedFile) {
  fs.mkdirSync(directory, { recursive: true });
  fs.accessSync(directory, fs.constants.W_OK);
  const target = path.join(directory, 'valuation.sqlite');
  if (fs.existsSync(target)) return target;
  const temporary = path.join(directory, 'initializing-' + process.pid + '.sqlite');
  try {
    if (fs.existsSync(legacyFile)) {
      // SQLite's snapshot includes committed WAL data, unlike copying only the DB file.
      const source = new DatabaseSync(legacyFile, { readOnly: true });
      try { source.exec("VACUUM INTO '" + temporary.replaceAll("'", "''") + "'"); }
      finally { source.close(); }
    } else if (fs.existsSync(seedFile)) {
      fs.copyFileSync(seedFile, temporary, fs.constants.COPYFILE_EXCL);
    } else {
      throw new Error('安装包缺少初始数据库');
    }
    fs.renameSync(temporary, target);
  } catch (error) {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    throw error;
  }
  return target;
}

module.exports = { resolveDataDirectory, configureWindowsStorage, initializePortableDatabase };
