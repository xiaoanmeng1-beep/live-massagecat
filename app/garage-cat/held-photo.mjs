import {displayCutout,onFeaturedPhoto} from '../featured-photo.mjs';

// A thumbnail crosses the worker boundary once per featured car. New comments,
// avatar refreshes and changes to the queue must not replace the held vehicle.
export function followFeaturedCar(worker){
  let revision=0;
  const unsubscribe=onFeaturedPhoto(async ({card,original})=>{
    const id=++revision;
    const current=()=>revision===id&&card.parentElement?.id==='boardCurrent';
    let bitmap;
    try{
      // While waiting, keep 01's original toy, never the previous viewer's car.
      worker.postMessage({vehicle:null});
      const source=await original;
      if(!source||!current())return;
      const canvas=displayCutout(source)?.canvas;
      const width=canvas?.width??source.naturalWidth,height=canvas?.height??source.naturalHeight;
      if(!width||!height)return;
      const scale=Math.min(1,320/width,196/height);
      bitmap=await createImageBitmap(canvas||source,{
        imageOrientation:'flipY',premultiplyAlpha:'none',
        resizeWidth:Math.max(1,Math.round(width*scale)),resizeHeight:Math.max(1,Math.round(height*scale)),
        resizeQuality:'high'
      });
      if(!current())return;
      worker.postMessage({vehicle:bitmap},[bitmap]);
      bitmap=null; // ownership passed to worker
    }catch{/* The optional prop must not interrupt animation, pricing or speech. */}
    finally{bitmap?.close();}
  });
  return ()=>{revision++;unsubscribe();};
}
