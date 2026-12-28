'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const pinned=path.resolve(__dirname,'../dist/win-tools/qwentts');
// Exercise the real generated chunker with a deterministic *context-sensitive*
// codec. Don't require model weights, GPU access or an installed app.
test('buffered reference skips only discarded chunks; identical retained samples and context', {
 skip:!fs.existsSync(path.join(pinned,'src/codec-chunked-decode.h'))?'needs pinned qwentts build tree':false
},t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'tc-test-chunks-'));
 t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 fs.symlinkSync(pinned,path.join(d,'qwentts'),'dir');
 const src=require('../build/windows/instrument-voice.cjs')(d);
 const get=root=>fs.readFileSync(path.join(root,'src/codec-chunked-decode.h'),'utf8')
  .replace(/^#include "[^"]+"|^#pragma once/gm,'');
 const code=String.raw`
#include <vector>
#include <cstdint>
#include <cassert>
#include <cstdio>
#include <cstring>
#include <utility>
const int TOKENIZER_HOP_LENGTH=3;
struct PipelineCodec {};
struct Chunk {int i,n;};
std::vector<std::vector<int32_t>> calls;
std::vector<Chunk> progress;
bool fail=false;
void qt_log(int,const char* msg,int i,int n){
 if(strstr(msg,"chunk-end"))progress.push_back({i,n});
}
#define QT_LOG_INFO 0
std::vector<float> pipeline_codec_decode(PipelineCodec*,const int32_t* data,int k,int t){
 calls.emplace_back(data,data+k*t);
 if(fail)return {};
 std::vector<float> out;
 int state=0;
 for(int i=0;i<t;++i){
  for(int row=0;row<k;++row)state=(state*11+data[row*t+i])%100003;
  for(int j=0;j<TOKENIZER_HOP_LENGTH;++j)out.push_back(float(state+j));
 }
 return out;
}
namespace original {
${get(pinned)}
}
namespace patched {
${get(src)}
}
int main(){
 for(int ctx:{0,17,75,144,225})for(int chunk:{1,15,75})for(int seed:{0,1,74,75,76,90,144,150,225})for(int gen:{1,6,60,69,75,76,152}){
  const int T=seed+gen;
  std::vector<int32_t> codes(T*3);
  for(int i=0;i<T*3;i++)codes[i]=i*7;
  calls.clear();progress.clear();
  auto before=original::codec_chunked_decode(nullptr,codes.data(),3,T,chunk,ctx);
  auto slices=std::move(calls);
  calls.clear();progress.clear();
  auto after=patched::codec_chunked_decode(nullptr,codes.data(),3,T,chunk,ctx,seed);
  int removed=seed/chunk;
  assert(after.size()==before.size());
  assert(std::equal(before.begin()+seed*TOKENIZER_HOP_LENGTH,before.end(),after.begin()+seed*TOKENIZER_HOP_LENGTH));
  assert(calls.size()+removed==slices.size());
  assert(std::equal(calls.begin(),calls.end(),slices.begin()+removed));
  assert(progress.size()==calls.size());
  for(size_t i=0;i<progress.size();i++){
   assert(progress[i].i==(int)i+1 && progress[i].n==(int)progress.size());
  }
  fail=true;
  assert(patched::codec_chunked_decode(nullptr,codes.data(),3,T,chunk,ctx,seed).empty());
  fail=false;
 }
}
`;
 const cpp=path.join(d,'test.cpp'),exe=path.join(d,'test');
 fs.writeFileSync(cpp,code);
 execFileSync('c++',['-std=c++17',cpp,'-o',exe],{stdio:'inherit'});
 execFileSync(exe,[],{stdio:'inherit'});
});
