/* The deferred-log decoder's C ABI (shared/deflog/abi/deflog_abi.rs, the contract of each
 * function is there). Handles are opaque; byte outputs point into a handle and stay valid
 * until the next call that changes it. Build ids are 12 bytes: base, size, crc (u32 LE). */
#ifndef SHARED_DEFLOG_DEFLOG_ABI_H_
#define SHARED_DEFLOG_DEFLOG_ABI_H_

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct DeflogRenderer DeflogRenderer;
typedef struct DeflogDecoder DeflogDecoder;
typedef struct DeflogBytes DeflogBytes;

uint8_t deflog_crc8(const uint8_t *p, size_t n);
uint32_t deflog_crc32(const uint8_t *p, size_t n, uint32_t crc);

/* deflog_renderer_render's results. */
#define DEFLOG_OK 0
#define DEFLOG_MISSING 1    /* deflog_renderer_missing(): the string it needs */
#define DEFLOG_BAD_RECORD 2 /* a malformed header */
#define DEFLOG_TRUNCATED 3  /* the arguments end before the format */
#define DEFLOG_BAD_CONV 4   /* a conversion records don't carry */

DeflogRenderer *deflog_renderer_new(void);
void deflog_renderer_free(DeflogRenderer *r);
void deflog_renderer_clear(DeflogRenderer *r);
void deflog_renderer_image(DeflogRenderer *r, const uint8_t *data, size_t n);
void deflog_renderer_put(DeflogRenderer *r, uint64_t off, const uint8_t *s, size_t n);
int deflog_renderer_render(DeflogRenderer *r, const uint8_t *rec, size_t n);
const uint8_t *deflog_renderer_text(const DeflogRenderer *r, size_t *n);
uint64_t deflog_renderer_t_ms(const DeflogRenderer *r);
uint64_t deflog_renderer_missing(const DeflogRenderer *r);

/* deflog_table_parse's errors. */
#define DEFLOG_TABLE_NOT_A_TABLE 1
#define DEFLOG_TABLE_BAD_ELF 2
#define DEFLOG_TABLE_NO_RODATA 3
#define DEFLOG_TABLE_CORRUPT 4

const uint8_t *deflog_bytes(const DeflogBytes *b, size_t *n);
void deflog_bytes_free(DeflogBytes *b);
int deflog_table_parse(const uint8_t *file, size_t n, uint8_t build[12], DeflogBytes **data);
DeflogBytes *deflog_table_file(const uint8_t build[12], const uint8_t *data, size_t n);

/* deflog_decoder_stat's counters. */
#define DEFLOG_STAT_BAD_FRAMES 0
#define DEFLOG_STAT_RECORDS 1
#define DEFLOG_STAT_GAVE_UP 2
#define DEFLOG_STAT_HELD 3
#define DEFLOG_STAT_PENDING 4
#define DEFLOG_STAT_ASKED 5

DeflogDecoder *deflog_decoder_new(int ask, int ask_build, double retry_s, double give_up_s, const char *cache_dir);
void deflog_decoder_free(DeflogDecoder *d);
void deflog_decoder_set_ask(DeflogDecoder *d, int ask, int ask_build);
void deflog_decoder_add_table(DeflogDecoder *d, const uint8_t build[12], const uint8_t *data, size_t n);
void deflog_decoder_feed(DeflogDecoder *d, const uint8_t *p, size_t n, double now);
void deflog_decoder_poll(DeflogDecoder *d, double now);
void deflog_decoder_give_up(DeflogDecoder *d);
void deflog_decoder_port_lost(DeflogDecoder *d, double now);
void deflog_decoder_save_cache(DeflogDecoder *d);
int deflog_decoder_next_text(DeflogDecoder *d, double *t, const uint8_t **p, size_t *n);
/* -1 none, 0 LOG ID, 1 LOGSTR with the offsets in *offs[0..*n). */
int deflog_decoder_next_request(DeflogDecoder *d, const uint64_t **offs, size_t *n);
uint64_t deflog_decoder_stat(const DeflogDecoder *d, uint32_t which);
int deflog_decoder_build(const DeflogDecoder *d, uint8_t out[12]);
/* The i-th item held for a string answer: -1 none, 0 text, 1 a record. */
int deflog_decoder_held(const DeflogDecoder *d, size_t i, double *t, const uint8_t **p, size_t *n);
const uint8_t *deflog_decoder_pending(const DeflogDecoder *d, size_t *n);
void deflog_decoder_put_string(DeflogDecoder *d, const uint8_t build[12], uint64_t off, const uint8_t *s, size_t n,
                               int known);

#ifdef __cplusplus
}
#endif

#endif /* SHARED_DEFLOG_DEFLOG_ABI_H_ */
