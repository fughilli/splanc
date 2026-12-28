// Package deflog binds the deferred-log decoder (shared/deflog, Rust) into Go through its
// C ABI (include/deflog_abi.h): rendering records and decoding a serial console's bytes.
//
// No Go in this repo reads a board's console today (the hitl CLI only reserves rigs and
// ssh's in; the rig image's hitl-monitor is Python): this package is the binding a Go
// reader uses, tested against the shared conformance vectors.
package deflog

/*
#include <stdlib.h>
#include "deflog_abi.h"
*/
import "C"

import (
	"errors"
	"fmt"
	"runtime"
	"unsafe"
)

// BuildID names an image's strings: its read-only data's base, size and CRC-32.
type BuildID struct{ Base, Size, CRC uint32 }

func (b BuildID) String() string { return fmt.Sprintf("%08x:%d:%08x", b.Base, b.Size, b.CRC) }

func (b BuildID) bytes() [12]C.uint8_t {
	var o [12]C.uint8_t
	for i, v := range []uint32{b.Base, b.Size, b.CRC} {
		for k := 0; k < 4; k++ {
			o[4*i+k] = C.uint8_t(v >> (8 * k))
		}
	}
	return o
}

func buildFrom(o [12]C.uint8_t) BuildID {
	w := func(i int) uint32 {
		return uint32(o[i]) | uint32(o[i+1])<<8 | uint32(o[i+2])<<16 | uint32(o[i+3])<<24
	}
	return BuildID{w(0), w(4), w(8)}
}

func ptr(b []byte) *C.uint8_t {
	if len(b) == 0 {
		return nil
	}
	return (*C.uint8_t)(unsafe.Pointer(&b[0]))
}

// CRC8 of a frame's record.
func CRC8(b []byte) uint8 { return uint8(C.deflog_crc8(ptr(b), C.size_t(len(b)))) }

// CRC32 (zlib's), continued from crc.
func CRC32(b []byte, crc uint32) uint32 {
	return uint32(C.deflog_crc32(ptr(b), C.size_t(len(b)), C.uint32_t(crc)))
}

// MissingError: the record names a string the renderer doesn't have.
type MissingError struct{ Offset uint64 }

func (e *MissingError) Error() string { return fmt.Sprintf("string @%#x unknown", e.Offset) }

var (
	ErrBadRecord = errors.New("deflog: malformed record")
	ErrTruncated = errors.New("deflog: arguments end before the format")
	ErrBadConv   = errors.New("deflog: a conversion records don't carry")
)

// Renderer renders single records with the strings it was given.
type Renderer struct{ r *C.DeflogRenderer }

func NewRenderer() *Renderer {
	r := &Renderer{C.deflog_renderer_new()}
	runtime.SetFinalizer(r, func(r *Renderer) { C.deflog_renderer_free(r.r) })
	return r
}

// Image sets the whole read-only data (a string is the bytes from its offset to a NUL).
func (r *Renderer) Image(data []byte) {
	C.deflog_renderer_image(r.r, ptr(data), C.size_t(len(data)))
	runtime.KeepAlive(data)
}

// Put adds one string by offset.
func (r *Renderer) Put(off uint64, s []byte) {
	C.deflog_renderer_put(r.r, C.uint64_t(off), ptr(s), C.size_t(len(s)))
	runtime.KeepAlive(s)
}

// Clear forgets every string.
func (r *Renderer) Clear() { C.deflog_renderer_clear(r.r) }

// Render one record (rec[0] == len(rec)): its time and text, or why not (*MissingError,
// ErrBadRecord, ErrTruncated, ErrBadConv).
func (r *Renderer) Render(rec []byte) (tMs uint64, text string, err error) {
	st := C.deflog_renderer_render(r.r, ptr(rec), C.size_t(len(rec)))
	runtime.KeepAlive(rec)
	var n C.size_t
	p := C.deflog_renderer_text(r.r, &n)
	text = C.GoStringN((*C.char)(unsafe.Pointer(p)), C.int(n))
	switch st {
	case C.DEFLOG_OK:
		return uint64(C.deflog_renderer_t_ms(r.r)), text, nil
	case C.DEFLOG_MISSING:
		return 0, text, &MissingError{uint64(C.deflog_renderer_missing(r.r))}
	case C.DEFLOG_BAD_RECORD:
		return 0, text, ErrBadRecord
	case C.DEFLOG_TRUNCATED:
		return 0, text, ErrTruncated
	default:
		return 0, text, ErrBadConv
	}
}

