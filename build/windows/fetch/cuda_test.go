package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCUDAReleasePins(t *testing.T) {
	var spec cudaPackage
	if err := json.Unmarshal(cudaManifest, &spec); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("../cuda-toolkit.json")
	if err != nil {
		t.Fatal(err)
	}
	var lock struct {
		Packages map[string]struct {
			Rel    string `json:"relative_path"`
			Size   int64  `json:"size,string"`
			SHA256 string
		}
	}
	if err := json.Unmarshal(raw, &lock); err != nil {
		t.Fatal(err)
	}
	p := lock.Packages["libcublas"]
	if p.Rel != "libcublas/windows-x86_64/"+spec.Archive.Name || p.Size != spec.Archive.Size || p.SHA256 != spec.Archive.SHA256 {
		t.Fatal("Wrong NVIDIA revision")
	}
	if len(spec.Files) != 2 || spec.Files[0].Name != "cublas64_12.dll" || spec.Files[1].Name != "cublasLt64_12.dll" {
		t.Fatal("Check the NSIS exclusions before changing the runtime set")
	}
}

func fixtureEntry(name string, data []byte) entry {
	return entry{name, int64(len(data)), fmt.Sprintf("%x", sha256.Sum256(data))}
}

func cudaFixture(t *testing.T, variant string) (cudaPackage, []byte) {
	t.Helper()
	buf := new(bytes.Buffer)
	w := zip.NewWriter(buf)
	add := func(name, data string) {
		out, e := w.Create(name)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = io.WriteString(out, data); e != nil {
			t.Fatal(e)
		}
	}
	var spec cudaPackage
	for i, name := range []string{"cublas64_12.dll", "cublasLt64_12.dll"} {
		content := "verified " + name
		spec.Files = append(spec.Files, fixtureEntry(name, []byte(content)))
		path := "gpu/bin/" + name
		if i == 1 {
			switch variant {
			case "bad-dll":
				content = "modified " + name
			case "duplicate":
				add(path, content)
			case "wrong-dir":
				path = "other/bin/" + name
			case "missing":
				continue
			case "oversize":
				content += "!"
			}
		}
		add(path, content)
	}
	add("gpu/bin/nvblas64_12.dll", "not requested")
	add("gpu/bin/unrelated.exe", "not requested")
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	spec.Archive = fixtureEntry("gpu.zip", buf.Bytes())
	if variant == "bad-zip" {
		spec.Archive.SHA256 = strings.Repeat("0", 64)
	}
	return spec, buf.Bytes()
}

func cudaClient(t *testing.T, payload []byte, offset int) *http.Client {
	t.Helper()
	return &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		if payload == nil {
			t.Fatal("unexpected network request")
		}
		if r.URL.String() != cudaBase+"gpu.zip" || r.Method != "GET" {
			t.Fatal(r.URL, r.Method)
		}
		resp := &http.Response{StatusCode: 200, Header: http.Header{}, ContentLength: int64(len(payload) - offset), Body: io.NopCloser(bytes.NewReader(payload[offset:]))}
		if offset != 0 {
			if r.Header.Get("Range") != fmt.Sprintf("bytes=%d-", offset) {
				t.Fatal("missing resume")
			}
			resp.StatusCode = 206
			resp.Header.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", offset, len(payload)-1, len(payload)))
		}
		return resp, nil
	})}
}

func TestCUDAResumeReuseAndUpdate(t *testing.T) {
	spec, b := cudaFixture(t, "")
	base := filepath.Join(t.TempDir(), "安装 测试")
	dest, cache, newdir := filepath.Join(base, "installed"), filepath.Join(base, "cache"), filepath.Join(base, "new")
	if err := os.MkdirAll(cache, 0700); err != nil {
		t.Fatal(err)
	}
	part := filepath.Join(cache, "gpu.zip.part")
	if err := os.WriteFile(part, b[:15], 0600); err != nil {
		t.Fatal(err)
	}
	if err := installCUDA(cudaClient(t, b, 15), dest, dest, cache, spec); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Fatal("archive retained")
	}
	noNetwork := cudaClient(t, nil, 0)
	if err := installCUDA(noNetwork, dest, dest, cache, spec); err != nil {
		t.Fatal(err)
	}
	if err := installCUDA(noNetwork, newdir, dest, cache, spec); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{dest, newdir} {
		if items, err := os.ReadDir(dir); err != nil || len(items) != 2 {
			t.Fatal("unexpected installed files", items, err)
		}
		for _, f := range spec.Files {
			if !valid(filepath.Join(dir, f.Name), f) {
				t.Fatal("invalid", dir, f.Name)
			}
		}
	}
	// Same-length tampering is detected even if all paths still exist.
	f := spec.Files[1]
	if err := os.WriteFile(filepath.Join(dest, f.Name), bytes.Repeat([]byte("x"), int(f.Size)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := installCUDA(cudaClient(t, b, 0), dest, dest, cache, spec); err != nil || !valid(filepath.Join(dest, f.Name), f) {
		t.Fatal("repair failed", err)
	}
}

func TestCUDAFailurePreservesExistingRuntime(t *testing.T) {
	for _, variant := range []string{"bad-zip", "bad-dll", "duplicate", "wrong-dir", "missing", "oversize", "second-locked"} {
		t.Run(variant, func(t *testing.T) {
			spec, b := cudaFixture(t, variant)
			dest, cache := t.TempDir(), t.TempDir()
			first := filepath.Join(dest, spec.Files[0].Name)
			if err := os.WriteFile(first, []byte("old"), 0600); err != nil {
				t.Fatal(err)
			}
			if variant == "second-locked" {
				if err := os.Mkdir(filepath.Join(dest, spec.Files[1].Name), 0700); err != nil {
					t.Fatal(err)
				}
			}
			if err := installCUDA(cudaClient(t, b, 0), dest, dest, cache, spec); err == nil {
				t.Fatal("invalid archive or target accepted")
			}
			if old, err := os.ReadFile(first); err != nil || string(old) != "old" {
				t.Fatal("first file changed on error", err)
			}
			if files, err := filepath.Glob(filepath.Join(dest, ".2cat-*")); err != nil || len(files) != 0 {
				t.Fatal(files, err)
			}
		})
	}
}
