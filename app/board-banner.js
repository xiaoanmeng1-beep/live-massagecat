'use strict';
(() => {
  const byId = id => document.getElementById(id);
  const card = byId('valuationBanner'), picker = byId('bannerFile'), hint = byId('bannerCopyHint');
  const choose = byId('bannerChoose');
  choose.addEventListener('click', window.ButtonLoading.wrap(() => picker.click()));
  const sizeKey = 'valuation-banner-image-size-v1';
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(sizeKey)) || {}; } catch {}
  const sizes = {};
  for (const [name, id, unit] of [['width', 'bannerWidth', '%'], ['height', 'bannerHeight', 'px']]) {
    const control = byId(id), output = byId(id + 'Value');
    if (Number.isInteger(saved[name]) && saved[name] >= Number(control.min) && saved[name] <= Number(control.max)) {
      control.value = saved[name];
    }
    const apply = () => {
      sizes[name] = Number(control.value);
      card.style.setProperty('--banner-' + name, control.value + unit);
      output.value = control.value + (unit === '%' ? '%' : ' px');
      control.setAttribute('aria-valuetext', control.value + (unit === '%' ? '%' : ' 像素'));
      card.dispatchEvent(new Event('banner-size-change', {bubbles:true}));
    };
    apply();
    control.addEventListener('input', () => {
      apply();
      try { localStorage.setItem(sizeKey, JSON.stringify(sizes)); }
      catch { hint.textContent = '尺寸已调整，但本机未能保存。'; }
    });
  }

  // Store the original bytes, not an external path or a flattened preview.
  let dbPromise, activeUrl;
  function database() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('valuation-banner-media', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('images');
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    }).catch(error => { dbPromise = null; throw error; });
    return dbPromise;
  }
  async function imageRecord(record) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('images', record ? 'readwrite' : 'readonly');
      const store = tx.objectStore('images');
      const req = record ? store.put(record, 'current') : store.get('current');
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error || req.error);
    });
  }
  async function fileRecord(file) {
    const h = new Uint8Array(await file.slice(0,12).arrayBuffer());
    const png = [137,80,78,71,13,10,26,10].every((n,i) => h[i] === n);
    const webp = String.fromCharCode(...h.slice(0,4)) === 'RIFF' && String.fromCharCode(...h.slice(8,12)) === 'WEBP';
    if (!png && !webp) throw new Error('请选择 PNG 或 WebP 图片。');
    return {name:file.name, blob:file.slice(0,file.size,png ? 'image/png' : 'image/webp')};
  }
  async function show(record, persist) {
    const url = URL.createObjectURL(record.blob);
    const img = new Image();
    img.alt = '公屏文案'; img.draggable = false; img.src = url;
    try {
      try { await img.decode(); } catch { throw new Error('图片解码失败，请检查文件。'); }
      if (persist) await imageRecord(record);
      card.replaceChildren(img);
      if (activeUrl) URL.revokeObjectURL(activeUrl);
      activeUrl = url;
      choose.textContent = '更换图片';
      hint.textContent = '当前图片：' + record.name;
    } finally { if (activeUrl !== url) URL.revokeObjectURL(url); }
  }
  picker.addEventListener('change', async () => {
    const file = picker.files[0];
    if (!file || choose.disabled) return;
    choose.disabled = true;
    window.ButtonLoading.setBusy(choose,true);
    picker.value = '';
    try { await show(await fileRecord(file), true); }
    catch (error) {
      hint.textContent = '未更换图片：' + (error.message || '保存失败');
    } finally { choose.disabled = false; window.ButtonLoading.setBusy(choose,false); }
  });
  (async () => {
    choose.disabled = true;
    try {
      const record = await imageRecord();
      if (record) await show(record, false);
      else if (window.valuationInstallBanner) {
        const {name,mime,data}=window.valuationInstallBanner;
        const blob=new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:mime});
        await show({name,blob},true);
      }
    } catch { hint.textContent = '上次的图片读取失败，请重新选择。'; }
    finally { choose.disabled = false; }
  })();
})();
