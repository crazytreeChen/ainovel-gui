package store

import (
	"fmt"
	"os"
	"slices"
	"strings"

	"github.com/crazytreeChen/ainovel-engine/internal/domain"
	"github.com/crazytreeChen/ainovel-engine/internal/errs"
)

// ProgressStore 管理创作进度状态。
type ProgressStore struct{ io *IO }

type FoundationProgressUpdate struct {
	NovelName     string
	Phase         domain.Phase
	TotalChapters *int
	Layered       *bool
	CurrentVolume *int
	CurrentArc    *int
}

func NewProgressStore(io *IO) *ProgressStore { return &ProgressStore{io: io} }

// Load 读取 meta/progress.json。不存在时返回 nil。
func (s *ProgressStore) Load() (*domain.Progress, error) {
	s.io.mu.RLock()
	defer s.io.mu.RUnlock()
	return s.loadUnlocked()
}

func (s *ProgressStore) loadUnlocked() (*domain.Progress, error) {
	var p domain.Progress
	if err := s.io.ReadJSONUnlocked("meta/progress.json", &p); err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	return &p, nil
}

// Save 保存进度。
func (s *ProgressStore) Save(p *domain.Progress) error {
	s.io.mu.Lock()
	defer s.io.mu.Unlock()
	return s.saveUnlocked(p)
}

func (s *ProgressStore) saveUnlocked(p *domain.Progress) error {
	return s.io.WriteJSONUnlocked("meta/progress.json", p)
}

// Init 创建初始进度。
func (s *ProgressStore) Init(novelName string, totalChapters int) error {
	return s.Save(&domain.Progress{
		NovelName:     novelName,
		Phase:         domain.PhaseInit,
		TotalChapters: totalChapters,
	})
}

// ApplyFoundationUpdate 原子写入一次基础设定调用涉及的所有进度字段。
// 字段验证和状态转换先完成，避免多个独立写入形成“半成功”进度。
func (s *ProgressStore) ApplyFoundationUpdate(update FoundationProgressUpdate) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			p = &domain.Progress{}
		}
		if update.Phase != "" {
			if err := domain.ValidatePhaseTransition(p.Phase, update.Phase); err != nil {
				return err
			}
			p.Phase = update.Phase
		}
		if name := strings.TrimSpace(update.NovelName); name != "" {
			p.NovelName = name
		}
		if update.TotalChapters != nil {
			p.TotalChapters = *update.TotalChapters
		}
		if update.Layered != nil {
			p.Layered = *update.Layered
		}
		if update.CurrentVolume != nil {
			p.CurrentVolume = *update.CurrentVolume
		}
		if update.CurrentArc != nil {
			p.CurrentArc = *update.CurrentArc
		}
		return s.saveUnlocked(p)
	})
}

// SetTotalChapters 设定总章节数。
func (s *ProgressStore) SetTotalChapters(n int) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			p = &domain.Progress{}
		}
		p.TotalChapters = n
		return s.saveUnlocked(p)
	})
}

// SetNovelName 设置作品书名，空值会被忽略。
func (s *ProgressStore) SetNovelName(name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil
	}
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			p = &domain.Progress{}
		}
		p.NovelName = name
		return s.saveUnlocked(p)
	})
}

// UpdatePhase 更新创作阶段。
func (s *ProgressStore) UpdatePhase(phase domain.Phase) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			p = &domain.Progress{}
		}
		if err := domain.ValidatePhaseTransition(p.Phase, phase); err != nil {
			return err
		}
		p.Phase = phase
		return s.saveUnlocked(p)
	})
}

// StartChapter 标记某章进入写作中状态。纯 IO，不做状态验证。
func (s *ProgressStore) StartChapter(chapter int) error {
	if chapter <= 0 {
		return fmt.Errorf("chapter must be > 0")
	}
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			p = &domain.Progress{}
		}
		p.Phase = domain.PhaseWriting
		if p.Flow != domain.FlowRewriting && p.Flow != domain.FlowPolishing {
			p.Flow = domain.FlowWriting
		}
		if p.CurrentChapter < chapter {
			p.CurrentChapter = chapter
		}
		p.InProgressChapter = chapter
		p.CompletedScenes = nil
		return s.saveUnlocked(p)
	})
}

