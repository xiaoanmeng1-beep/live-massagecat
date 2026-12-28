'use strict';
// Derivative sources only: preserve the pinned upstream checkout and patch only build copies.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
module.exports=function prepare(root,output='qwentts-health'){
 const src=path.join(root,'qwentts'),dst=path.join(root,output);
 for(const name of ['CMakeLists.txt','src','vendor','examples','tools','tests']){
  fs.cpSync(path.join(src,name),path.join(dst,name),{recursive:true});
 }
 function patch(file,from,to,count=1){
  const p=path.join(dst,'src',file),s=fs.readFileSync(p,'utf8');
  assert.equal(s.split(from).length,count+1,'Instrumentation anchor drift: '+file);
  fs.writeFileSync(p,s.replace(from,to));
 }
 fs.copyFileSync(path.join(__dirname,'worker/loop-guard.h'),path.join(dst,'src/loop-guard.h'));
 patch('pipeline-tts.cpp','#include "pipeline-tts.h"','#include "pipeline-tts.h"\n#include "loop-guard.h"');
 const sample='        float u_c0 = 0.0f;';
 patch('pipeline-tts.cpp',sample,`        if (!tc_guard(s.logits.data(), vocab, codec_eos_id, s.talker_history.data(), (int)s.talker_history.size())) {
            qt_set_error("TC_VOICE_LOOP");
            s.finished = true;
            s.fin_status = QT_STATUS_GENERATE_FAILED;
            continue;
        }
`+sample);
 // Observe the real frame append, not the cooperative cancellation callback.
 // No sampling parameters, algorithms, model weights or thread counts change.
 for(const [anchor,op] of [
  ['    Timer t_build;','prompt'],
  ['    Timer               t_prefill;','prefill'],
  ['        Timer               t_talker;','talker'],
  ['        if (!pipeline_tts_cp_graphs_ensure(pt, N, tail)) {','predictor-build'],
  ['            Timer              t_pred;','predictor']
 ])patch('pipeline-tts.cpp',anchor,'    qt_log(QT_LOG_INFO, "[VoiceHealth] op '+op+'");\n'+anchor);
 for(const anchor of ['    s.perf.build_ms = t_build.ms();','    s.perf.prefill_ms = t_prefill.ms();',
  '            const double ms = t_talker.ms();','                const double ms = t_pred.ms();'])
  patch('pipeline-tts.cpp',anchor,'    qt_log(QT_LOG_INFO, "[VoiceHealth] op idle");\n'+anchor);
 patch('pipeline-tts.cpp','                    s.all_codes.push_back(codes);',
  '                    s.all_codes.push_back(codes);\n                    qt_log(QT_LOG_INFO, "[VoiceHealth] frame %zu %d %llu", s.all_codes.size(), N, reinterpret_cast<unsigned long long>(s.job->params->cancel_user_data));');
 // Buffered ICL only. These independent calls used to materialize whole
 // chunks of reference WAV that tts_slot_complete unconditionally erases.
 // Keep the original codes, context, absolute chunk boundaries and trim.
 // Never skip part of a retained chunk or change the streaming path.
 const chunker='codec-chunked-decode.h';
 const signature='static inline std::vector<float> codec_chunked_decode(';
 patch(chunker,signature,'static inline int tc_discardable_frames(int seed, int total, int chunk) {\n'+
  '    return (chunk > 0 && seed > 0 && seed < total) ? (seed / chunk) * chunk : 0;\n}\n'+signature);
 patch(chunker,'int             left_ctx_frames) {','int             left_ctx_frames, int discard_prefix = 0) {');
 patch(chunker,'    int start = 0;',[
  '    const int skipped = tc_discardable_frames(discard_prefix, T, chunk_frames);',
  '    out.resize((size_t) skipped * TOKENIZER_HOP_LENGTH, 0.0f); // trimmed by caller',
  '    const int chunks = (T - skipped + chunk_frames - 1) / chunk_frames;',
  '    int start = skipped;'].join('\n'));
 const decode='std::vector<float> wav = pipeline_codec_decode(pc, slice.data(), K, slice_T);';
 patch(chunker,decode,'const int index = (start - skipped) / chunk_frames + 1;\n        '+
  'qt_log(QT_LOG_INFO, "[VoiceHealth] chunk-start %d %d", index, chunks);\n        '+decode+
  '\n        qt_log(QT_LOG_INFO, "[VoiceHealth] chunk-end %d %d", index, chunks);');
 patch('pipeline-tts.cpp','num_codebooks, T_dec, chunk_frames, left_ctx_frames);',
  'num_codebooks, T_dec, chunk_frames, left_ctx_frames, seed);');
 const codecTimer='            s.perf.codec_ms += t_codec.ms();';
 patch('pipeline-tts.cpp',codecTimer,codecTimer+'\n'+
  '            qt_log(QT_LOG_INFO, "[VoiceHealth] codec-result %llu %d %d %.3f",\n'+
  '                   reinterpret_cast<unsigned long long>(params->cancel_user_data), seed,\n'+
  '                   tc_discardable_frames(seed, T_dec, chunk_frames), double(s.perf.codec_ms));');
 patch('pipeline-codec.cpp','ggml_backend_sched_reset(pc->sched);\n    if (!ggml_backend_sched_alloc_graph(pc->sched, graph))',
  'qt_log(QT_LOG_INFO, "[VoiceHealth] decode-allocate");\n    ggml_backend_sched_reset(pc->sched);\n    if (!ggml_backend_sched_alloc_graph(pc->sched, graph))',2);
 patch('pipeline-codec.cpp','enum ggml_status st = ggml_backend_sched_graph_compute(pc->sched, graph);',
  'qt_log(QT_LOG_INFO, "[VoiceHealth] decode-compute");\n    enum ggml_status st = ggml_backend_sched_graph_compute(pc->sched, graph);\n    qt_log(QT_LOG_INFO, "[VoiceHealth] decode-computed");',2);
 patch('pipeline-codec.cpp','const int          n_samples = T * TOKENIZER_HOP_LENGTH;',
  'qt_log(QT_LOG_INFO, "[VoiceHealth] decode-copy");\n    const int          n_samples = T * TOKENIZER_HOP_LENGTH;');
 return dst;
};
