// Model installer: exact immutable revision and digest; only ever writes into the chosen model folder.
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
	s, e := os.Stat(p)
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
	if s, e := os.Stat(p); e == nil {
		off = s.Size()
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
func install(dir string, s spec) error {
	if e := os.MkdirAll(dir, 0755); e != nil {
		return e
	}
	c := &http.Client{Transport: &http.Transport{Proxy: http.ProxyFromEnvironment, TLSHandshakeTimeout: 15 * time.Second, ResponseHeaderTimeout: 25 * time.Second}, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if r.URL.Scheme != "https" || len(via) > 8 {
			return fmt.Errorf("invalid redirect")
		}
		return nil
	}}
	for _, f := range s.Files {
		p := filepath.Join(dir, f.Name)
		fmt.Println("Checking:", f.Name)
		if valid(p, f) {
			fmt.Println("Verified, reusing:", f.Name)
			continue
		}
		var last error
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
	if len(os.Args) != 2 {
		os.Exit(2)
	}
	var s spec
	if e := json.Unmarshal(manifest, &s); e != nil {
		panic(e)
	}
	if e := install(os.Args[1], s); e != nil {
		fmt.Fprintln(os.Stderr, e)
		os.Exit(1)
	}
}
