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
		byteOffset := normalizeFoundationJSONOffset(content, int(se.Offset)-1)
		line, col := offsetToLineCol(content, byteOffset)
		return fmt.Errorf("parse %s JSON (line %d col %d): %w — %s", typeName, line, col, err, hint)
	}
	return fmt.Errorf("parse %s JSON: %w — %s", typeName, err, hint)
}

// normalizeFoundationJSONOffset 将 SyntaxError.Offset 归一到错误所在 UTF-8 字符的起始字节。
// Go 的 JSON 错误偏移在多字节字符上可能指向该字符的最后一个字节，
// 直接拿 offset-1 取相邻字符会落在字符中间，使引号/缺逗号修复判断失效。
func normalizeFoundationJSONOffset(content string, offset int) int {
	if offset < 0 {
		return 0
	}
	if offset >= len(content) {
		return len(content)
	}
	for offset > 0 && !utf8.RuneStart(content[offset]) {
		offset--
	}
	return offset
}

func repairFoundationJSON(content string) (string, bool) {
	if json.Valid([]byte(content)) {
		return content, false
	}
	candidate, changed := escapeFoundationTextQuotes(content)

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

// 长角色表里可能有数十对引号。一次扫描处理对象文本值中的引号，
// 避免每个引号都消耗一次整段重解析；字段名和数组元素仍交给原解析器。
func escapeFoundationTextQuotes(content string) (string, bool) {
	var out strings.Builder
	start := 0
	inString, objectValue := false, false
	for i := 0; i < len(content); i++ {
		if content[i] != '"' || isJSONStringQuoteEscaped(content, i) {
			continue
		}
		if !inString {
			prev := previousNonWhitespace(content, i-1)
			objectValue = prev >= 0 && content[prev] == ':'
			inString = true
			continue
		}
		if objectValue {
			next := nextNonWhitespace(content, i+1)
			if next < len(content) && (content[next] >= utf8.RuneSelf ||
				(content[next] == '"' && !looksLikeFoundationObjectKey(content, next))) {
				out.WriteString(content[start:i])
				out.WriteByte('\\')
				start = i
				continue
			}
		}
		inString = false
	}
	if start == 0 {
		return content, false
	}
	out.WriteString(content[start:])
	return out.String(), true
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

	offset := normalizeFoundationJSONOffset(content, int(se.Offset)-1)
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
