// Setup helper: only pinned downloads, validated before being put into use.
package main

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

//go:embed models.json
var manifest []byte

type entry struct {
	Name   string
	Size   int64
	SHA256 string
}
type spec struct {
	Repository, Revision string
	Hosts                []string
	Files                []entry
}

func valid(p string, f entry) bool {
	s, e := os.Lstat(p)
	if e != nil || !s.Mode().IsRegular() || s.Size() != f.Size {
		return false
	}
	r, e := os.Open(p)
	if e != nil {
		return false
	}
	defer r.Close()
	h := sha256.New()
	_, e = io.Copy(h, r)
	return e == nil && hex.EncodeToString(h.Sum(nil)) == f.SHA256
}
func fetch(c *http.Client, url, p string, f entry) error {
	var off int64
	if s, e := os.Lstat(p); e == nil {
		if !s.Mode().IsRegular() {
			return fmt.Errorf("not a regular download file: %s", f.Name)
		}
		off = s.Size()
	} else if !os.IsNotExist(e) {
		return e
	}
	if off >= f.Size {
		if valid(p, f) {
			return nil
		}
		if err := os.Remove(p); err != nil {
			return err
		}
		off = 0
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Hour)
	defer cancel()
	q, e := http.NewRequestWithContext(ctx, "GET", url, nil)
	if e != nil {
		return e
	}
	q.Header.Set("Accept-Encoding", "identity")
	if off > 0 {
		q.Header.Set("Range", fmt.Sprintf("bytes=%d-", off))
	}
	r, e := c.Do(q)
	if e != nil {
		return e
	}
	defer r.Body.Close()
	if r.StatusCode == 200 {
		off = 0
	} else if r.StatusCode != 206 || r.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", off, f.Size-1, f.Size) {
		return fmt.Errorf("unexpected HTTP response: %d", r.StatusCode)
	}
	if r.ContentLength >= 0 && r.ContentLength != f.Size-off {
		return fmt.Errorf("server size mismatch")
	}
	flags := os.O_CREATE | os.O_WRONLY
	if off == 0 {
		flags |= os.O_TRUNC
	}
	w, e := os.OpenFile(p, flags, 0600)
	if e != nil {
		return e
	}
	defer w.Close()
	if _, e = w.Seek(off, 0); e != nil {
		return e
	}
	buf := make([]byte, 256*1024)
	last := time.Now()
	watchdog := time.AfterFunc(50*time.Second, cancel)
	defer watchdog.Stop()
	for {
		n, err := r.Body.Read(buf)
		if n > 0 {
			watchdog.Reset(50 * time.Second)
			off += int64(n)
			if off > f.Size {
				return fmt.Errorf("excess data")
			}
			if _, e = w.Write(buf[:n]); e != nil {
				return e
			}
			if time.Since(last) > 3*time.Second {
				fmt.Printf("%s: %d%%\n", f.Name, 100*off/f.Size)
				last = time.Now()
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}
	if off != f.Size {
		return io.ErrUnexpectedEOF
	}
	if e = w.Sync(); e != nil {
		return e
	}
	if e = w.Close(); e != nil {
		return e
	}
	if !valid(p, f) {
		os.Remove(p)
		return fmt.Errorf("SHA-256 mismatch")
	}
	return nil
}

// Import the model next to Setup when the full offline bundle was extracted.
// The manifest lives inside this executable, never next to the model files.
// Verify the bytes actually copied before publishing the new destination.
func importLocal(source, dest string, f entry) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != f.Size {
		return fmt.Errorf("unexpected local model size: %s", f.Name)
	}
	return writeChecked(in, dest, f)
}

// The same streaming verification protects copied models, reused DLLs and ZIP entries.
func writeChecked(in io.Reader, dest string, f entry) error {
	out, err := os.CreateTemp(filepath.Dir(dest), ".import-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(out.Name())
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(out, h), io.LimitReader(in, f.Size+1))
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if n != f.Size || hex.EncodeToString(h.Sum(nil)) != f.SHA256 {
		return fmt.Errorf("file verification failed: %s", f.Name)
	}
	return os.Rename(out.Name(), dest)
}

func downloadClient() *http.Client {
	return &http.Client{Transport: &http.Transport{Proxy: http.ProxyFromEnvironment, TLSHandshakeTimeout: 15 * time.Second, ResponseHeaderTimeout: 25 * time.Second}, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if r.URL.Scheme != "https" || len(via) > 8 {
			return fmt.Errorf("invalid redirect")
		}
		return nil
	}}
}

func install(dir string, s spec, offline string) error {
	if e := os.MkdirAll(dir, 0755); e != nil {
		return e
	}
	c := downloadClient()
	for _, f := range s.Files {
		p := filepath.Join(dir, f.Name)
		fmt.Println("Checking:", f.Name)
		if valid(p, f) {
			fmt.Println("Verified, reusing:", f.Name)
			continue
		}
		if offline != "" {
			source := filepath.Join(offline, f.Name)
			if err := importLocal(source, p, f); err == nil {
				fmt.Println("Verified offline model:", f.Name)
				continue
			} else if !os.IsNotExist(err) {
				return err
			}
		}
		var last error = fmt.Errorf("no download source for %s", f.Name)
		for _, host := range s.Hosts {
			url := strings.TrimRight(host, "/") + "/" + s.Repository + "/resolve/" + s.Revision + "/" + f.Name
			fmt.Println("Downloading:", host, f.Name)
			last = fetch(c, url, p+".part", f)
			if last == nil {
				break
			}
			fmt.Println("Download error:", last)
		}
		if last != nil {
			return last
		}
		if e := os.Rename(p+".part", p); e != nil {
			return e
		}
		fmt.Println("SHA-256 OK:", f.Name)
	}
	return nil
}
func main() {
	if len(os.Args) > 1 && os.Args[1] == "--cuda" {
		if len(os.Args) != 5 {
			os.Exit(2)
		}
		var plan cudaPackage
		if err := json.Unmarshal(cudaManifest, &plan); err != nil {
			panic(err)
		}
		if err := installCUDA(downloadClient(), os.Args[2], os.Args[3], os.Args[4], plan); err != nil {
			fmt.Fprintln(os.Stderr, "NVIDIA:", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) != 2 && len(os.Args) != 3 {
		os.Exit(2)
	}
	offline := ""
	if len(os.Args) == 3 {
		offline = os.Args[2]
	}
	var s spec
	if e := json.Unmarshal(manifest, &s); e != nil {
		panic(e)
	}
	if e := install(os.Args[1], s, offline); e != nil {
		fmt.Fprintln(os.Stderr, e)
		os.Exit(1)
	}
}
