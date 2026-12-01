#pragma once
#include <mutex>
#include <condition_variable>
#include <chrono>
#ifdef _WIN32
#include <windows.h>
#include <psapi.h>
#endif
static std::mutex output_mutex, health_mutex;
static std::string health_id;
static std::atomic<int> health_threads{0};
static void health_emit(const char* phase, int chunk=0, int total=0) {
 std::lock_guard<std::mutex> lock(health_mutex);
 if(health_id.empty())return;
 auto*d=yyjson_mut_doc_new(nullptr);auto*r=yyjson_mut_obj(d);yyjson_mut_doc_set_root(d,r);
 yyjson_mut_obj_add_strcpy(d,r,"id",health_id.c_str());
 auto*h=yyjson_mut_obj(d);yyjson_mut_obj_add_val(d,r,"health",h);
 yyjson_mut_obj_add_str(d,h,"phase",phase);
 if(chunk>0){yyjson_mut_obj_add_int(d,h,"chunk",chunk);yyjson_mut_obj_add_int(d,h,"chunks",total);}
 yyjson_mut_obj_add_int(d,h,"threads",health_threads.load());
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
static void health_log(qt_log_level level,const char* text,void*) {
 // Preserve upstream diagnostic output locally, export only structured allowlisted data.
 fprintf(stderr,"%s\n",text);
 int a=0,b=0;
 const char* th=strstr(text,"CPU threads: ");if(th&&sscanf(th,"CPU threads: %d",&a)==1)health_threads=a;
 if(sscanf(text,"[VoiceHealth] chunk-start %d %d",&a,&b)==2)health_emit("chunk-start",a,b);
 else if(sscanf(text,"[VoiceHealth] chunk-end %d %d",&a,&b)==2)health_emit("chunk-end",a,b);
 else if(!strcmp(text,"[VoiceHealth] decode-allocate"))health_emit("decode-allocate");
 else if(!strcmp(text,"[VoiceHealth] decode-compute"))health_emit("decode-compute");
 else if(!strcmp(text,"[VoiceHealth] decode-computed"))health_emit("decode-computed");
 else if(!strcmp(text,"[VoiceHealth] decode-copy"))health_emit("decode-copy");
 else if(strstr(text,"[Pipeline] Generation done"))health_emit("decoding");
}
struct HealthScope {
 std::mutex mutex;std::condition_variable cv;bool done=false;std::thread sampler;
 HealthScope(const std::string&id){
  {std::lock_guard<std::mutex> lock(health_mutex);health_id=id;}
  health_emit("sample");
  sampler=std::thread([this]{std::unique_lock<std::mutex> lock(mutex);
   while(!cv.wait_for(lock,std::chrono::seconds(2),[this]{return done;}))health_emit("sample");});
 }
 ~HealthScope(){
  {std::lock_guard<std::mutex> lock(mutex);done=true;}cv.notify_one();sampler.join();
  std::lock_guard<std::mutex> lock(health_mutex);health_id.clear();
 }
};
