package logger

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Setup 初始化 slog 默认 logger。
// w 为日志输出目标，level 为最低日志级别。
func Setup(w io.Writer, level slog.Level) {
	h := slog.NewTextHandler(w, &slog.HandlerOptions{
		Level: level,
		ReplaceAttr: func(groups []string, a slog.Attr) slog.Attr {
			// 时间只保留时分秒，节省空间
			if a.Key == slog.TimeKey {
				a.Value = slog.StringValue(a.Value.Time().Format("15:04:05"))
			}
			return a
		},
	})
	slog.SetDefault(slog.New(h))
}

// SetupFile 初始化日志到文件，返回清理函数。
// alsoStderr=true 时同时输出到 stderr。
func SetupFile(outputDir, filename string, alsoStderr bool) func() {
	logPath := filepath.Join(outputDir, "logs", filename)
	if err := os.MkdirAll(filepath.Dir(logPath), 0o755); err != nil {
		Setup(io.Discard, configuredLevel())
		return func() {}
	}

	level := configuredLevel()
	if !configuredEnabled() {
		w := io.Discard
		if alsoStderr {
			w = os.Stderr
		}
		Setup(w, level)
		return func() {}
	}

	writer := newRotatingFile(logPath, configuredMaxBytes(), configuredRetention())
	var w io.Writer = writer
	if alsoStderr {
		w = io.MultiWriter(os.Stderr, writer)
	}
	Setup(w, level)

	return func() { _ = writer.Close() }
}

func configuredEnabled() bool {
	value := strings.TrimSpace(os.Getenv("AINOVEL_LOG_ENABLED"))
	return value != "0" && !strings.EqualFold(value, "false") && !strings.EqualFold(value, "off")
}

func configuredLevel() slog.Level {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("AINOVEL_LOG_LEVEL"))) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	case "info":
		return slog.LevelInfo
	default:
		return slog.LevelDebug
	}
}

func configuredMaxBytes() int64 {
	mb, err := strconv.Atoi(os.Getenv("AINOVEL_LOG_MAX_MB"))
	if err != nil || mb < 1 {
		mb = 50
	}
	if mb > 4096 {
		mb = 4096
	}
	return int64(mb) * 1024 * 1024
}

func configuredRetention() time.Duration {
	days, err := strconv.Atoi(os.Getenv("AINOVEL_LOG_RETENTION_DAYS"))
	if err != nil || days < 1 {
		days = 14
	}
	if days > 365 {
		days = 365
	}
	return time.Duration(days) * 24 * time.Hour
}

type rotatingFile struct {
	mu        sync.Mutex
	path      string
	maxBytes  int64
	retention time.Duration
	file      *os.File
	size      int64
}

func newRotatingFile(path string, maxBytes int64, retention time.Duration) *rotatingFile {
	w := &rotatingFile{path: path, maxBytes: maxBytes, retention: retention}
	_ = w.prune()
	return w
}

func (w *rotatingFile) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		if err := w.open(); err != nil {
			return 0, err
		}
	}
	if w.size > 0 && w.size+int64(len(p)) > w.maxBytes {
		if err := w.rotate(); err != nil {
			return 0, err
		}
	}
	n, err := w.file.Write(p)
	w.size += int64(n)
	if err == nil {
		_ = w.file.Sync()
	}
	return n, err
}

func (w *rotatingFile) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	return err
}

func (w *rotatingFile) open() error {
	f, err := os.OpenFile(w.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return err
	}
	w.file, w.size = f, info.Size()
	return nil
}

func (w *rotatingFile) rotate() error {
	if err := w.file.Close(); err != nil {
		return err
	}
	w.file = nil
	ext := filepath.Ext(w.path)
	stem := strings.TrimSuffix(w.path, ext)
	stamp := time.Now().Format("20060102-150405")
	target := stem + "-" + stamp + ext
	for n := 1; n <= 9999; n++ {
		if _, err := os.Stat(target); os.IsNotExist(err) {
			break
		}
		target = stem + "-" + stamp + "-" + strconv.Itoa(n) + ext
	}
	if err := os.Rename(w.path, target); err != nil {
		return err
	}
	w.size = 0
	_ = w.prune()
	return w.open()
}

func (w *rotatingFile) prune() error {
	dir := filepath.Dir(w.path)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	base := filepath.Base(w.path)
	ext := filepath.Ext(base)
	stem := strings.TrimSuffix(base, ext)
	now := time.Now()
	type candidate struct {
		path   string
		size   int64
		mtime  time.Time
		active bool
	}
	var retained []candidate
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || (name != base && !(strings.HasPrefix(name, stem+"-") && strings.HasSuffix(name, ext))) {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		if name != base && now.Sub(info.ModTime()) > w.retention {
			_ = os.Remove(filepath.Join(dir, name))
			continue
		}
		retained = append(retained, candidate{
			path: filepath.Join(dir, name), size: info.Size(), mtime: info.ModTime(), active: name == base,
		})
	}
	sort.Slice(retained, func(i, j int) bool { return retained[i].mtime.Before(retained[j].mtime) })
	var total int64
	for _, file := range retained {
		total += file.size
	}
	for _, file := range retained {
		if total <= w.maxBytes {
			break
		}
		if file.active {
			continue
		}
		if err := os.Remove(file.path); err == nil {
			total -= file.size
		}
	}
	return nil
}
