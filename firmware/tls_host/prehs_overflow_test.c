/* Host test: a peer must not overflow the dynamic RX buffer before the handshake ends.
 *
 * Links @embedded//nix:mbedtls_host_asan: the device's mbedtls tree and ESP-IDF
 * dynamic-buffer port (CONFIG_MBEDTLS_DYNAMIC_BUFFER, -Wl,--wrap of the ssl entry
 * points, the device's record lengths) built for the host under AddressSanitizer.
 * It runs a TLS 1.2 server on in-memory pipes. A real mbedtls client sends ClientHello;
 * once the server waits for the client's next flight, the test writes, raw:
 *
 *   1. a warning alert (2 bytes; mbedtls skips it and reads the next record into the
 *      same RX buffer, which the port sized for the 2-byte alert), then
 *   2. a handshake record with IN_CONTENT_LEN bytes of content.
 *
 * Unfixed port: the second record is written past the alert-sized buffer (ASan:
 * heap-buffer-overflow, the process aborts). Fixed port: the server fails the
 * handshake with an error and nothing overflows. Exit 0 = no overflow.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "mbedtls/ctr_drbg.h"
#include "mbedtls/entropy.h"
#include "mbedtls/error.h"
#include "mbedtls/pk.h"
#include "mbedtls/ssl.h"
#include "mbedtls/x509_crt.h"

struct pipe {
    unsigned char buf[65536];
    size_t len;
};

static struct pipe c2s, s2c;

struct endpoint {
    struct pipe *in, *out;
};

static int pipe_send(void *ctx, const unsigned char *b, size_t n)
{
    struct pipe *p = ((struct endpoint *)ctx)->out;
    if (n > sizeof(p->buf) - p->len) {
        n = sizeof(p->buf) - p->len;
    }
    if (n == 0) {
        return MBEDTLS_ERR_SSL_WANT_WRITE;
    }
    memcpy(p->buf + p->len, b, n);
    p->len += n;
    return (int)n;
}

static int pipe_recv(void *ctx, unsigned char *b, size_t n)
{
    struct pipe *p = ((struct endpoint *)ctx)->in;
    if (p->len == 0) {
        return MBEDTLS_ERR_SSL_WANT_READ;
    }
    if (n > p->len) {
        n = p->len;
    }
    memcpy(b, p->buf, n);
    memmove(p->buf, p->buf + n, p->len - n);
    p->len -= n;
    return (int)n;
}

#define CHECK(x)                                                              \
    do {                                                                      \
        int r_ = (x);                                                         \
        if (r_ != 0) {                                                        \
            fprintf(stderr, "%s:%d: %s = -0x%04x\n", __FILE__, __LINE__, #x, \
                    (unsigned)-r_);                                           \
            exit(2);                                                          \
        }                                                                     \
    } while (0)

static void self_signed(mbedtls_pk_context *key, mbedtls_x509_crt *crt,
                        mbedtls_ctr_drbg_context *drbg)
{
    CHECK(mbedtls_pk_setup(key, mbedtls_pk_info_from_type(MBEDTLS_PK_ECKEY)));
    CHECK(mbedtls_ecp_gen_key(MBEDTLS_ECP_DP_SECP256R1, mbedtls_pk_ec(*key),
                              mbedtls_ctr_drbg_random, drbg));
    mbedtls_x509write_cert w;
    mbedtls_x509write_crt_init(&w);
    mbedtls_x509write_crt_set_subject_key(&w, key);
    mbedtls_x509write_crt_set_issuer_key(&w, key);
    CHECK(mbedtls_x509write_crt_set_subject_name(&w, "CN=prehs"));
    CHECK(mbedtls_x509write_crt_set_issuer_name(&w, "CN=prehs"));
    mbedtls_x509write_crt_set_md_alg(&w, MBEDTLS_MD_SHA256);
    unsigned char serial[1] = {1};
    CHECK(mbedtls_x509write_crt_set_serial_raw(&w, serial, sizeof serial));
    CHECK(mbedtls_x509write_crt_set_validity(&w, "20250101000000", "20450101000000"));
    unsigned char der[2048];
    int n = mbedtls_x509write_crt_der(&w, der, sizeof der, mbedtls_ctr_drbg_random, drbg);
    if (n < 0) {
        CHECK(n);
    }
    CHECK(mbedtls_x509_crt_parse_der(crt, der + sizeof der - n, (size_t)n));
    mbedtls_x509write_crt_free(&w);
}

int main(void)
{
    mbedtls_entropy_context ent;
    mbedtls_ctr_drbg_context drbg;
    mbedtls_entropy_init(&ent);
    mbedtls_ctr_drbg_init(&drbg);
    CHECK(mbedtls_ctr_drbg_seed(&drbg, mbedtls_entropy_func, &ent, NULL, 0));
#if defined(MBEDTLS_USE_PSA_CRYPTO)
    psa_crypto_init();
#endif

    mbedtls_pk_context key;
    mbedtls_x509_crt crt;
    mbedtls_pk_init(&key);
    mbedtls_x509_crt_init(&crt);
    self_signed(&key, &crt, &drbg);

    mbedtls_ssl_config scfg, ccfg;
    mbedtls_ssl_config_init(&scfg);
    mbedtls_ssl_config_init(&ccfg);
    CHECK(mbedtls_ssl_config_defaults(&scfg, MBEDTLS_SSL_IS_SERVER,
                                      MBEDTLS_SSL_TRANSPORT_STREAM,
                                      MBEDTLS_SSL_PRESET_DEFAULT));
    CHECK(mbedtls_ssl_config_defaults(&ccfg, MBEDTLS_SSL_IS_CLIENT,
                                      MBEDTLS_SSL_TRANSPORT_STREAM,
                                      MBEDTLS_SSL_PRESET_DEFAULT));
    mbedtls_ssl_conf_rng(&scfg, mbedtls_ctr_drbg_random, &drbg);
    mbedtls_ssl_conf_rng(&ccfg, mbedtls_ctr_drbg_random, &drbg);
    CHECK(mbedtls_ssl_conf_own_cert(&scfg, &crt, &key));
    mbedtls_ssl_conf_authmode(&ccfg, MBEDTLS_SSL_VERIFY_NONE);

    mbedtls_ssl_context srv, cli;
    mbedtls_ssl_init(&srv);
    mbedtls_ssl_init(&cli);
    CHECK(mbedtls_ssl_setup(&srv, &scfg));
    CHECK(mbedtls_ssl_setup(&cli, &ccfg));
    static struct endpoint sep = {&c2s, &s2c}, cep = {&s2c, &c2s};
    mbedtls_ssl_set_bio(&srv, &sep, pipe_send, pipe_recv, NULL);
    mbedtls_ssl_set_bio(&cli, &cep, pipe_send, pipe_recv, NULL);

    /* Run both sides until the server waits for the client's second flight. */
    for (int i = 0; i < 200; i++) {
        int sstate = srv.MBEDTLS_PRIVATE(state);
        if (sstate == MBEDTLS_SSL_CLIENT_CERTIFICATE ||
            sstate == MBEDTLS_SSL_CLIENT_KEY_EXCHANGE) {
            break;
        }
        int r = mbedtls_ssl_handshake_step(&cli);
        if (r != 0 && r != MBEDTLS_ERR_SSL_WANT_READ && r != MBEDTLS_ERR_SSL_WANT_WRITE) {
            CHECK(r);
        }
        r = mbedtls_ssl_handshake_step(&srv);
        if (r != 0 && r != MBEDTLS_ERR_SSL_WANT_READ && r != MBEDTLS_ERR_SSL_WANT_WRITE) {
            CHECK(r);
        }
    }
    if (srv.MBEDTLS_PRIVATE(state) != MBEDTLS_SSL_CLIENT_CERTIFICATE &&
        srv.MBEDTLS_PRIVATE(state) != MBEDTLS_SSL_CLIENT_KEY_EXCHANGE) {
        fprintf(stderr, "server never reached the client's second flight (state %d)\n",
                srv.MBEDTLS_PRIVATE(state));
        return 2;
    }
    c2s.len = 0; /* drop anything the client queued; the peer speaks raw now */

    /* 1. a warning alert (user_canceled), plaintext: mbedtls skips it (NON_FATAL). */
    static const unsigned char alert[] = {0x15, 0x03, 0x03, 0x00, 0x02, 0x01, 0x5a};
    memcpy(c2s.buf + c2s.len, alert, sizeof alert);
    c2s.len += sizeof alert;
    /* 2. a handshake record with IN_CONTENT_LEN bytes of content. */
    const size_t body = MBEDTLS_SSL_IN_CONTENT_LEN;
    unsigned char *rec = c2s.buf + c2s.len;
    rec[0] = 0x16;
    rec[1] = 0x03;
    rec[2] = 0x03;
    rec[3] = (unsigned char)(body >> 8);
    rec[4] = (unsigned char)body;
    rec[5] = 0x10; /* client_key_exchange claiming the whole record */
    rec[6] = 0;
    rec[7] = (unsigned char)((body - 4) >> 8);
    rec[8] = (unsigned char)(body - 4);
    memset(rec + 9, 0x41, body - 4);
    c2s.len += 5 + body;

    /* Step the server until it fails or stops making progress (it skips the
     * client certificate state without a read). */
    int r = 0;
    for (int i = 0; i < 8 && r == 0; i++) {
        r = mbedtls_ssl_handshake_step(&srv);
    }
    char err[128];
    mbedtls_strerror(r, err, sizeof err);
    printf("server after alert + %zu B record: -0x%04x (%s), state %d\n", body,
           (unsigned)-r, err, srv.MBEDTLS_PRIVATE(state));
    if (r == 0 || r == MBEDTLS_ERR_SSL_WANT_READ) {
        fprintf(stderr, "FAIL: the server did not reject the bogus record\n");
        return 1;
    }
    printf("PASS: no RX buffer overflow\n");

    mbedtls_ssl_free(&srv);
    mbedtls_ssl_free(&cli);
    mbedtls_ssl_config_free(&scfg);
    mbedtls_ssl_config_free(&ccfg);
    mbedtls_x509_crt_free(&crt);
    mbedtls_pk_free(&key);
    mbedtls_ctr_drbg_free(&drbg);
    mbedtls_entropy_free(&ent);
    return 0;
}
