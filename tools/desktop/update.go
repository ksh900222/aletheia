package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Pinned at build time. A release can replace the runtime, never the launcher or its trust key.
var updateKey, target string

const channel = "https://github.com/ksh900222/aletheia/releases/latest/download/aletheia-"

type release struct{ Version, Target, SHA256, Signature string }
type download func(string, int64, time.Duration) ([]byte, error)

func getAsset(url string, limit int64, timeout time.Duration) ([]byte, error) {
	client := &http.Client{Timeout: timeout, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if req.URL.Scheme != "https" || len(via) > 5 {
			return errors.New("invalid update redirect")
		}
		return nil
	}}
	res, err := client.Get(url)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.ContentLength > limit {
		return nil, fmt.Errorf("release HTTP %d", res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if int64(len(b)) > limit {
		return nil, errors.New("release too large")
	}
	return b, err
}

func parseVersion(s string) ([3]int, error) {
	var v [3]int
	parts := strings.Split(s, ".")
	if len(parts) != 3 {
		return v, errors.New("invalid release version")
	}
	for i, p := range parts {
		n, err := strconv.ParseUint(p, 10, 31)
		if err != nil || strconv.FormatUint(n, 10) != p {
			return v, errors.New("invalid version number")
		}
		v[i] = int(n)
	}
	return v, nil
}
func newer(a, b string) bool {
	x, e := parseVersion(a)
	y, f := parseVersion(b)
	if e != nil || f != nil {
		return false
	}
	for i := range x {
		if x[i] != y[i] {
			return x[i] > y[i]
		}
	}
	return false
}
func localVersion(dir string) string {
	data, err := os.ReadFile(filepath.Join(dir, "package.json"))
	var p release
	if err != nil || json.Unmarshal(data, &p) != nil {
		return ""
	}
	return p.Version
}
func lastWorking(base, embedded string) string {
	id, err := os.ReadFile(filepath.Join(base, ".last-good"))
	if err != nil || len(id) != 20 {
		return embedded
	}
	if _, err := hex.DecodeString(string(id)); err != nil {
		return embedded
	}
	dir := filepath.Join(base, "runtime", string(id))
	ready, err := os.ReadFile(filepath.Join(dir, ".ready"))
	if err == nil && len(ready) == 32 && hex.EncodeToString(ready[:10]) == string(id) && newer(localVersion(dir), localVersion(embedded)) {
		return dir
	}
	return embedded
}

func candidate(base, current, platform string, key ed25519.PublicKey, fetch download) (string, error) {
	stem := channel + platform
	data, err := fetch(stem+".json", 4096, 4*time.Second)
	if err != nil {
		return "", err
	}
	var r release
	if err = json.Unmarshal(data, &r); err != nil {
		return "", err
	}
	sig, err := hex.DecodeString(r.Signature)
	msg := []byte(strings.Join([]string{"aletheia-v1", r.Target, r.Version, r.SHA256}, "\n"))
	if err != nil || r.Target != platform || len(key) != ed25519.PublicKeySize || !ed25519.Verify(key, msg, sig) {
		return "", errors.New("release signature or platform mismatch")
	}
	if !newer(r.Version, localVersion(current)) {
		return current, nil
	}
	digest, err := hex.DecodeString(r.SHA256)
	if err != nil || len(digest) != 32 {
		return "", errors.New("invalid release digest")
	}
	cached := filepath.Join(base, "runtime", r.SHA256[:20])
	if st, err := os.Stat(filepath.Join(cached, ".rejected")); err == nil && time.Since(st.ModTime()) < 24*time.Hour {
		return current, nil
	}
	blob, err := fetch(stem+".zip", 128<<20, 90*time.Second)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(blob)
	if !bytes.Equal(sum[:], digest) {
		return "", errors.New("release checksum mismatch")
	}
	dir, err := install(base, blob)
	if err != nil {
		return "", err
	}
	if localVersion(dir) != r.Version {
		return "", errors.New("release version mismatch")
	}
	return dir, nil
}

// Test the signed app and native SQLite library without opening the owner's files or starting services.
func preflight(dir string) error {
	home, err := os.MkdirTemp("", "aletheia-check-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(home)
	node := "node"
	if runtime.GOOS == "windows" {
		node = "node.exe"
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(dir, node), "-e", "require('./src/server'); require('./src/db').close()")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "ALETHEIA_HOME="+home, "ALETHEIA_TEST_MEMORY=1", "ALETHEIA_OFFLINE=1", "TEAM_PEERS_DB=", "TEAM_SETTINGS_JSON=")
	configure(cmd)
	return cmd.Run()
}

func chooseRuntime(base, embedded string, log io.Writer) string {
	current := lastWorking(base, embedded)
	if os.Getenv("ALETHEIA_OFFLINE") == "1" || os.Getenv("ALETHEIA_AUTO_UPDATE") == "0" {
		return current
	}
	if _, err := os.Stat(filepath.Join(base, ".updates-disabled")); err == nil {
		return current
	}
	if _, err := os.Stat(filepath.Join(base, "data", "vault", "pending")); err == nil {
		return current
	}
	key, _ := hex.DecodeString(updateKey)
	dir, err := candidate(base, current, target, key, getAsset)
	if err == nil && dir != current {
		err = preflight(dir)
	}
	if err != nil {
		fmt.Fprintln(log, "[update] using installed app:", err)
		return current
	}
	if dir != current {
		fmt.Fprintln(log, "[update] verified", localVersion(dir))
	}
	return dir
}
