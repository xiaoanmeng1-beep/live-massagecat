/* Baseline x64 entry for BOTH the installer probe and resident jobs. No child
 * process: cancellation, stdin/stdout and the resident worker PID stay unchanged. */
#include <windows.h>
#include <cpuid.h>
#include <wchar.h>
#include <stdio.h>
#include <string.h>
#include "cpu-profile.h"
static int fast_cpu(void){
    const unsigned max=__get_cpuid_max(0,0);
    if(max<7)return 0;
    unsigned a,b,c,d;
    __cpuid_count(1,0,a,b,c,d);
    const unsigned features=c;
    if(!tc_can_read_xcr0(features))return 0;
    unsigned xcr0,hi;
    __asm__ volatile("xgetbv":"=a"(xcr0),"=d"(hi):"c"(0));
    __cpuid_count(7,0,a,b,c,d);
    return tc_use_fast(features,b,xcr0);
}
int main(int argc,char**argv){
    int gpu=0,legacy=0,kept=1;
    for(int i=1;i<argc;i++){
        if(!strcmp(argv[i],"--gpu"))gpu=1;
        else if(!strcmp(argv[i],"--gpu-legacy")){gpu=1;legacy=1;}
        else argv[kept++]=argv[i];
    }
    argc=kept;argv[argc]=NULL;
    int fast=fast_cpu();
    const char *profile=fast?"fast-avx2":"compat-x64";
    if(argc==2 && strcmp(argv[1],"--cpu-profile")==0){fputs(profile,stdout);return 0;}
    if(argc==2 && (!strcmp(argv[1],"--check-model")||!strcmp(argv[1],"--version"))){
        fprintf(stderr,"2CatPrice voice engine: %s\n",gpu?"CUDA":profile);fflush(stderr);
    }
    static wchar_t file[32768];
    DWORD n=GetModuleFileNameW(NULL,file,32768);
    if(!n||n>=32768)return 2;
    wchar_t *name=wcsrchr(file,L'\\');
    if(!name || name-file+64>=32768)return 2;
    // The legacy worker and its dynamic cudart live beside the new DLL.
    // No path from preferences, PATH search, or fallback to another backend.
    wcscpy(name+1,legacy?L"cuda\\voice-cuda-legacy.dll":gpu?L"cuda\\voice-cuda.dll":fast?L"voice-fast.dll":L"voice-compat.dll");
    HMODULE dll=LoadLibraryExW(file,NULL,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR|LOAD_LIBRARY_SEARCH_SYSTEM32);
    if(!dll){fprintf(stderr,"Error loading %s engine, Windows error %lu\n",gpu?"CUDA":profile,GetLastError());return 3;}
    typedef int (*voice_fn)(int,char**);
    voice_fn run=(voice_fn)GetProcAddress(dll,"tc_voice_main");
    if(!run){fputs("Missing tc_voice_main\n",stderr);return 4;}
    return run(argc,argv);
}
