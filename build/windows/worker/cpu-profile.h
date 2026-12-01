#pragma once
#include <stdint.h>
/* CPUID.01H:ECX + CPUID.07H:EBX + OS-enabled XMM/YMM register state. */
#define TC_XSAVE   (UINT32_C(1)<<26)
#define TC_OSXSAVE (UINT32_C(1)<<27)
#define TC_AVX     (UINT32_C(1)<<28)
#define TC_F16C    (UINT32_C(1)<<29)
#define TC_FMA     (UINT32_C(1)<<12)
#define TC_AVX2    (UINT32_C(1)<<5)
static inline int tc_can_read_xcr0(uint32_t ecx){
    return (ecx & (TC_XSAVE|TC_OSXSAVE|TC_AVX))==(TC_XSAVE|TC_OSXSAVE|TC_AVX);
}
static inline int tc_use_fast(uint32_t ecx,uint32_t ebx7,uint32_t xcr0){
    return tc_can_read_xcr0(ecx) && (ecx & (TC_F16C|TC_FMA))==(TC_F16C|TC_FMA)
        && (ebx7 & TC_AVX2) && (xcr0 & 6)==6;
}
