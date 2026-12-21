import {studioCutout} from './quote-studio-photo.mjs';

// The card, its rim and the mechanic must all use the SAME photo. No model
// lookup by name and no second provider request when the host is enabled.
const cutouts=new Map();
export function displayCutout(source){
  const key=source.src;
  if(!cutouts.has(key)){
    let canvas;
    try{canvas=studioCutout(source);}catch{/* Not a readable studio image. */}
    cutouts.set(key,canvas?{canvas,url:null}:null);
    if(cutouts.size>10)cutouts.delete(cutouts.keys().next().value);
  }
  return cutouts.get(key);
}

const raster=/^data:image\/(png|jpeg|webp|gif);base64,/i;
async function readOriginal(card,job){
  const img=card.querySelector('.board-vehicle-photo img');
  if(!img)return null;
  const bundled=!job&&card.classList.contains('sample-quote')&&
    img.src===new URL('./quote-samples/vios.jpg',document.baseURI).href;
  let src=img.src;
  if(!bundled){
    // Never transfer a cross-origin image from the page. The existing IPC
    // resolves only the active job's ID and rechecks it after the download.
    if(/^https:\/\//i.test(job?.photo))src=await window.desktop.getFeaturedPhoto(job.id);
    else if(!raster.test(job?.photo))return null;
    if(!raster.test(src))return null;
  }
  if(card.parentElement?.id!=='boardCurrent')return null;
  // Read the original, not the optional srcset cutout used for display.
  const source=new Image();source.src=src;
  await source.decode();
  if(card.parentElement?.id!=='boardCurrent')return null;
  if(img.src!==src&&(!img.naturalWidth||img.src.endsWith('/car-silhouette.svg')))img.src=src;
  return source;
}

const listeners=new Set();
let latest;
export function presentFeatured(card,job){
  if(card.parentElement?.id!=='boardCurrent')return null;
  const original=readOriginal(card,job).catch(()=>null);
  latest={card,original};
  for(const listener of listeners)listener(latest);
  return original;
}

export function onFeaturedPhoto(listener){
  listeners.add(listener);
  // The board may render before the 3D worker starts, or while it is disabled.
  if(latest)listener(latest);
  return ()=>listeners.delete(listener);
}
