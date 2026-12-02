// Private stdin/stdout resident protocol; no listener, no temporary WAVs.
#include "qwen.h"
#include "audio-io.h"
#include "yyjson.h"
#include <atomic>
#include <thread>
#include <iostream>
#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <memory>
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#endif
#include "health.h"
#ifdef TC_VOICE_CUDA
#include "ggml-backend.h"
static const char* compute_device="CUDA0";
static ggml_backend_dev_t cuda_device=nullptr;
static void cuda_sample(yyjson_mut_doc*d,yyjson_mut_val*h){
 if(!cuda_device)return;size_t free=0,total=0;ggml_backend_dev_memory(cuda_device,&free,&total);
 yyjson_mut_obj_add_real(d,h,"gpuFreeMB",free/1048576.0);yyjson_mut_obj_add_real(d,h,"gpuTotalMB",total/1048576.0);
}
static bool cuda_ready(){
 ggml_backend_load_all();auto device=ggml_backend_dev_by_name("CUDA0");
 if(device&&ggml_backend_dev_type(device)!=GGML_BACKEND_DEVICE_TYPE_GPU)device=nullptr;
 // The sampler reads both fields under health_mutex; retries share that lock.
 std::lock_guard<std::mutex> lock(health_mutex);cuda_device=device;
 health_device_sample=cuda_sample;return cuda_device!=nullptr;
}
static void gpu_info(){
 auto*d=yyjson_mut_doc_new(nullptr);auto*r=yyjson_mut_obj(d);yyjson_mut_doc_set_root(d,r);
 auto*a=yyjson_mut_arr(d);yyjson_mut_obj_add_val(d,r,"devices",a);
 if(cuda_ready()){
  auto*v=yyjson_mut_obj(d);yyjson_mut_obj_add_str(d,v,"name","CUDA0");
  yyjson_mut_obj_add_strcpy(d,v,"description",ggml_backend_dev_description(cuda_device));
  size_t free=0,total=0;ggml_backend_dev_memory(cuda_device,&free,&total);
  yyjson_mut_obj_add_real(d,v,"totalMB",total/1048576.0);yyjson_mut_obj_add_real(d,v,"freeMB",free/1048576.0);yyjson_mut_arr_add_val(a,v);
 }
 char*p=yyjson_mut_write(d,0,nullptr);if(p){std::cout<<p<<std::endl;free(p);}yyjson_mut_doc_free(d);
}
#else
static const char* compute_device="CPU";
#endif
static void backend_message(const std::string&id){
 auto*d=yyjson_mut_doc_new(nullptr);auto*r=yyjson_mut_obj(d);yyjson_mut_doc_set_root(d,r);
 yyjson_mut_obj_add_strcpy(d,r,"id",id.c_str());auto*b=yyjson_mut_obj(d);yyjson_mut_obj_add_val(d,r,"backend",b);
 yyjson_mut_obj_add_str(d,b,"device",compute_device);
#ifdef TC_VOICE_CUDA
 yyjson_mut_obj_add_strcpy(d,b,"name",ggml_backend_dev_description(cuda_device));
#else
 yyjson_mut_obj_add_str(d,b,"name","CPU");
#endif
 char*p=yyjson_mut_write(d,0,nullptr);if(p){std::lock_guard<std::mutex> lock(output_mutex);std::cout<<p<<'\n'<<std::flush;free(p);}yyjson_mut_doc_free(d);
}
static const char abc[]="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
static std::string b64(const std::string& s){
 std::string o;o.reserve((s.size()+2)/3*4);
 for(size_t i=0;i<s.size();i+=3){unsigned v=(unsigned char)s[i]<<16;
 if(i+1<s.size())v|=(unsigned char)s[i+1]<<8;if(i+2<s.size())v|=(unsigned char)s[i+2];
 o+=abc[(v>>18)&63];o+=abc[(v>>12)&63];o+=i+1<s.size()?abc[(v>>6)&63]:'=';o+=i+2<s.size()?abc[v&63]:'=';}return o;
}
static std::vector<uint8_t> un64(const std::string& s){
 int table[256];std::fill(table,table+256,-1);for(int i=0;i<64;i++)table[(unsigned char)abc[i]]=i;
 unsigned v=0;int bits=0;std::vector<uint8_t> o;o.reserve(s.size()/4*3);
 for(unsigned char c:s){if(c=='=')break;if(table[c]<0)throw std::runtime_error("参考录音编码有误");
 v=(v<<6)|table[c];bits+=6;if(bits>=8){bits-=8;o.push_back((v>>bits)&255);}}return o;
}
static void msg(const std::string&id,const char*k,const std::string& v="",int tokens=-1){
 auto*d=yyjson_mut_doc_new(nullptr);auto*r=yyjson_mut_obj(d);yyjson_mut_doc_set_root(d,r);
 yyjson_mut_obj_add_strcpy(d,r,"id",id.c_str());
 if(!strcmp(k,"done")||!strcmp(k,"cancelled"))yyjson_mut_obj_add_bool(d,r,k,true);
 else yyjson_mut_obj_add_strcpy(d,r,k,v.c_str());
 if(!strcmp(k,"done")&&!v.empty())yyjson_mut_obj_add_strcpy(d,r,"wav",v.c_str());
 if(tokens>=0)yyjson_mut_obj_add_int(d,r,"tokens",tokens);
 char*p=yyjson_mut_write(d,0,nullptr);if(p){std::lock_guard<std::mutex> lock(output_mutex);std::cout<<p<<'\n'<<std::flush;free(p);}yyjson_mut_doc_free(d);
}
static std::string str(yyjson_val*r,const char*k){auto*v=yyjson_get_str(yyjson_obj_get(r,k));return v?v:"";}
static qt_context* model=nullptr;static qt_voice_ref voice{};static std::string cached;
static std::atomic<bool> cancel{false};
static bool stop(void*){return cancel.load();}
static qt_context* open_model(){qt_init_params cfg;qt_init_default_params(&cfg);
 cfg.talker_path="qwen-talker-1.7b-base-Q4_K_M.gguf";cfg.codec_path="qwen-tokenizer-12hz-BF16.gguf";cfg.device=compute_device;cfg.codec_chunk_sec=6;
#ifdef TC_VOICE_CUDA
 // Pascal-compatible attention path; keep the same model and sampling settings.
 if(!cuda_ready())throw std::runtime_error("未检测到可用的 NVIDIA CUDA 显卡，请检查驱动；本次未切回 CPU。");
 cfg.use_fa=false;cfg.clamp_fp16=true;
#endif
 return qt_init(&cfg);}
