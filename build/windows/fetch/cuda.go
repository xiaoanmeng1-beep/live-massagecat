package main

import (
	"archive/zip"
	_ "embed"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// These hashes describe the official REDIST, not a user-supplied manifest.
// The app-specific voice engine and the NVIDIA license stay in the installer.
//
//go:embed cuda.json
var cudaManifest []byte

const cudaBase = "https://developer.download.nvidia.com/compute/cuda/redist/libcublas/windows-x86_64/"

type cudaPackage struct {
	Archive entry
	Files   []entry
}

// Extract only the exact two pinned entries. Never use a ZIP path as a local path.
func unpackCUDA(archive, stage string, spec cudaPackage, missing []entry) error {
	z, err := zip.OpenReader(archive)
	if err != nil {
		return err
	}
	defer z.Close()
	prefix := strings.TrimSuffix(spec.Archive.Name, ".zip") + "/bin/"
	for _, f := range missing {
		var member *zip.File
		for _, m := range z.File {
			if m.Name == prefix+f.Name {
				if member != nil || !m.Mode().IsRegular() || m.UncompressedSize64 != uint64(f.Size) {
					return fmt.Errorf("unexpected NVIDIA member: %s", f.Name)
				}
				member = m
			}
		}
		if member == nil {
			return fmt.Errorf("missing NVIDIA member: %s", f.Name)
		}
		in, err := member.Open()
		if err != nil {
			return err
		}
		err = writeChecked(in, filepath.Join(stage, f.Name), f)
		in.Close()
		if err != nil {
			return err
		}
		fmt.Println("SHA-256 OK:", f.Name)
	}
	return nil
}

// For a new install dest is the live CUDA directory; for an in-app update it is
// the *new* directory, populated before the updater swaps any installed files.
// Use the same-volume staging directory so incomplete downloads never go live.
func installCUDA(client *http.Client, dest, previous, cache string, spec cudaPackage) error {
	if err := os.MkdirAll(dest, 0755); err != nil {
		return err
	}
	var pending []entry
	for _, f := range spec.Files {
		if valid(filepath.Join(dest, f.Name), f) {
			fmt.Println("Verified, reusing:", f.Name)
		} else {
			pending = append(pending, f)
		}
	}
	if len(pending) == 0 {
		return nil
	}
	stage, err := os.MkdirTemp(dest, ".2cat-stage-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	var missing []entry
	for _, f := range pending {
		src := filepath.Join(previous, f.Name)
		if previous == dest || !valid(src, f) {
			missing = append(missing, f)
			continue
		}
		if err := importLocal(src, filepath.Join(stage, f.Name), f); err != nil {
			return err
		}
		fmt.Println("Verified, reusing:", f.Name)
	}
	var part string
	if len(missing) != 0 {
		if err := os.MkdirAll(cache, 0700); err != nil {
			return err
		}
		part = filepath.Join(cache, spec.Archive.Name+".part")
		fmt.Println("NVIDIA cuBLAS:", spec.Archive.Name)
		if err := fetch(client, cudaBase+spec.Archive.Name, part, spec.Archive); err != nil {
			return err
		}
		fmt.Println("NVIDIA archive verified. Extracting...")
		if err := unpackCUDA(part, stage, spec, missing); err != nil {
			return err
		}
	}
	if err := publishCUDA(stage, dest, pending); err != nil {
		return err
	}
	if part != "" {
		os.Remove(part)
		os.Remove(cache) // empty directory only
	}
	return nil
}

// No component is changed until every replacement has passed verification.
// Roll back a locked or unwritable file without discarding its old sibling.
func publishCUDA(stage, dest string, files []entry) (err error) {
	backup, err := os.MkdirTemp(dest, ".2cat-previous-")
	if err != nil {
		return err
	}
	var saved, installed []string
	defer func() {
		if err == nil {
			os.RemoveAll(backup)
			return
		}
		for _, name := range installed {
			os.Remove(filepath.Join(dest, name))
		}
		for _, name := range saved {
			if e := os.Rename(filepath.Join(backup, name), filepath.Join(dest, name)); e != nil {
				err = fmt.Errorf("%w; previous DLL preserved in %s: %v", err, backup, e)
			}
		}
		os.Remove(backup) // retain any files that could not be restored
	}()
	for _, f := range files {
		target := filepath.Join(dest, f.Name)
		if info, e := os.Lstat(target); e == nil {
			if !info.Mode().IsRegular() {
				return fmt.Errorf("unexpected target: %s", f.Name)
			}
			if e := os.Rename(target, filepath.Join(backup, f.Name)); e != nil {
				return e
			}
			saved = append(saved, f.Name)
		} else if !os.IsNotExist(e) {
			return e
		}
		if err := os.Rename(filepath.Join(stage, f.Name), target); err != nil {
			return err
		}
		installed = append(installed, f.Name)
	}
	return nil
}
