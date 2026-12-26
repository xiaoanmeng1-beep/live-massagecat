package main

import (
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestVerifyAndResume(t *testing.T) {
	const body = "golden model"
	file := entry{"model.gguf", int64(len(body)), fmt.Sprintf("%x", sha256.Sum256([]byte(body)))}
	for _, tc := range []struct {
		name, part, payload, contentRange, reqRange string
		status                                      int
		ok                                          bool
	}{
		{"fresh", "", body, "", "", 200, true},
		{"resume", body[:4], body[4:], "bytes 4-11/12", "bytes=4-", 206, true},
		{"ignored range", body[:4], body, "", "bytes=4-", 200, true},
		{"bad range", body[:4], body[4:], "bytes 4-12/13", "bytes=4-", 206, false},
		{"bad sha", "", "wrong! model", "", "", 200, false},
		{"bad length", "", "partial", "", "", 200, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := filepath.Join(t.TempDir(), "part")
			if tc.part != "" {
				if e := os.WriteFile(p, []byte(tc.part), 0600); e != nil {
					t.Fatal(e)
				}
			}
			c := &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
				if r.Header.Get("Range") != tc.reqRange {
					t.Fatal(r.Header.Get("Range"))
				}
				h := http.Header{}
				if tc.contentRange != "" {
					h.Set("Content-Range", tc.contentRange)
				}
				return &http.Response{StatusCode: tc.status, Header: h, Body: io.NopCloser(strings.NewReader(tc.payload)), ContentLength: int64(len(tc.payload))}, nil
			})}
			e := fetch(c, "https://test.invalid/model", p, file)
			if (e == nil) != tc.ok || valid(p, file) != tc.ok {
				t.Fatalf("error=%v", e)
			}
		})
	}
}

func TestLocalModelsBeforeNetwork(t *testing.T) {
	src := filepath.Join(t.TempDir(), "安装包", "models")
	dst := filepath.Join(t.TempDir(), "安装目录", "data", "qwen3-tts")
	if err := os.MkdirAll(src, 0755); err != nil {
		t.Fatal(err)
	}
	payload := []byte("known-good")
	f := entry{"model.gguf", int64(len(payload)), fmt.Sprintf("%x", sha256.Sum256(payload))}
	s := spec{Files: []entry{f}}
	input, output := filepath.Join(src, f.Name), filepath.Join(dst, f.Name)
	if err := os.WriteFile(input, payload, 0600); err != nil {
		t.Fatal(err)
	}
	if err := install(dst, s, src); err != nil || !valid(output, f) {
		t.Fatal("expected verified offline model", err)
	}
	if err := os.WriteFile(input, []byte("wrong-data"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := install(dst, s, src); err != nil || !valid(output, f) {
		t.Fatal("must prefer valid installed model", err)
	}
	if err := os.WriteFile(output, []byte("previous"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := install(dst, s, src); err == nil {
		t.Fatal("corrupt local model accepted")
	}
	if b, err := os.ReadFile(output); err != nil || string(b) != "previous" {
		t.Fatal("bad import erased existing data")
	}
	if left, _ := filepath.Glob(filepath.Join(dst, ".import-*")); len(left) != 0 {
		t.Fatal("temporary file leaked")
	}
}
