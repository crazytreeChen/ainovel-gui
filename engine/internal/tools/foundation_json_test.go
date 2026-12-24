package tools

import (
	"strings"
	"testing"

	"github.com/crazytreeChen/ainovel-engine/internal/domain"
)

func TestDecodeFoundationJSONRepairsLongCharacterList(t *testing.T) {
	const entry = `{"name":"陆沉","description":"档案标为"已故"，本人仍在。","arc":"保留\"原文\"","traits":["冷静","执着"]}`
	content := "[" + strings.Repeat(entry+",\n", 39) + entry + "]"
	var chars []domain.Character
	repaired, err := decodeFoundationJSON("characters", content, &chars)
	if err != nil || !repaired || len(chars) != 40 {
		t.Fatalf("decode characters: repaired=%v count=%d err=%v", repaired, len(chars), err)
	}
	for i, char := range chars {
		if char.Description != `档案标为"已故"，本人仍在。` || char.Arc != `保留"原文"` ||
			len(char.Traits) != 2 || char.Traits[1] != "执着" {
			t.Fatalf("unexpected character %d: %+v", i, char)
		}
	}
}

func TestDecodeFoundationJSONKeepsCharacterTypeChecks(t *testing.T) {
	var chars []domain.Character
	_, err := decodeFoundationJSON("characters", `[{"description":"状态"已故"","traits":123}]`, &chars)
	if err == nil || !strings.Contains(err.Error(), "traits") {
		t.Fatalf("expected traits type error, got %v", err)
	}
}

func TestDecodeFoundationJSONRepairsUnescapedQuotesAroundMultibyteText(t *testing.T) {
	malformed := `[
  {
    "category": "死亡与销账",
    "rule": "人死之后，他的"账"不随之消失：海会收走这个人的名字。",
    "boundary": "死亡不可逆"
  }
]`

	var rules []domain.WorldRule
	repaired, err := decodeFoundationJSON("world_rules", malformed, &rules)
	if err != nil {
		t.Fatalf("decode world_rules: %v", err)
	}
	if !repaired {
		t.Fatal("expected json_repaired=true for unescaped quotes")
	}
	if len(rules) != 1 {
		t.Fatalf("expected one rule, got %d", len(rules))
	}
	want := `人死之后，他的"账"不随之消失：海会收走这个人的名字。`
	if rules[0].Rule != want {
		t.Fatalf("unexpected rule text: %q", rules[0].Rule)
	}
}
