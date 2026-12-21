import {makeStage} from './render.mjs';
import {makeMechanic,holdVehicle,portraitView} from './mechanic.mjs';
import {pose} from './motion.mjs';

// Geometry construction, shader compilation and all draws stay off the UI/audio thread.
let stage,cat,size;
self.onmessage=({data})=>{
  if (data.canvas) {
    data.canvas.addEventListener('webglcontextlost',event=>{
      event.preventDefault();
      self.postMessage('lost');
    });
    stage=makeStage(data.canvas);
    cat=makeMechanic(stage.scene);
    self.postMessage('ready');
    return;
  }
  if ('vehicle' in data) {
    holdVehicle(cat,data.vehicle);
    return; // A photo change must not start a second render loop.
  }
  if (size!==data.height) {
    size=data.height;
    stage.frame(data.width,size,portraitView);
  }
  pose(cat,data.t,data.action,data.elapsed,data.mouth,data.weight);
  stage.draw();
  self.postMessage('drawn');
};