// IsChapterCompleted 检查章节是否已提交完成。
func (s *ProgressStore) IsChapterCompleted(chapter int) bool {
	p, err := s.Load()
	if err != nil || p == nil {
		return false
	}
	return slices.Contains(p.CompletedChapters, chapter)
}

// MarkChapterComplete 标记章节完成，原子性更新进度。
func (s *ProgressStore) MarkChapterComplete(chapter, wordCount int, hookType, dominantStrand string) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return fmt.Errorf("progress not initialized, call Init first")
		}
		if p.ChapterWordCounts == nil {
			p.ChapterWordCounts = make(map[int]int)
		}
		if oldWC, ok := p.ChapterWordCounts[chapter]; ok {
			p.TotalWordCount -= oldWC
		}
		p.ChapterWordCounts[chapter] = wordCount
		p.TotalWordCount += wordCount
		if !slices.Contains(p.CompletedChapters, chapter) {
			p.CompletedChapters = append(p.CompletedChapters, chapter)
		}
		if chapter+1 > p.CurrentChapter {
			p.CurrentChapter = chapter + 1
		}
		p.InProgressChapter = 0
		p.CompletedScenes = nil
		if err := domain.ValidatePhaseTransition(p.Phase, domain.PhaseWriting); err != nil {
			return err
		}
		p.Phase = domain.PhaseWriting

		if dominantStrand != "" {
			for len(p.StrandHistory) < chapter-1 {
				p.StrandHistory = append(p.StrandHistory, "")
			}
			if len(p.StrandHistory) < chapter {
				p.StrandHistory = append(p.StrandHistory, dominantStrand)
			} else {
				p.StrandHistory[chapter-1] = dominantStrand
			}
		}
		if hookType != "" {
			for len(p.HookHistory) < chapter-1 {
				p.HookHistory = append(p.HookHistory, "")
			}
			if len(p.HookHistory) < chapter {
				p.HookHistory = append(p.HookHistory, hookType)
			} else {
				p.HookHistory[chapter-1] = hookType
			}
		}

		return s.saveUnlocked(p)
	})
}

// MarkComplete 标记全书创作完成，并清除重开返工标记（完结即不再处于返工态）。
func (s *ProgressStore) MarkComplete() error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			p = &domain.Progress{}
		}
		if err := domain.ValidatePhaseTransition(p.Phase, domain.PhaseComplete); err != nil {
			return err
		}
		p.Phase = domain.PhaseComplete
		p.ReopenedFromComplete = false
		return s.saveUnlocked(p)
	})
}

// Reopen 把已完结的书重新打开进入返工态：phase complete→writing + 目标章入队 + flow=rewriting，
// 在一次写锁内原子完成。这是 phaseOrder“只前进”约束的唯一豁免出口——故意不走
// ValidatePhaseTransition；回退的合法性收敛在本方法、且受 phase=complete 前置守卫保护，
// 避免误用导致状态机失控。改完队列后 commit_chapter 会自动重新收尾完结。
func (s *ProgressStore) Reopen(chapters []int, reason string) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return fmt.Errorf("progress 未初始化: %w", errs.ErrToolPrecondition)
		}
		if p.Phase != domain.PhaseComplete {
			return fmt.Errorf("reopen 仅适用于已完结的书（当前 phase=%s）: %w", p.Phase, errs.ErrToolPrecondition)
		}
		// 将 []int 转换为 []domain.PendingRewrite
		var rewrites []domain.PendingRewrite
		for _, ch := range chapters {
			rewrites = append(rewrites, domain.PendingRewrite{
				Chapter:  ch,
				Severity: "error", // reopen 时默认为 error 级别
				Reason:   reason,
			})
		}
		normalized, err := normalizePendingRewrites(rewrites, p.CompletedChapters)
		if err != nil {
			return err
		}
		sortPendingRewrites(normalized)
		p.Phase = domain.PhaseWriting // 唯一合法回退，受上面 complete 前置约束保护
		p.PendingRewrites = normalized
		p.RewriteReason = reason
		p.Flow = domain.FlowRewriting
		p.ReopenedFromComplete = true // 排空后按结构完整重新完结，见 commit_chapter drain 块
		return s.saveUnlocked(p)
	})
}

