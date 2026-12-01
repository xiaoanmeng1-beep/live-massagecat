'use strict';
// Derivative sources only: preserve the pinned upstream checkout and all algorithms.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
module.exports=function prepare(root){
 const src=path.join(root,'qwentts'),dst=path.join(root,'qwentts-health');
 for(const name of ['CMakeLists.txt','src','vendor','examples','tools','tests']){
  fs.cpSync(path.join(src,name),path.join(dst,name),{recursive:true});
 }
 function patch(file,from,to,count=1){
  const p=path.join(dst,'src',file),s=fs.readFileSync(p,'utf8');
  assert.equal(s.split(from).length,count+1,'Instrumentation anchor drift: '+file);
  fs.writeFileSync(p,s.replace(from,to));
 }
 patch('codec-chunked-decode.h','std::vector<float> wav = pipeline_codec_decode(pc, slice.data(), K, slice_T);',
  'qt_log(QT_LOG_INFO, "[VoiceHealth] chunk-start %d %d", start / chunk_frames + 1, (T + chunk_frames - 1) / chunk_frames);\n        std::vector<float> wav = pipeline_codec_decode(pc, slice.data(), K, slice_T);\n        qt_log(QT_LOG_INFO, "[VoiceHealth] chunk-end %d %d", start / chunk_frames + 1, (T + chunk_frames - 1) / chunk_frames);');
 patch('pipeline-codec.cpp','ggml_backend_sched_reset(pc->sched);\n    if (!ggml_backend_sched_alloc_graph(pc->sched, graph))',
  'qt_log(QT_LOG_INFO, "[VoiceHealth] decode-allocate");\n    ggml_backend_sched_reset(pc->sched);\n    if (!ggml_backend_sched_alloc_graph(pc->sched, graph))',2);
 patch('pipeline-codec.cpp','enum ggml_status st = ggml_backend_sched_graph_compute(pc->sched, graph);',
  'qt_log(QT_LOG_INFO, "[VoiceHealth] decode-compute");\n    enum ggml_status st = ggml_backend_sched_graph_compute(pc->sched, graph);\n    qt_log(QT_LOG_INFO, "[VoiceHealth] decode-computed");',2);
 patch('pipeline-codec.cpp','const int          n_samples = T * TOKENIZER_HOP_LENGTH;',
  'qt_log(QT_LOG_INFO, "[VoiceHealth] decode-copy");\n    const int          n_samples = T * TOKENIZER_HOP_LENGTH;');
 return dst;
};
