package tools

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/crazytreeChen/ainovel-engine/internal/domain"
	"github.com/crazytreeChen/ainovel-engine/internal/store"
)

func TestSaveFoundationPersistsPlanningForeshadowAndRelationships(t *testing.T) {
	dir := t.TempDir()
	st := store.NewStore(dir)
	if err := st.Init(); err != nil {
		t.Fatalf("Init: %v", err)
	}
	if err := st.Progress.Init("test", 0); err != nil {
		t.Fatalf("Init progress: %v", err)
	}
	tool := NewSaveFoundationTool(st)

	foreshadowArgs, _ := json.Marshal(map[string]any{
		"type": "foreshadow",
		"content": []map[string]any{{
			"id": "f-1", "description": "神秘徽章", "planted_at": "1", "status": "planted", "resolved_at": "0",
		}},
	})
	if _, err := tool.Execute(context.Background(), foreshadowArgs); err != nil {
		t.Fatalf("save foreshadow: %v", err)
	}
	relationshipArgs, _ := json.Marshal(map[string]any{
		"type": "relationships",
		"content": []map[string]any{{
			"character_a": "甲", "character_b": "乙", "relation": "互相戒备", "chapter": "1",
		}},
	})
	if _, err := tool.Execute(context.Background(), relationshipArgs); err != nil {
		t.Fatalf("save relationships: %v", err)
	}

	foreshadow, err := st.World.LoadForeshadowLedger()
	if err != nil || len(foreshadow) != 1 || foreshadow[0].ID != "f-1" {
		t.Fatalf("foreshadow not persisted: len=%d err=%v", len(foreshadow), err)
	}
	relationships, err := st.World.LoadRelationships()
	if err != nil || len(relationships) != 1 || relationships[0].Relation != "互相戒备" {
		t.Fatalf("relationships not persisted: len=%d err=%v", len(relationships), err)
	}
}

func TestPlanningFoundationAllowsEmptyLedgers(t *testing.T) {
	st := store.NewStore(t.TempDir())
	if err := st.Init(); err != nil {
		t.Fatalf("Init: %v", err)
	}
	if err := st.Progress.Init("test", 0); err != nil {
		t.Fatalf("Init progress: %v", err)
	}
	_ = st.Outline.SavePremise("# 测试")
	_ = st.Outline.SaveOutline([]domain.OutlineEntry{{Chapter: 1, Title: "开篇", CoreEvent: "主角启程"}})
	_ = st.Characters.Save([]domain.Character{{Name: "主角", Role: "主角"}})
	_ = st.World.SaveWorldRules([]domain.WorldRule{{Category: "rule", Rule: "test"}})
	_ = st.Progress.UpdatePhase(domain.PhaseOutline)
	_ = st.Progress.UpdatePhase(domain.PhaseWriting)

	missing := st.FoundationMissing()
	if !containsString(missing, "foreshadow") || !containsString(missing, "relationships") {
		t.Fatalf("expected planning ledgers to be required, got %v", missing)
	}

	tool := NewSaveFoundationTool(st)
	for _, kind := range []string{"foreshadow", "relationships"} {
		args, _ := json.Marshal(map[string]any{"type": kind, "content": []any{}})
		if _, err := tool.Execute(context.Background(), args); err != nil {
			t.Fatalf("save empty %s: %v", kind, err)
		}
	}
	if missing = st.FoundationMissing(); len(missing) != 0 {
		t.Fatalf("empty ledgers should complete planning, missing %v", missing)
	}
}

func TestPlanningNumbersRejectNonNumericText(t *testing.T) {
	var entry domain.ForeshadowEntry
	err := json.Unmarshal([]byte(`{"id":"f-1","description":"神秘徽章","planted_at":"第三卷","status":"planted"}`), &entry)
	if err == nil {
		t.Fatal("expected non-numeric planted_at to fail")
	}
}

func containsString(values []string, target string) bool {
	for _, value := range values {
		if value == target {
			return true
		}
	}
	return false
}
