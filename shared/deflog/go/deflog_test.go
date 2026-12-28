package deflog

import (
	"bufio"
	"encoding/hex"
	"os"
	"strconv"
	"strings"
	"testing"
)

// Every record of the shared conformance vectors renders to the C library's text.
func TestVectors(t *testing.T) {
	// Bazel runs the test in the package (shared/deflog); `go test` in shared/deflog/go.
	f, err := os.Open("testdata/vectors.txt")
	if err != nil {
		f, err = os.Open("../testdata/vectors.txt")
	}
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	r := NewRenderer()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	n, bad := 0, 0
	for sc.Scan() {
		fs := strings.Split(sc.Text(), " ")
		switch fs[0] {
		case "group":
			r.Clear()
		case "str":
			off, _ := strconv.ParseUint(fs[1], 10, 64)
			s, _ := hex.DecodeString(fs[2])
			r.Put(off, s)
		case "rec":
			rec, _ := hex.DecodeString(fs[1])
			want := ""
			if len(fs) > 2 {
				w, _ := hex.DecodeString(fs[2])
				want = string(w)
			}
			_, got, err := r.Render(rec)
			n++
			if err != nil || got != want {
				bad++
				if bad < 10 {
					t.Errorf("%s: %v\n want %q\n got  %q", fs[1], err, want, got)
				}
			}
		}
	}
	if n < 3000 || bad != 0 {
		t.Fatalf("%d of %d vectors differ", bad, n)
	}
	t.Logf("%d vectors", n)
}

func frame(rec []byte) []byte {
	return append(append([]byte{0x02}, rec...), CRC8(rec))
}

func TestDecoderAsksTheBoard(t *testing.T) {
	// An image: the app descriptor, then "[a] %d\n" at 256.
	img := append(make([]byte, 256), []byte("[a] %d\n\x00")...)
	b := BuildID{0x42000020, uint32(len(img)), CRC32(img[256:], 0)}
	rec := []byte{0, 0, 7, 0x80, 0x02, 10} // t_ms 7, fmt @256, %d = 5
	rec[0] = byte(len(rec))
	d := NewDecoder(Options{Ask: true, AskBuild: true})
	if out := d.Feed(append([]byte("boot\n"), frame(rec)...), 1); len(out) != 1 || out[0].Text != "boot\n" {
		t.Fatalf("%q", out)
	}
	if q := d.Requests(); len(q) != 1 || q[0] != "LOG ID" {
		t.Fatalf("%q", q)
	}
	d.Feed([]byte("[log] build="+b.String()+"\n"), 2)
	if q := d.Requests(); len(q) != 1 || q[0] != "LOGSTR 256" {
		t.Fatalf("%q", q)
	}
	out := d.Feed([]byte("[logstr] 256 "+hex.EncodeToString(img[256:263])+"\n"), 3)
	if len(out) != 3 || out[0].Text != "[a] 5\n" || out[0].At != 1 || out[2].At != 3 {
		t.Fatalf("%+v", out)
	}
	if _, recs, _ := d.Stats(); recs != 1 {
		t.Fatal(recs)
	}
	if got, data, err := ParseTable(append(append([]byte("LMLS1\x00\x00\x00"), b12(b)...), img...)); err != nil || got != b || len(data) != len(img) {
		t.Fatal(got, err)
	}
}

func b12(b BuildID) []byte {
	x := b.bytes()
	o := make([]byte, 12)
	for i := range o {
		o[i] = byte(x[i])
	}
	return o
}
