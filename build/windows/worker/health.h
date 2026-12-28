#pragma once
#include <mutex>
#include <condition_variable>
#include <chrono>
#include <map>
#ifdef _WIN32
#include <windows.h>
#include <psapi.h>
#endif
static std::mutex output_mutex, health_mutex;
static int batch_limit=1;
static std::atomic<int> health_threads{0};
static void (*health_device_sample)(yyjson_mut_doc*,yyjson_mut_val*)=nullptr;
using HealthClock=std::chrono::steady_clock;
static double health_ms(HealthClock::time_point at){return std::chrono::duration<double,std::milli>(HealthClock::now()-at).count();}

// Frame callbacks run on the engine's compute thread, not on either caller.
// The cancellation cookie is used strictly as an opaque key, never exported.
struct HealthScope;
static std::mutex routes_mutex;
static std::map<unsigned long long,HealthScope*> routes;
struct HealthScope {
 const std::string health_id;
 const unsigned long long cookie;
 std::atomic<int> health_ref_hit{-1};
 std::string health_operation="idle";
 HealthClock::time_point health_op_at=HealthClock::now(),health_generation_at,health_frame_at;
 bool health_generating=false,health_generation_started=false;
 int health_frames=0,peak_batch=0;
 double health_generation_ms=0,codec_ms=-1;
 int seed_frames=0,skipped_frames=0;
 std::map<std::string,double> health_costs;
 std::mutex mutex;std::condition_variable cv;bool done=false;std::thread sampler;
 HealthScope(const std::string&id,void* key):health_id(id),cookie(reinterpret_cast<unsigned long long>(key)){
  health_emit("sample");
  sampler=std::thread([this]{std::unique_lock<std::mutex> lock(mutex);
   while(!cv.wait_for(lock,std::chrono::seconds(2),[this]{return done;}))health_emit("sample");});
  std::lock_guard<std::mutex> guard(routes_mutex);routes[cookie]=this;
 }
 ~HealthScope(){
  {std::lock_guard<std::mutex> guard(routes_mutex);routes.erase(cookie);}
  {std::lock_guard<std::mutex> lock(mutex);done=true;}cv.notify_one();sampler.join();
 }
 void codec_result(int seed,int skipped,double ms){
  std::lock_guard<std::mutex> lock(health_mutex);
  seed_frames=seed;skipped_frames=skipped;codec_ms=ms;
 }
 void frame(int n,int width){
  std::lock_guard<std::mutex> lock(health_mutex);
  if(n>health_frames){health_frames=n;health_frame_at=HealthClock::now();}
  peak_batch=std::max(peak_batch,width);
 }
void health_op(const char* op){
 std::lock_guard<std::mutex> lock(health_mutex);
 if(health_id.empty())return;
 health_costs[health_operation]+=health_ms(health_op_at);
 health_operation=op;health_op_at=HealthClock::now();
}
void health_generation(bool start){
 std::lock_guard<std::mutex> lock(health_mutex);
 health_generating=start;
 if(start){health_generation_started=true;health_generation_at=health_frame_at=HealthClock::now();health_frames=0;}
 else health_generation_ms=health_ms(health_generation_at);
}
void health_emit(const char* phase, int chunk=0, int total=0) {
 std::lock_guard<std::mutex> lock(health_mutex);
 if(health_id.empty())return;
 auto*d=yyjson_mut_doc_new(nullptr);auto*r=yyjson_mut_obj(d);yyjson_mut_doc_set_root(d,r);
 yyjson_mut_obj_add_strcpy(d,r,"id",health_id.c_str());
 auto*h=yyjson_mut_obj(d);yyjson_mut_obj_add_val(d,r,"health",h);
 yyjson_mut_obj_add_str(d,h,"phase",phase);
 if(chunk>0){yyjson_mut_obj_add_int(d,h,"chunk",chunk);yyjson_mut_obj_add_int(d,h,"chunks",total);}
 yyjson_mut_obj_add_int(d,h,"threads",health_threads.load());
 const int hit=health_ref_hit.load();
 if(hit>=0)yyjson_mut_obj_add_int(d,h,"referenceCacheHit",hit);
 yyjson_mut_obj_add_int(d,h,"batchLimit",batch_limit);
 yyjson_mut_obj_add_int(d,h,"peakBatch",peak_batch);
 if(codec_ms>=0){
  yyjson_mut_obj_add_real(d,h,"codecMs",codec_ms);
  yyjson_mut_obj_add_int(d,h,"referenceFrames",seed_frames);
  yyjson_mut_obj_add_int(d,h,"skippedFrames",skipped_frames);
 }
 if(health_device_sample)health_device_sample(d,h);
 yyjson_mut_obj_add_int(d,h,"diagnosticVersion",1);
 yyjson_mut_obj_add_strcpy(d,h,"operation",health_operation.c_str());
 yyjson_mut_obj_add_real(d,h,"operationMs",health_ms(health_op_at));
 for(const auto& pair:std::initializer_list<std::pair<const char*,const char*>>{{"prompt","promptMs"},{"prefill","prefillMs"},{"talker","talkerMs"},{"predictor-build","predictorBuildMs"},{"predictor","predictorMs"},{"reference","referenceMs"},{"model-load","modelLoadMs"}}){
  const char* op=pair.first;
  yyjson_mut_obj_add_real(d,h,pair.second,health_costs[op]+(health_operation==op?health_ms(health_op_at):0));
 }
 if(health_generation_started){
  yyjson_mut_obj_add_int(d,h,"frames",health_frames);
  yyjson_mut_obj_add_real(d,h,"frameAgeMs",health_ms(health_frame_at));
  yyjson_mut_obj_add_real(d,h,"generationMs",health_generating?health_ms(health_generation_at):health_generation_ms);
 }
#ifdef _WIN32
 auto proc=GetCurrentProcess();FILETIME c,e,k,u;ULARGE_INTEGER v;
 if(GetProcessTimes(proc,&c,&e,&k,&u)){
  v.LowPart=k.dwLowDateTime;v.HighPart=k.dwHighDateTime;auto time=v.QuadPart;
  v.LowPart=u.dwLowDateTime;v.HighPart=u.dwHighDateTime;
  yyjson_mut_obj_add_real(d,h,"cpuMs",(time+v.QuadPart)/10000.0);
 }
 FILETIME idle,kernel,user;
 if(GetSystemTimes(&idle,&kernel,&user)){
  auto ms=[](FILETIME f){ULARGE_INTEGER x;x.LowPart=f.dwLowDateTime;x.HighPart=f.dwHighDateTime;return x.QuadPart/10000.0;};
  const double total=ms(kernel)+ms(user);
  yyjson_mut_obj_add_real(d,h,"systemTotalMs",total);yyjson_mut_obj_add_real(d,h,"systemBusyMs",total-ms(idle));
 }
 MEMORYSTATUSEX mem{};mem.dwLength=sizeof(mem);
 if(GlobalMemoryStatusEx(&mem))yyjson_mut_obj_add_uint(d,h,"freeMB",mem.ullAvailPhys/1048576);
 PERFORMANCE_INFORMATION perf{};perf.cb=sizeof(perf);
 if(GetPerformanceInfo(&perf,sizeof(perf))){
  yyjson_mut_obj_add_real(d,h,"commitUsedMB",double(perf.CommitTotal)*perf.PageSize/1048576.0);
  yyjson_mut_obj_add_real(d,h,"commitLimitMB",double(perf.CommitLimit)*perf.PageSize/1048576.0);
 }
 PROCESS_MEMORY_COUNTERS_EX pm{};
 if(GetProcessMemoryInfo(proc,(PROCESS_MEMORY_COUNTERS*)&pm,sizeof(pm))){
  yyjson_mut_obj_add_uint(d,h,"rssMB",pm.WorkingSetSize/1048576);
  yyjson_mut_obj_add_uint(d,h,"privateMB",pm.PrivateUsage/1048576);
  yyjson_mut_obj_add_uint(d,h,"pageFaults",pm.PageFaultCount);
 }
 IO_COUNTERS io{};
 if(GetProcessIoCounters(proc,&io))yyjson_mut_obj_add_uint(d,h,"ioReadBytes",io.ReadTransferCount);
#endif
 char*p=yyjson_mut_write(d,0,nullptr);
 if(p){std::lock_guard<std::mutex> out(output_mutex);std::cout<<p<<'\n'<<std::flush;free(p);}
 yyjson_mut_doc_free(d);
}
 void single_log(const char* text){
 int a=0,b=0;char op[32]{};
 if(sscanf(text,"[VoiceHealth] op %31s",op)==1){health_op(op);return;}
 if(sscanf(text,"[VoiceHealth] chunk-start %d %d",&a,&b)==2)health_emit("chunk-start",a,b);
 else if(sscanf(text,"[VoiceHealth] chunk-end %d %d",&a,&b)==2)health_emit("chunk-end",a,b);
 else if(!strcmp(text,"[VoiceHealth] decode-allocate")){health_op("decode-allocate");health_emit("decode-allocate");}
 else if(!strcmp(text,"[VoiceHealth] decode-compute")){health_op("decode-compute");health_emit("decode-compute");}
 else if(!strcmp(text,"[VoiceHealth] decode-computed")){health_op("idle");health_emit("decode-computed");}
 else if(!strcmp(text,"[VoiceHealth] decode-copy")){health_op("decode-copy");health_emit("decode-copy");}
 else if(strstr(text,"[Pipeline] Generation done")){health_generation(false);health_op("codec");health_emit("decoding");}
}
};
static void health_log(qt_log_level,const char* text,void*) {
 int a=0,b=0;unsigned long long cookie=0;
 std::lock_guard<std::mutex> lock(routes_mutex);
 if(sscanf(text,"[VoiceHealth] frame %d %d %llu",&a,&b,&cookie)==3){
  auto item=routes.find(cookie);
  if(item!=routes.end())item->second->frame(a,b);
  return;
 }
 double ms=0;
 if(sscanf(text,"[VoiceHealth] codec-result %llu %d %d %lf",&cookie,&a,&b,&ms)==4){
  auto item=routes.find(cookie);
  if(item!=routes.end())item->second->codec_result(a,b,ms);
  return;
 }
 const bool internal=strncmp(text,"[VoiceHealth]",13)==0;
 if(!internal)fprintf(stderr,"%s\n",text);
 const char* th=strstr(text,"CPU threads: ");if(th&&sscanf(th,"CPU threads: %d",&a)==1)health_threads=a;
 // Untagged timings in a batch are shared work, not individual task times.
 if(batch_limit==1&&!routes.empty())routes.begin()->second->single_log(text);
}
