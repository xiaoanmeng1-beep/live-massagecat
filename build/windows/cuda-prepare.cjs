'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');

// Only touch generated CUDA sources. Neither CPU builds nor the upstream
// submodule should see the hooks, even when built from the same checkout.
function prepareCuda(root){
 for(const [sub,sha] of [['qwentts','2edb35f87b709a070b2d5379f77e5c52a1daa585'],['qwentts/ggml','ef4555b7aede4467a5de803b103615e0a5f30dd8']])
  assert.equal(execFileSync('git',['-C',path.join(root,sub),'rev-parse','HEAD'],{encoding:'utf8'}).trim(),sha);
 const dst=require('./instrument-voice.cjs')(root,'qwentts-cuda');
 fs.cpSync(path.join(root,'qwentts/ggml'),path.join(dst,'ggml'),{
  recursive:true,filter:src=>path.basename(src)!=='.git'
 });
 function patch(file,anchor,addition){
  const p=path.join(dst,file),s=fs.readFileSync(p,'utf8');
  assert.equal(s.split(anchor).length,2,'CUDA hook drift: '+file+' '+anchor);
  fs.writeFileSync(p,s.replace(anchor,addition));
 }
 // These two graphs use private allocators and fixed tensor addresses. New
 // tokens, masks, positions and seeds are uploaded to the same input buffers.
 // Assign a fresh ggml UID *after allocation*, once per shape and lifetime.
 // Never tag a scheduler graph (prefill, ref extraction or audio decode).
 const include='#include "code-predictor-forward.h"';
 patch('src/pipeline-tts.cpp',include,'extern "C" void tc_static_graph(struct ggml_cgraph *);\n'+include);
 for(const [file,assignment] of [['code-predictor-forward.h','    cp->gf     = gf;'],['talker-forward.h','    tg->gf      = gf;']])
  patch('src/'+file,assignment,'    if (use_flash_attn) tc_static_graph(gf);\n'+assignment);
 const cuda='ggml/src/ggml-cuda/ggml-cuda.cu';
 const marker='// #define DEBUG_CUDA_MALLOC';
 patch(cuda,marker,`#if !defined(USE_CUDA_GRAPH) || defined(GGML_CUDA_NO_FA)
#error 2CatPrice requires CUDA graphs and Flash Attention kernels
#endif
extern "C" int tc_cuda0_cc() {
    const auto & info = ggml_cuda_info();
    return info.device_count > 0 ? info.devices[0].cc : 0;
}
extern "C" void tc_static_graph(struct ggml_cgraph * graph) {
    graph->uid = ggml_graph_next_uid();
}
static std::atomic<unsigned long long> tc_replays{0};
extern "C" unsigned long long tc_graph_replays() {
    return tc_replays.load(std::memory_order_relaxed);
}
`+marker);
 // Count successful replay submissions, not attempted captures or an enabled
 // build flag. No device sync, and never modify ggml's invalidation checks.
 const launch='            CUDA_CHECK(cudaGraphLaunch(instance, cuda_ctx->stream()));';
 patch(cuda,launch,launch+'\n            tc_replays.fetch_add(1, std::memory_order_relaxed);');
 return dst;
}
if(require.main===module)prepareCuda(path.resolve(__dirname,'../../dist/win-tools'));
module.exports=prepareCuda;
