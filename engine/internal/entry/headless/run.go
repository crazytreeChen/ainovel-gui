package headless

import (
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/crazytreeChen/ainovel-engine/assets"
	"github.com/crazytreeChen/ainovel-engine/internal/bootstrap"
	"github.com/crazytreeChen/ainovel-engine/internal/diag"
	"github.com/crazytreeChen/ainovel-engine/internal/domain"
	"github.com/crazytreeChen/ainovel-engine/internal/entry/startup"
	"github.com/crazytreeChen/ainovel-engine/internal/host"
	"github.com/crazytreeChen/ainovel-engine/internal/logger"
	"github.com/crazytreeChen/ainovel-engine/internal/store"
)

type Options struct {
	Prompt string
	Stdin  io.Reader
	Stdout io.Writer
	Stderr io.Writer
}

// Run 以无界面模式运行会话内核，直接消费 Engine 事件与流式输出。
func Run(cfg bootstrap.Config, bundle assets.Bundle, opts Options) error {
	stdout := opts.Stdout
	if stdout == nil {
		stdout = os.Stdout
	}
	stderr := opts.Stderr
	if stderr == nil {
		stderr = os.Stderr
	}
	stdin := opts.Stdin
	if stdin == nil {
		stdin = os.Stdin
	}

	eng, err := host.New(cfg, bundle)
	if err != nil {
		return err
	}
	eng.AskUser().SetHandler(newTerminalAskUser(stdin, stderr).handle)
	cleanup := logger.SetupFile(eng.Dir(), "headless.log", false)
	defer cleanup()
	defer eng.Close()
	defer func() { _, _ = diag.Export(store.NewStore(eng.Dir())) }()

	prompt := strings.TrimSpace(opts.Prompt)
	if prompt != "" {
		plan, err := startup.PrepareQuick(startup.Request{
			Mode:        startup.ModeQuick,
			UserPrompt:  prompt,
			OutputDir:   eng.Dir(),
			Interactive: true,
		})
		if err != nil {
			return err
		}
		fmt.Fprintf(stderr, "headless 启动: %s\n", eng.Dir())
		if err := eng.PrepareUserRules(plan.RawPrompt); err != nil {
			return err
		}
		if err := eng.StartPrepared(plan.StartPrompt); err != nil {
			return err
		}
	} else {
		items, err := eng.ReplayQueue(0)
		if err != nil {
			return err
		}
		roundHasContent, err := replayQueue(items, stdout, stderr)
		if err != nil {
			return err
		}
		label, err := eng.Resume()
		if err != nil {
			return err
		}
		if label == "" {
			return fmt.Errorf("headless 模式需要 --prompt，或输出目录 %q 下已有可恢复会话", eng.Dir())
		}
		fmt.Fprintf(stderr, "headless 恢复: %s (%s)\n", eng.Dir(), label)
		return consume(eng, stdout, stderr, roundHasContent)
	}

	return consume(eng, stdout, stderr, false)
}

// writeTagged 写出带标记的流内容，\x02 切换思考/正文状态
func writeTagged(w io.Writer, s string, isThinking *bool) {
	if s == "" {
		return
	}
	if strings.Contains(s, "\x02") {
		*isThinking = !*isThinking
		s = strings.ReplaceAll(s, "\x02", "")
		if *isThinking {
			io.WriteString(w, "\n[T]\n")
		} else {
			io.WriteString(w, "\n[C]\n")
		}
	}
	if s != "" {
		io.WriteString(w, s)
	}
}

func consume(eng *host.Host, stdout, stderr io.Writer, roundHasContent bool) error {
	isThinking := false
	for {
		select {
		case ev, ok := <-eng.Events():
			if !ok {
				return nil
			}
			writeEvent(stderr, ev)
		case delta, ok := <-eng.Stream():
			if !ok {
				continue
			}
			if delta == host.StreamClearSentinel {
				if roundHasContent {
					io.WriteString(stdout, "\n[C]\n\n")
					roundHasContent = false
				}
				continue
			}
			if delta == "" {
				continue
			}
			writeTagged(stdout, delta, &isThinking)
			roundHasContent = true
		case _, ok := <-eng.Done():
			if !ok {
				return nil
			}
			return drainPending(eng, stdout, stderr, roundHasContent)
		}
	}
}

func drainPending(eng *host.Host, stdout, stderr io.Writer, roundHasContent bool) error {
	isThinking := false
	for {
		select {
		case ev, ok := <-eng.Events():
			if ok {
				writeEvent(stderr, ev)
			}
		case delta, ok := <-eng.Stream():
			if !ok {
				continue
			}
			if delta == host.StreamClearSentinel {
				if roundHasContent {
					io.WriteString(stdout, "\n[C]\n")
					roundHasContent = false
				}
				continue
			}
			if delta != "" {
				writeTagged(stdout, delta, &isThinking)
				roundHasContent = true
			}
		default:
			if roundHasContent {
				io.WriteString(stdout, "\n")
			}
			return nil
		}
	}
}

func writeEvent(w io.Writer, ev host.Event) {
	if w == nil || strings.TrimSpace(ev.Summary) == "" {
		return
	}
	ts := ev.Time.Format("15:04:05")
	if ts == "00:00:00" {
		ts = "--:--:--"
	}
	fmt.Fprintf(w, "[%s] [%s] %s\n", ts, ev.Category, ev.Summary)
}

func replayQueue(items []domain.RuntimeQueueItem, stdout, stderr io.Writer) (bool, error) {
	var roundHasContent bool
	isThinking := false
	for _, item := range items {
		switch item.Kind {
		case domain.RuntimeQueueUIEvent:
			writeEvent(stderr, host.Event{
				Time:     item.Time,
				Category: item.Category,
				Summary:  item.Summary,
			})
		case domain.RuntimeQueueStreamClear:
			if roundHasContent {
				if _, err := io.WriteString(stdout, "\n[C]\n"); err != nil {
					return roundHasContent, err
				}
				roundHasContent = false
			}
		case domain.RuntimeQueueStreamDelta:
			text := host.ReplayDeltaText(item)
			if text == "" {
				continue
			}
			writeTagged(stdout, text, &isThinking)
			roundHasContent = true
		}
	}
	return roundHasContent, nil
}