static void perform(yyjson_doc*d,const std::string&id){
 HealthScope health(id);
 auto r=yyjson_doc_get_root(d);
 try{
 if(str(r,"engine")!="base")throw std::runtime_error("Windows 此包仅提供 Base");
 if(!model){msg(id,"stage","loading");health_op("model-load");model=open_model();if(!model)throw std::runtime_error(qt_last_error());health_op("idle");}
 backend_message(id);
 msg(id,"stage","preparing");
 auto refid=str(r,"refId"),text=str(r,"text"),refText=str(r,"refText");bool warm=yyjson_get_bool(yyjson_obj_get(r,"warm"));
 if(refid.empty())throw std::runtime_error("缺少参考音色");
 if(cached!=refid){auto bytes=un64(str(r,"refWav"));int n=0;
 std::unique_ptr<float,decltype(&free)> pcm(audio_read_mono_buf(bytes.data(),bytes.size(),24000,&n),free);
 if(!pcm||!n)throw std::runtime_error("参考 WAV 读取失败");
 health_op("reference");qt_voice_ref next{};if(qt_extract_voice_ref(model,pcm.get(),n,&next))throw std::runtime_error(qt_last_error());health_op("idle");
 qt_voice_ref_free(&voice);voice=next;cached=refid;}
 if(warm)text="你好。";
 qt_tts_params p;qt_tts_default_params(&p);p.text=text.c_str();p.lang="chinese";
 int chars=0;for(unsigned char ch:text)if((ch&192)!=128)chars++;
 p.max_new_tokens=std::min(2048,std::max(60,int(12.5*(4+.65*chars))));p.seed=yyjson_get_int(yyjson_obj_get(r,"seed"));
 p.ref_spk_emb=voice.ref_spk_emb;p.ref_spk_dim=voice.ref_spk_dim;
 if(!refText.empty()){p.ref_codes=voice.ref_codes;p.ref_T=voice.ref_T;p.ref_text=refText.c_str();}
 p.cancel=stop;p.cancel_user_data=nullptr;msg(id,"stage","generating");health_generation(true);health_emit("sample");
 qt_audio a{};struct Release{qt_audio*a;~Release(){qt_audio_free(a);}} cleanup{&a};
 auto result=qt_synthesize(model,&p,&a);if(cancel){msg(id,"cancelled");}else{
 if(result)throw std::runtime_error(qt_last_error());
 if(a.n_samples<=0||a.sample_rate<=0||!a.samples)throw std::runtime_error("语音模型未生成声音");
 if(a.n_samples/double(a.sample_rate)>=(p.max_new_tokens-1)/12.5)throw std::runtime_error("语音异常拖长，已丢弃");
 float peak=0;int last=0;
 for(int i=0;i<a.n_samples;i++){float x=a.samples[i];if(!std::isfinite(x))throw std::runtime_error("音频异常");peak=std::max(peak,std::abs(x));if(std::abs(x)>.002)last=i;}
 if(peak<.0001f)throw std::runtime_error("生成了静音");
 if(warm){health_emit("sample");msg(id,"done");}else{health_emit("sample");msg(id,"stage","finishing");
 int n=std::min(a.n_samples,last+a.sample_rate/5+1);float scale=std::min(1.f,.88f/peak),prev=0;
 for(int i=0;i<n;i++){float x=a.samples[i];if(yyjson_get_bool(yyjson_obj_get(r,"clean"))){prev+=.76f*(x-prev);x=prev;}a.samples[i]=x*scale*std::min(1.f,std::min(i,n-1-i)/120.f);}
 msg(id,"done",b64(audio_encode_wav(a.samples,n,a.sample_rate)));}
 }}catch(const std::exception&e){health_emit("sample");if(cancel)msg(id,"cancelled");else msg(id,"error",e.what());}
 yyjson_doc_free(d);
}
#ifdef _WIN32
extern "C" __declspec(dllexport) int tc_voice_main(int argc,char**argv){
#else
int main(int argc,char**argv){
#endif
#ifdef TC_VOICE_CUDA
 if(argc==2&&!strcmp(argv[1],"--gpu-info")){gpu_info();return 0;}
#endif
 if(argc==2&&!strcmp(argv[1],"--version")){std::cout<<qt_version()<<"\n";return 0;}
if(argc==2&&!strcmp(argv[1],"--check-model")){auto* q=open_model();if(!q){std::cerr<<qt_last_error()<<"\n";return 1;}const bool base=std::string(qt_model_type(q))=="base";qt_free(q);std::cout<<(base?"1.7B Base ready":"Unexpected model type")<<"\n";return base?0:1;}
#ifdef _WIN32
 _setmode(_fileno(stdin),_O_BINARY);_setmode(_fileno(stdout),_O_BINARY);
#endif
 qt_log_set(health_log,nullptr);
 std::thread worker;std::string line,id;
 while(std::getline(std::cin,line)){auto*d=yyjson_read(line.data(),line.size(),0);if(!d)continue;
 auto*r=yyjson_doc_get_root(d);auto c=str(r,"cancel");if(!c.empty()){if(c==id)cancel=true;yyjson_doc_free(d);continue;}
 if(worker.joinable())worker.join();id=str(r,"id");cancel=false;worker=std::thread(perform,d,id);}
 std::_Exit(0);
}