// ClearInProgress 清除进度中间状态。
func (s *ProgressStore) ClearInProgress() error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return nil
		}
		p.InProgressChapter = 0
		p.CompletedScenes = nil
		return s.saveUnlocked(p)
	})
}

// UpdateVolumeArc 更新当前卷弧位置。
func (s *ProgressStore) UpdateVolumeArc(volume, arc int) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return nil
		}
		p.CurrentVolume = volume
		p.CurrentArc = arc
		return s.saveUnlocked(p)
	})
}

// SetLayered 设置分层模式标志。
func (s *ProgressStore) SetLayered(layered bool) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return nil
		}
		p.Layered = layered
		return s.saveUnlocked(p)
	})
}

// SetFlow 更新当前流程状态。
func (s *ProgressStore) SetFlow(flow domain.FlowState) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return nil
		}
		if err := domain.ValidateFlowTransition(p.Flow, flow); err != nil {
			return err
		}
		p.Flow = flow
		return s.saveUnlocked(p)
	})
}

// SetPendingRewrites 设置待重写章节队列和原因。
// PendingRewrites 只允许包含已完成章节；未完成章节还没有终稿，不能进入重写/打磨队列。
// 队列按严重程度排序：critical > error > warning。
func (s *ProgressStore) SetPendingRewrites(chapters []domain.PendingRewrite, reason string) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return nil
		}
		normalized, err := normalizePendingRewrites(chapters, p.CompletedChapters)
		if err != nil {
			return err
		}
		sortPendingRewrites(normalized)
		p.PendingRewrites = normalized
		p.RewriteReason = reason
		return s.saveUnlocked(p)
	})
}

// ValidatePendingRewrites 校验章节列表是否可进入返工队列，不修改状态。
func (s *ProgressStore) ValidatePendingRewrites(chapters []domain.PendingRewrite) error {
	s.io.mu.RLock()
	defer s.io.mu.RUnlock()

	p, err := s.loadUnlocked()
	if err != nil {
		return err
	}
	if p == nil {
		_, err := normalizePendingRewrites(chapters, nil)
		return err
	}
	_, err = normalizePendingRewrites(chapters, p.CompletedChapters)
	return err
}

// CompleteRewrite 从待重写队列中移除已完成的章节，并标记需要立即审阅。
func (s *ProgressStore) CompleteRewrite(chapter int) error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return nil
		}
		var remaining []domain.PendingRewrite
		for _, pr := range p.PendingRewrites {
			if pr.Chapter != chapter {
				remaining = append(remaining, pr)
			}
		}
		p.PendingRewrites = remaining
		// 标记需要立即审阅
		p.ImmediateReviewChapters = append(p.ImmediateReviewChapters, chapter)
		if len(remaining) == 0 {
			if err := domain.ValidateFlowTransition(p.Flow, domain.FlowWriting); err != nil {
				return err
			}
			p.Flow = domain.FlowWriting
			p.RewriteReason = ""
		}
		return s.saveUnlocked(p)
	})
}

// PopImmediateReviewChapter 弹出一个需要立即审阅的章节。
func (s *ProgressStore) PopImmediateReviewChapter() (int, error) {
	var chapter int
	err := s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil || len(p.ImmediateReviewChapters) == 0 {
			return nil
		}
		chapter = p.ImmediateReviewChapters[0]
		p.ImmediateReviewChapters = p.ImmediateReviewChapters[1:]
		return s.saveUnlocked(p)
	})
	return chapter, err
}

// IncrementReviewRepairCycle 增加章节的审阅-修复循环次数。
func (s *ProgressStore) IncrementReviewRepairCycle(chapter int) (int, error) {
	var count int
	err := s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return nil
		}
		if p.ReviewRepairCycles == nil {
			p.ReviewRepairCycles = make(map[int]int)
		}
		p.ReviewRepairCycles[chapter]++
		count = p.ReviewRepairCycles[chapter]
		return s.saveUnlocked(p)
	})
	return count, err
}

