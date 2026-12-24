"use strict";
// ── aINovel GUI 类型定义 ──
Object.defineProperty(exports, "__esModule", { value: true });
exports.EVENT_SUMMARY_LABELS = exports.CATEGORY_COLORS = exports.AGENT_TASK_LABELS = exports.AGENT_COLORS = exports.AGENT_DISPLAY = exports.FLOW_LABELS = exports.STATUS_CONFIG = void 0;
exports.translateEventSummary = translateEventSummary;
// 状态标签配置
exports.STATUS_CONFIG = {
    READY: { icon: '○', label: '就绪', color: '#8a8175' },
    RUNNING: { icon: '', label: '运行中', color: '#b5d075' },
    REVIEW: { icon: '◆', label: '审阅', color: '#e09b5a' },
    REWRITE: { icon: '◆', label: '返工', color: '#e09b5a' },
    COMPLETE: { icon: '●', label: '完成', color: '#7ec488' },
    PAUSED: { icon: '⏸', label: '暂停', color: '#e5b449' },
    PAUSING: { icon: '⏸', label: '暂停中', color: '#e5b449' },
    ERROR: { icon: '✕', label: '错误', color: '#e07060' },
};
exports.FLOW_LABELS = {
    '': '-',
    writing: '写作',
    reviewing: '评审',
    rewriting: '重写',
    polishing: '打磨',
    steering: '干预',
};
exports.AGENT_DISPLAY = {
    architect: '架构师',
    architect_long: '长篇规划师',
    architect_short: '短篇规划师',
    coordinator: '协调器',
    writer: '写手',
    editor: '编辑',
};
exports.AGENT_COLORS = {
    architect: '#5fb8a3',
    architect_long: '#5fb8a3',
    architect_short: '#5fb8a3',
    coordinator: '#e5b449',
    writer: '#7ec5d8',
    editor: '#e09b5a',
};
exports.AGENT_TASK_LABELS = {
    foundation_plan: '基础规划',
    chapter_write: '章节写作',
    chapter_review: '章节评审',
    chapter_rewrite: '章节重写',
    chapter_polish: '章节打磨',
    arc_expand: '弧展开',
    volume_append: '下一卷规划',
    steer_apply: '处理干预',
    coordinator_decision: '协调推进',
};
exports.CATEGORY_COLORS = {
    DISPATCH: '#e5b449',
    DONE: '#7ec488',
    TOOL: '#7ec5d8',
    SYSTEM: '#e5b449',
    USER: '#5fb8a3',
    REVIEW: '#e09b5a',
    CHECK: '#7ec488',
    ERROR: '#e07060',
    AGENT: '#b8b09c',
    CONTEXT: '#a890d8',
    COMPACT: '#a890d8',
};
/** 事件摘要中英文 → 中文映射 */
exports.EVENT_SUMMARY_LABELS = {
    // 工具调用
    edit_chapter: '编辑章节',
    read_chapter: '读取章节',
    commit_chapter: '提交章节',
    check_consistency: '一致性检查',
    novel_context: '小说上下文',
    save_user_rules: '保存用户规则',
    save_foundation: '保存基础设定',
    draft_chapter: '撰写章节',
    plan_chapter: '规划章节',
    save_review: '保存评审',
    save_arc_summary: '保存弧摘要',
    save_volume_summary: '保存卷摘要',
    reopen_book: '重新打开作品',
    premise: '故事前提',
    characters: '角色设定',
    world_rules: '世界规则',
    layered_outline: '分层大纲',
    foreshadow: '伏笔规划',
    relationships: '关系规划',
    load_user_rules: '加载用户规则',
    update_outline: '更新大纲',
    update_characters: '更新角色',
    update_timeline: '更新时间线',
    update_compass: '更新指南针',
    get_premise: '读取前提',
    get_outline: '读取大纲',
    get_characters: '读取角色',
    get_chapter: '读取章节',
    list_chapters: '章节列表',
    search_memory: '搜索记忆',
    // 策略
    tool_result_microcompact: '工具结果微压缩',
    tool_result_truncate: '工具结果截断',
    context_compact: '上下文压缩',
    // Agent
    architect_long: '长篇规划师',
    architect_short: '短篇规划师',
    subagent: '子代理',
    writer: '写手',
    editor: '编辑',
    architect: '架构师',
    coordinator: '协调器',
    // 其他
    '恢复创作': '恢复创作',
    '写作': '写作',
    '评审': '评审',
    '重写': '重写',
};
/** 翻译事件摘要中的英文关键词为中文 */
function translateEventSummary(summary) {
    let translated = summary;
    for (const [en, zh] of Object.entries(exports.EVENT_SUMMARY_LABELS)) {
        if (translated.includes(en)) {
            translated = translated.replace(new RegExp(en, 'g'), zh);
        }
    }
    return translated;
}
//# sourceMappingURL=index.js.map