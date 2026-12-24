package logger

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSetupFileHonorsDisabledAndLevelEnvironment(t *testing.T) {
	root := t.TempDir()
	t.Setenv("AINOVEL_LOG_ENABLED", "0")
	t.Setenv("AINOVEL_LOG_LEVEL", "debug")
	cleanup := SetupFile(root, "headless.log", false)
	slog := defaultLogger()
	slog.Error("still discarded")
	cleanup()
	if _, err := os.Stat(filepath.Join(root, "logs", "headless.log")); !os.IsNotExist(err) {
		t.Fatalf("disabled logger created a file: %v", err)
	}

	t.Setenv("AINOVEL_LOG_ENABLED", "1")
	t.Setenv("AINOVEL_LOG_LEVEL", "warn")
	cleanup = SetupFile(root, "headless.log", false)
	logger := defaultLogger()
	logger.Info("info hidden")
	logger.Warn("warn retained")
	cleanup()
	data, err := os.ReadFile(filepath.Join(root, "logs", "headless.log"))
	if err != nil {
		t.Fatalf("read log: %v", err)
	}
	if !strings.Contains(string(data), "warn retained") || strings.Contains(string(data), "info hidden") {
		t.Fatalf("unexpected log content: %s", data)
	}
}

func defaultLogger() *slog.Logger {
	return slog.Default()
}