// GetReviewRepairCycle 获取章节的审阅-修复循环次数。
func (s *ProgressStore) GetReviewRepairCycle(chapter int) int {
	p, err := s.Load()
	if err != nil || p == nil || p.ReviewRepairCycles == nil {
		return 0
	}
	return p.ReviewRepairCycles[chapter]
}

// ClearPendingRewrites 强制清空重写队列。
func (s *ProgressStore) ClearPendingRewrites() error {
	return s.io.WithWriteLock(func() error {
		p, err := s.loadUnlocked()
		if err != nil {
			return err
		}
		if p == nil {
			return nil
		}
		p.PendingRewrites = nil
		p.RewriteReason = ""
		if err := domain.ValidateFlowTransition(p.Flow, domain.FlowWriting); err != nil {
			return err
		}
		p.Flow = domain.FlowWriting
		return s.saveUnlocked(p)
	})
}

// ValidateChapterWork 校验当前章节是否允许被规划或提交。
// 打磨/重写流程下，只允许处理 PendingRewrites 中的章节。
func (s *ProgressStore) ValidateChapterWork(chapter int) error {
	p, err := s.Load()
	if err != nil {
		return err
	}
	if p == nil {
		return nil
	}
	if p.Flow != domain.FlowRewriting && p.Flow != domain.FlowPolishing {
		return nil
	}
	if _, err := normalizePendingRewrites(p.PendingRewrites, p.CompletedChapters); err != nil {
		return err
	}
	for _, pr := range p.PendingRewrites {
		if pr.Chapter == chapter {
			return nil
		}
	}

	verb := "重写"
	if p.Flow == domain.FlowPolishing {
		verb = "打磨"
	}
	chapters := make([]int, len(p.PendingRewrites))
	for i, pr := range p.PendingRewrites {
		chapters[i] = pr.Chapter
	}
	return fmt.Errorf("第 %d 章不在待%s队列中，当前队列：%v。请先处理队列内章节，再动新章节: %w", chapter, verb, chapters, errs.ErrToolConflict)
}

// sortPendingRewrites 按严重程度排序：critical > error > warning。
func sortPendingRewrites(rewrites []domain.PendingRewrite) {
	severityOrder := map[string]int{
		"critical": 0,
		"error":    1,
		"warning":  2,
	}
	slices.SortFunc(rewrites, func(a, b domain.PendingRewrite) int {
		sa, sb := severityOrder[a.Severity], severityOrder[b.Severity]
		if sa != sb {
			return sa - sb
		}
		return a.Chapter - b.Chapter
	})
}

func normalizePendingRewrites(chapters []domain.PendingRewrite, completed []int) ([]domain.PendingRewrite, error) {
	if len(chapters) == 0 {
		return nil, nil
	}
	completedSet := make(map[int]struct{}, len(completed))
	for _, ch := range completed {
		completedSet[ch] = struct{}{}
	}

	seen := make(map[int]struct{}, len(chapters))
	normalized := make([]domain.PendingRewrite, 0, len(chapters))
	var invalid []int
	for _, pr := range chapters {
		if pr.Chapter <= 0 {
			invalid = append(invalid, pr.Chapter)
			continue
		}
		if _, ok := completedSet[pr.Chapter]; !ok {
			invalid = append(invalid, pr.Chapter)
			continue
		}
		if _, ok := seen[pr.Chapter]; ok {
			continue
		}
		seen[pr.Chapter] = struct{}{}
		// 确保 severity 有默认值
		if pr.Severity == "" {
			pr.Severity = "warning"
		}
		normalized = append(normalized, pr)
	}
	if len(invalid) > 0 {
		return nil, fmt.Errorf("pending_rewrites 只能包含已完成章节，非法章节：%v，completed_chapters=%v: %w", invalid, completed, errs.ErrToolPrecondition)
	}
	return normalized, nil
}
