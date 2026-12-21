package tools

import (
	"encoding/json"
	"fmt"
	"strings"
	"unicode/utf8"
)

// decodeFoundationJSON 在保留目标类型校验的前提下，修复模型生成 JSON 中
// 可唯一判定的格式偏差。任何无法确定语义的内容仍然返回原始类型错误。
func decodeFoundationJSON(typeName, content string, out any) (bool, error) {
	initialErr := json.Unmarshal([]byte(content), out)
	if initialErr == nil {
		return false, nil
	}

	repaired, changed := repairFoundationJSON(content)
	if changed {
		repairedErr := json.Unmarshal([]byte(repaired), out)
		if repairedErr == nil {
			return true, nil
		}
		return false, foundationJSONDecodeError(typeName, repaired, repairedErr)
	}
	return false, foundationJSONDecodeError(typeName, content, initialErr)
}

func foundationJSONDecodeError(typeName, content string, err error) error {
	hint := `常见原因：字符串值中的双引号未转义为 \", 换行未转义为 \n, 或对象字段间漏了逗号。系统已尝试修复可唯一判定的引号和逗号；仍失败时请整段重新生成。`
	if se, ok := err.(*json.SyntaxError); ok {
		byteOffset := int(se.Offset) - 1
		line, col := offsetToLineCol(content, byteOffset)
		return fmt.Errorf("parse %s JSON (line %d col %d): %w — %s", typeName, line, col, err, hint)
	}
	return fmt.Errorf("parse %s JSON: %w — %s", typeName, err, hint)
}

func repairFoundationJSON(content string) (string, bool) {
	candidate := content
	changed := false

	for i := 0; i < 64 && !json.Valid([]byte(candidate)); i++ {
		next, ok := repairFoundationJSONSyntax(candidate)
		if !ok {
			break
		}
		candidate = next
		changed = true
	}
	return candidate, changed
}

func looksLikeFoundationObjectKey(content string, start int) bool {
	if start >= len(content) || content[start] != '"' {
		return false
	}
	escaped := false
	for i := start + 1; i < len(content); i++ {
		switch {
		case escaped:
			escaped = false
		case content[i] == '\\':
			escaped = true
		case content[i] == '"':
			next := nextNonWhitespace(content, i+1)
			return next < len(content) && content[next] == ':'
		}
	}
	return false
}

func repairFoundationJSONSyntax(content string) (string, bool) {
	var raw json.RawMessage
	err := json.Unmarshal([]byte(content), &raw)
	se, ok := err.(*json.SyntaxError)
	if !ok {
		return "", false
	}

	offset := int(se.Offset) - 1
	if offset < 0 || offset >= len(content) {
		return "", false
	}
	message := se.Error()
	previous := previousNonWhitespace(content, offset-1)

	if strings.Contains(message, "in string literal") {
		if escaped, ok := escapeFoundationJSONStringControl(content[offset]); ok {
			return content[:offset] + escaped + content[offset+1:], true
		}
	}

	if (content[offset] == '}' || content[offset] == ']') && previous >= 0 && content[previous] == ',' {
		return content[:previous] + content[previous+1:], true
	}

	afterObjectValue := strings.Contains(message, "after object key:value pair")
	afterArrayValue := strings.Contains(message, "after array element")
	if afterObjectValue {
		if content[offset] == '"' && looksLikeFoundationObjectKey(content, offset) {
			return content[:offset] + "," + content[offset:], true
		}
		if previous >= 0 && content[previous] == '"' && !isJSONStringQuoteEscaped(content, previous) {
			return content[:previous] + `\` + content[previous:], true
		}
	}
	if afterArrayValue {
		if canStartFoundationJSONValue(content[offset]) {
			return content[:offset] + "," + content[offset:], true
		}
		if previous >= 0 && content[previous] == '"' && !isJSONStringQuoteEscaped(content, previous) {
			return content[:previous] + `\` + content[previous:], true
		}
	}
	return "", false
}

func escapeFoundationJSONStringControl(ch byte) (string, bool) {
	switch ch {
	case '\b':
		return `\b`, true
	case '\f':
		return `\f`, true
	case '\n':
		return `\n`, true
	case '\r':
		return `\r`, true
	case '\t':
		return `\t`, true
	default:
		return "", false
	}
}

func isJSONStringQuoteEscaped(content string, quote int) bool {
	backslashes := 0
	for i := quote - 1; i >= 0 && content[i] == '\\'; i-- {
		backslashes++
	}
	return backslashes%2 == 1
}

func canStartFoundationJSONValue(ch byte) bool {
	switch ch {
	case '"', '{', '[', 't', 'f', 'n', '-':
		return true
	default:
		return ch >= '0' && ch <= '9'
	}
}

func nextNonWhitespace(content string, start int) int {
	for start < len(content) && isJSONWhitespace(content[start]) {
		start++
	}
	return start
}

func previousNonWhitespace(content string, start int) int {
	for start >= 0 && isJSONWhitespace(content[start]) {
		start--
	}
	return start
}

func isJSONWhitespace(ch byte) bool {
	return ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t'
}

func offsetToLineCol(s string, offset int) (int, int) {
	if offset < 0 {
		offset = 0
	}
	if offset > len(s) {
		offset = len(s)
	}

	line, col := 1, 1
	for i := 0; i < offset; {
		r, size := utf8.DecodeRuneInString(s[i:])
		if size == 0 {
			break
		}
		i += size
		if r == '\n' {
			line++
			col = 1
		} else {
			col++
		}
	}
	return line, col
}