// ParseTable reads an ELF's or a .logstrings file's bytes: the build id and read-only data.
func ParseTable(file []byte) (BuildID, []byte, error) {
	var b [12]C.uint8_t
	var data *C.DeflogBytes
	st := C.deflog_table_parse(ptr(file), C.size_t(len(file)), &b[0], &data)
	runtime.KeepAlive(file)
	switch st {
	case 0:
	case C.DEFLOG_TABLE_NOT_A_TABLE:
		return BuildID{}, nil, errors.New("deflog: not a string table")
	case C.DEFLOG_TABLE_BAD_ELF:
		return BuildID{}, nil, errors.New("deflog: not a little-endian ELF32")
	case C.DEFLOG_TABLE_NO_RODATA:
		return BuildID{}, nil, errors.New("deflog: no _rodata_start/_rodata_end symbols")
	default:
		return BuildID{}, nil, errors.New("deflog: corrupt string table")
	}
	defer C.deflog_bytes_free(data)
	var n C.size_t
	p := C.deflog_bytes(data, &n)
	return buildFrom(b), C.GoBytes(unsafe.Pointer(p), C.int(n)), nil
}

// Options of a Decoder (see shared/deflog/src/decoder.rs).
type Options struct {
	Ask, AskBuild   bool    // hold records and ask the board (LOG ID first) for strings
	RetryS, GiveUpS float64 // 0: the defaults (1 s, 4 s)
	CacheDir        string  // keep the board's answers here per build ("" off)
}

// Text is a piece of decoded console output and when its bytes arrived.
type Text struct {
	At   float64
	Text string
}

// Decoder turns a console's bytes into text: frames decoded, the rest passed through.
// Not safe for concurrent use.
type Decoder struct{ d *C.DeflogDecoder }

func NewDecoder(o Options) *Decoder {
	if o.RetryS == 0 {
		o.RetryS = 1
	}
	if o.GiveUpS == 0 {
		o.GiveUpS = 4
	}
	var dir *C.char
	if o.CacheDir != "" {
		dir = C.CString(o.CacheDir)
		defer C.free(unsafe.Pointer(dir))
	}
	b := func(v bool) C.int {
		if v {
			return 1
		}
		return 0
	}
	d := &Decoder{C.deflog_decoder_new(b(o.Ask), b(o.AskBuild), C.double(o.RetryS), C.double(o.GiveUpS), dir)}
	runtime.SetFinalizer(d, func(d *Decoder) { C.deflog_decoder_free(d.d) })
	return d
}

// AddTable gives a string table (ParseTable's result).
func (d *Decoder) AddTable(b BuildID, data []byte) {
	bb := b.bytes()
	C.deflog_decoder_add_table(d.d, &bb[0], ptr(data), C.size_t(len(data)))
	runtime.KeepAlive(data)
}

func (d *Decoder) drain() []Text {
	var out []Text
	for {
		var t C.double
		var p *C.uint8_t
		var n C.size_t
		if C.deflog_decoder_next_text(d.d, &t, &p, &n) == 0 {
			return out
		}
		out = append(out, Text{float64(t), C.GoStringN((*C.char)(unsafe.Pointer(p)), C.int(n))})
	}
}

// Feed bytes that arrived at now (seconds): the text that is ready.
func (d *Decoder) Feed(b []byte, now float64) []Text {
	C.deflog_decoder_feed(d.d, ptr(b), C.size_t(len(b)), C.double(now))
	runtime.KeepAlive(b)
	return d.drain()
}

// Poll while the port is quiet: stale frame starts, re-asks, giving up.
func (d *Decoder) Poll(now float64) []Text {
	C.deflog_decoder_poll(d.d, C.double(now))
	return d.drain()
}

// PortLost: the port closed (or the capture ended); everything held goes out.
func (d *Decoder) PortLost(now float64) []Text {
	C.deflog_decoder_port_lost(d.d, C.double(now))
	return d.drain()
}

// Requests: the console lines to send the board ("LOG ID", "LOGSTR <off>..."), oldest first.
func (d *Decoder) Requests() []string {
	var out []string
	for {
		var offs *C.uint64_t
		var n C.size_t
		switch C.deflog_decoder_next_request(d.d, &offs, &n) {
		case -1:
			return out
		case 0:
			out = append(out, "LOG ID")
		default:
			s := "LOGSTR"
			for _, o := range unsafe.Slice((*uint64)(unsafe.Pointer(offs)), int(n)) {
				s += fmt.Sprintf(" %d", o)
			}
			out = append(out, s)
		}
	}
}

// Stats: bad frames, records, records shown undecoded.
func (d *Decoder) Stats() (badFrames, records, gaveUp uint64) {
	return uint64(C.deflog_decoder_stat(d.d, C.DEFLOG_STAT_BAD_FRAMES)),
		uint64(C.deflog_decoder_stat(d.d, C.DEFLOG_STAT_RECORDS)),
		uint64(C.deflog_decoder_stat(d.d, C.DEFLOG_STAT_GAVE_UP))
}
