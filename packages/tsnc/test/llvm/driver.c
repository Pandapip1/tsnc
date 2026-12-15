#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

int32_t tsnc_tags(uint64_t);
int32_t tsnc_box_int32_tags(int32_t);
int32_t tsnc_box_f64_tags(double);
int32_t tsnc_box_bool_tags(_Bool);
int32_t tsnc_unbox_int32(uint64_t);
double tsnc_unbox_f64(uint64_t);
uint64_t tsnc_roundtrip_f64(double);
int32_t tsnc_roundtrip_int32(int32_t);
int32_t tsnc_roundtrip_bool(_Bool);
int32_t tsnc_to_int32(double);
int32_t tsnc_add_overflows(int32_t, int32_t);
int32_t tsnc_switch(int32_t);
int32_t tsnc_ic_slot(void);

static _Alignas(16) uint64_t cell[4];

static double fromBits(uint64_t bits) {
    double d;
    memcpy(&d, &bits, sizeof d);
    return d;
}

int main(void) {
    const uint64_t words[] = {0x0, 0x2, 0x6, 0x7, 0xa, (uint64_t)(uintptr_t)cell, 0xfffe000000000005, 0x3fe2000000000000};
    printf("tags");
    for (unsigned i = 0; i < sizeof words / sizeof words[0]; i++) {
        printf(" %03" PRIx32, (uint32_t)tsnc_tags(words[i]));
    }
    printf("\n");
    printf("box_tags %03" PRIx32 " %03" PRIx32 " %03" PRIx32 " %03" PRIx32 " %03" PRIx32 "\n", (uint32_t)tsnc_box_int32_tags(-1),
           (uint32_t)tsnc_box_f64_tags(-1.0 / 0.0), (uint32_t)tsnc_box_f64_tags(fromBits(0xfff8000000000001)), (uint32_t)tsnc_box_bool_tags(0),
           (uint32_t)tsnc_box_bool_tags(1));
    printf("unbox %" PRId32 " %" PRId32 " %g %g\n", tsnc_unbox_int32(0xfffe00000000002a), tsnc_unbox_int32(0xfffe0000ffffffff),
           tsnc_unbox_f64(0x3ffa000000000000), tsnc_unbox_f64(0xa));
    const uint64_t doubles[] = {0x3ff8000000000000, 0x8000000000000000, 0x7ff0000000000000, 0xfff0000000000000, 0x7ff4000000000001, 0xfff8000000000001};
    printf("roundtrip_f64");
    for (unsigned i = 0; i < sizeof doubles / sizeof doubles[0]; i++) {
        printf(" %016" PRIx64, tsnc_roundtrip_f64(fromBits(doubles[i])));
    }
    printf("\n");
    printf("roundtrip %" PRId32 " %" PRId32 " %" PRId32 " %" PRId32 "\n", tsnc_roundtrip_int32(-2147483647 - 1), tsnc_roundtrip_int32(7),
           tsnc_roundtrip_bool(0), tsnc_roundtrip_bool(1));
    const double inputs[] = {0.0, -0.0, 1.9, -1.9, 2147483648.0, -2147483648.0, 2147483647.0, 4294967296.0, -4294967296.0, 4294967301.0,
                             -4294967297.0, 9007199254740993.0, 9007199254740994.0, -9007199254740994.0, 1e20, 1e308, -1e308,
                             1.0 / 0.0, -1.0 / 0.0, 0.0 / 0.0};
    printf("to_int32");
    for (unsigned i = 0; i < sizeof inputs / sizeof inputs[0]; i++) {
        printf(" %" PRId32, tsnc_to_int32(inputs[i]));
    }
    printf("\n");
    printf("add_overflows %" PRId32 " %" PRId32 "\n", tsnc_add_overflows(2147483647, 1), tsnc_add_overflows(-5, 7));
    printf("switch %" PRId32 " %" PRId32 " %" PRId32 "\n", tsnc_switch(1), tsnc_switch(2), tsnc_switch(9));
    printf("ic_slot %" PRId32 "\n", tsnc_ic_slot());
    return 0;
}
