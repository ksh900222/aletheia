package main

import (
	"archive/zip"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSignedUpdate(t *testing.T) {
	root := t.TempDir()
	var data bytes.Buffer
	z := zip.NewWriter(&data)
	f, e := z.Create("package.json")
	if e != nil {
		t.Fatal(e)
	}
	fmt.Fprint(f, `{"version":"0.10.0"}`)
	if e = z.Close(); e != nil {
		t.Fatal(e)
	}
	blob := data.Bytes()
	key, private, _ := ed25519.GenerateKey(rand.Reader)
	sum := sha256.Sum256(blob)
	r := release{Version: "0.10.0", Target: "linux-x64", SHA256: hex.EncodeToString(sum[:])}
	r.Signature = hex.EncodeToString(ed25519.Sign(private, []byte(strings.Join([]string{"aletheia-v1", r.Target, r.Version, r.SHA256}, "\n"))))
	meta, _ := json.Marshal(r)
	fetch := func(url string, _ int64, _ time.Duration) ([]byte, error) {
		if strings.HasSuffix(url, ".json") {
			return meta, nil
		}
		return blob, nil
	}
	os.WriteFile(filepath.Join(root, "package.json"), []byte(`{"version":"0.9.9"}`), 0600)
	run := func() (string, error) { return candidate(root, root, r.Target, key, fetch) }
	if _, err := candidate(root, root, "win32-x64", key, fetch); err == nil {
		t.Fatal("wrong target")
	}
	prev := meta
	meta = bytes.Replace(meta, []byte("0.10.0"), []byte("0.11.0"), 1)
	if _, err := run(); err == nil {
		t.Fatal("forged signature accepted")
	}
	meta = prev
	blob[0] ^= 1
	if _, err := run(); err == nil {
		t.Fatal("modified payload accepted")
	}
	blob[0] ^= 1
	dir, err := run()
	if err != nil || localVersion(dir) != "0.10.0" {
		t.Fatal(err, dir)
	}
	os.WriteFile(filepath.Join(root, ".last-good"), []byte(filepath.Base(dir)), 0600)
	t.Setenv("ALETHEIA_OFFLINE", "1")
	if chooseRuntime(root, root, io.Discard) != dir {
		t.Fatal("offline rollback")
	}
	os.WriteFile(filepath.Join(dir, ".rejected"), []byte("bad"), 0600)
	if next, _ := run(); next != root {
		t.Fatal("repeated failed update")
	}
	for _, v := range []string{"0.9.9", "0.8.0", "0.20", "1.0.0-rc", "../2.0.0"} {
		if newer(v, "0.9.9") {
			t.Fatal("invalid version", v)
		}
	}
}

// Run in the native .desktop-build/<target> directory after desktop:release.
func TestPackagedRelease(t *testing.T) {
	target := os.Getenv("TEST_TARGET")
	if target == "" {
		t.Skip("no release metadata")
	}
	raw, err := os.ReadFile("../../tools/desktop/update-key.hex")
	if err != nil {
		t.Fatal(err)
	}
	key, _ := hex.DecodeString(strings.TrimSpace(string(raw)))
	root := t.TempDir()
	os.WriteFile(filepath.Join(root, "package.json"), []byte(`{"version":"0.1.0"}`), 0600)
	fetch := func(url string, _ int64, _ time.Duration) ([]byte, error) {
		return os.ReadFile(filepath.Join("../../dist/updates", filepath.Base(url)))
	}
	dir, err := candidate(root, root, target, key, fetch)
	if err != nil || dir == root {
		t.Fatal(err)
	}
	if err = preflight(dir); err != nil {
		t.Fatal(err)
	}
}
