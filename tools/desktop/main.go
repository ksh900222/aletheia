// The builder embeds a complete, verified runtime for exactly one OS and CPU.
package main

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	_ "embed"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

//go:embed app.zip
var payload []byte

func home() (string, error) {
	if path := os.Getenv("ALETHEIA_HOME"); path != "" {
		return filepath.Abs(path)
	}
	dir, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	switch runtime.GOOS {
	case "windows":
		base := os.Getenv("LOCALAPPDATA")
		if base == "" {
			base = filepath.Join(dir, "AppData", "Local")
		}
		return filepath.Join(base, "Aletheia"), nil
	case "darwin":
		return filepath.Join(dir, "Library", "Application Support", "Aletheia"), nil
	default:
		base := os.Getenv("XDG_DATA_HOME")
		if !filepath.IsAbs(base) {
			base = filepath.Join(dir, ".local", "share")
		}
		return filepath.Join(base, "aletheia"), nil
	}
}

func unpack(root string, f *zip.File) error {
	name := filepath.FromSlash(f.Name)
	if !filepath.IsLocal(name) || !f.Mode().IsRegular() {
		return fmt.Errorf("invalid package entry %q", name)
	}
	path := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	r, err := f.Open()
	if err != nil {
		return err
	}
	defer r.Close()
	mode := os.FileMode(0600)
	if name == "node" || name == "node.exe" || filepath.Ext(name) == ".node" {
		mode = 0700
	}
	w, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	_, err = io.Copy(w, r)
	closeErr := w.Close()
	if err != nil {
		return err
	}
	return closeErr
}

func install(base string, payload []byte) (string, error) {
	id := sha256.Sum256(payload)
	dir := filepath.Join(base, "runtime", fmt.Sprintf("%x", id[:10]))
	ready := func() bool {
		_, err := os.Stat(filepath.Join(dir, ".ready"))
		return err == nil
	}
	if ready() {
		return dir, nil
	}
	if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
		return "", err
	}
	temp, err := os.MkdirTemp(filepath.Dir(dir), ".install-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(temp)
	archive, err := zip.NewReader(bytes.NewReader(payload), int64(len(payload)))
	if err != nil {
		return "", err
	}
	for _, f := range archive.File {
		if err := unpack(temp, f); err != nil {
			return "", err
		}
	}
	if err := os.WriteFile(filepath.Join(temp, ".ready"), id[:], 0600); err != nil {
		return "", err
	}
	// A simultaneous first launch may have completed the same installation.
	if err := os.Rename(temp, dir); err != nil && !ready() {
		return "", err
	}
	return dir, nil
}

func launch() error {
	base, err := home()
	if err != nil {
		return err
	}
	dir, err := install(base, payload)
	if err != nil {
		return err
	}
	logPath := filepath.Join(base, "desktop.log")
	log, err := os.OpenFile(logPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer log.Close()
	dir = chooseRuntime(base, dir, log)
	ack, err := os.CreateTemp(base, ".launch-")
	if err != nil {
		return err
	}
	ack.Close()
	defer os.Remove(ack.Name())
	node := "node"
	if runtime.GOOS == "windows" {
		node = "node.exe"
	}
	cmd := exec.Command(filepath.Join(dir, node), "src/desktop.js")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "ALETHEIA_HOME="+base, "ALETHEIA_ACK="+filepath.Base(ack.Name()))
	cmd.Stdout = log
	cmd.Stderr = log
	configure(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	timeout := time.After(2 * time.Minute)
	for {
		select {
		case err := <-done:
			if err != nil {
				return fmt.Errorf("실행 실패 · %v\n%s", err, logPath)
			}
			return nil
		case <-tick.C:
			if s, err := os.Stat(ack.Name()); err == nil && s.Size() > 0 {
				return nil
			}
		case <-timeout:
			return fmt.Errorf("시작이 지연됩니다. 로그 파일을 확인하세요.\n%s", logPath)
		}
	}
}

func main() {
	if err := launch(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		if os.Getenv("ALETHEIA_NO_BROWSER") != "1" {
			showError(err.Error())
		}
		os.Exit(1)
	}
}
