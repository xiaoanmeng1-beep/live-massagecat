'use strict';
const path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),t=path.join(root,'dist/win-tools'),bin=path.join(t,'toolsvenv/bin');
const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,ZIG_GLOBAL_CACHE_DIR:path.join(t,'zig-cache')};
const run=(cmd,args)=>execFileSync(cmd,args,{cwd:root,stdio:'inherit',env});
const instrumented=require('./instrument-voice.cjs')(t);
const z=name=>path.join(t,'zig-bin',name);
// Exercise the pure CPUID selector on the build host, independent of its own CPU.
const selectorTest=path.join(t,'test-cpu-profile');
run('cc',['-std=c11','-Wall','-Werror',path.join(__dirname,'worker/test-cpu-profile.c'),'-o',selectorTest]);
run(selectorTest,[]);
for(const profile of ['compat','fast']){
 const fast=profile==='fast',obj=path.join(t,fast?'obj':'obj-compat');
 run('cmake',['-S',path.join(__dirname,'worker'),'-B',obj,'-G','Ninja','-DCMAKE_BUILD_TYPE=Release','-DCMAKE_SYSTEM_NAME=Windows','-DCMAKE_SYSTEM_PROCESSOR=AMD64','-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY','-DCMAKE_HAVE_LIBC_PTHREAD=1','-DCMAKE_RC_COMPILER=/usr/bin/true','-DCMAKE_C_COMPILER='+z('cc'),'-DCMAKE_CXX_COMPILER='+z('c++'),'-DCMAKE_AR='+z('ar'),'-DCMAKE_RANLIB='+z('ranlib'),'-DQWEN_SOURCE='+instrumented,'-DGGML_SOURCE_DIR='+path.join(t,'qwentts/ggml'),
   '-DVOICE_PROFILE='+profile,'-DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
   ...['BUILD_SHARED_LIBS','QWEN_SHARED','GGML_NATIVE','GGML_METAL','GGML_BLAS','GGML_OPENMP','GGML_BACKEND_DL','GGML_CUDA','GGML_AVX512','GGML_BMI2','GGML_SSE42','GGML_AVX_VNNI','GGML_CPU_ALL_VARIANTS'].map(k=>'-D'+k+'=OFF'),
   ...['GGML_F16C','GGML_FMA','GGML_AVX','GGML_AVX2'].map(k=>'-D'+k+'='+(fast?'ON':'OFF')),
   ...['C','CXX'].map(k=>'-DCMAKE_'+k+'_FLAGS='+ (fast?'':'-mcpu=baseline -mno-avx -mno-avx2 -mno-fma -mno-f16c -mno-bmi2'))]);
 run('cmake',['--build',obj,'--target','voice-engine',...(fast?[]:['valuation-voice']),'-j','3']);
}
