#include <assert.h>
#include "cpu-profile.h"

int main(void) {
    const uint32_t all = TC_XSAVE | TC_OSXSAVE | TC_AVX | TC_F16C | TC_FMA;
    assert(tc_use_fast(all, TC_AVX2, 6));
    /* SSE4.1 + SSE4.2 without AVX, as on the G6400. Never execute XGETBV. */
    const uint32_t sse = (1u << 19) | (1u << 20);
    assert(!tc_can_read_xcr0(sse));
    assert(!tc_use_fast(sse, 0, 0));
    const uint32_t features[] = {TC_XSAVE, TC_OSXSAVE, TC_AVX, TC_F16C, TC_FMA};
    for (unsigned i = 0; i < sizeof(features)/sizeof(features[0]); ++i) {
        assert(!tc_use_fast(all ^ features[i], TC_AVX2, 6));
        if (i < 3) assert(!tc_can_read_xcr0(all ^ features[i]));
    }
    assert(!tc_use_fast(all, 0, 6));
    assert(!tc_use_fast(all, TC_AVX2, 2));
    assert(!tc_use_fast(all, TC_AVX2, 4));
    return 0;
}
