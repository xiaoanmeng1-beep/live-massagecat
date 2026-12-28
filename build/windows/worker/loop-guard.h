#pragma once
#include <cstdint>
// Only generated talker codes, never reference audio or another slot.
// At 12.5 Hz require >= 20 frames and >= 4 periods. No global penalty change.
inline int tc_loop_period(const int32_t* h,int n) {
    for(int p=1;p<=16;++p){
        const int window=p*4<20?20:p*4;
        if(n<window)break;
        int misses=0;
        for(int i=n-1;i>=n-window+p;--i)
            if(h[i]!=h[i-p] && ++misses>1)break;
        if(misses<=1)return p;
    }
    return 0;
}
inline bool tc_guard(float* logits,int vocab,int eos,const int32_t* h,int n){
    const int p=tc_loop_period(h,n);
    if(!p)return true;
    // If the cycle persists after intervention, discard the whole take.
    // Never manufacture EOS or release a truncated price.
    if(n>=40 && tc_loop_period(h,n-10)==p && tc_loop_period(h,n-20)==p)
        return false;
    const int next=h[n-p];
    if(next>=0 && next<vocab && next!=eos)logits[next]-=4.f;
    return true;
}
