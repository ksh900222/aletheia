//go:build darwin || linux

package main

import (
	"os/exec"
	"runtime"
	"syscall"
)

func configure(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
}
func showError(message string) {
	if runtime.GOOS == "darwin" {
		_ = exec.Command("/usr/bin/osascript", "-e", "on run argv", "-e", "display alert \"Aletheia\" message (item 1 of argv)", "-e", "end run", message).Run()
	} else if err := exec.Command("zenity", "--error", "--no-markup", "--title=Aletheia", "--text="+message).Run(); err != nil {
		_ = exec.Command("notify-send", "Aletheia", message).Run()
	}
}
