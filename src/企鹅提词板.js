// Copyright (C) 2026 Civinar-Riley

/**
 * 企鹅提词板
 *
 * 酒馆助手（JS-Slash-Runner）脚本。
 * 悬浮面板管理「标题 / 描述 / 注入内容」条目，点击条目把注入内容送进酒馆输入框，
 * 并把光标停在注入内容里 `|` 标记处（`\|` 表示一个字面竖线）。
 *
 * 双池存储：
 *   - 本卡池 → 角色卡变量，随角色卡导出（分享角色卡时条目自动带上）
 *   - 通用池 → 全局变量，随用户存档
 *   设置单独存全局变量（全局偏好，不分池）
 *
 * 入口：酒馆助手脚本按钮「企鹅提词板」+ 可拖动悬浮球（可在设置里关闭）
 *       + 可选快捷键（默认 Alt+P，设置里可改/关）
 *
 * v1.4.0 新增：自动备份到酒馆 files（需酒馆助手 4.12+，缺失时降级）、
 * 置顶/最近/频率排序、分组筛选、{{char}}/{{user}} 占位符展开、删除撤销、
 * 可选的 AI 辅助 NPC 提取（默认关）。
 *
 * 版本要求：SillyTavern 1.18+ / 酒馆助手 4.x+
 */
(() => {
  'use strict';

  /* ==================== 常量 ==================== */

  const SCRIPT_VERSION = '1.4.1';
  const BUTTON_NAME = '企鹅提词板';
  const STORE_KEY = '企鹅提词板';
  // 以前用过的键名，按从新到旧排：读到旧键下的数据就沿用，保存成功后再清掉那个旧键
  const LEGACY_STORE_KEYS = ['角色提词器', '角色名注入'];
  // v1.0.0 用的元素 id 前缀是 rni-，卸载时一并清掉，避免新旧版本同时启用留下残骸
  const LEGACY_ID_PREFIX = 'rni-';
  const CURSOR_MARK = '|';
  const MIN_TAVERN = '1.18.0';
  const MIN_HELPER = '4.0.0';

  const PANEL_ID = 'rpt-panel';
  const STYLE_ID = 'rpt-style';
  const BALL_ID = 'rpt-ball';
  const MODAL_ID = 'rpt-modal';
  const ENTRY_ID = 'rpt-entry';
  const INSTANCE_KEY = '__RPT_ACTIVE_TOKEN__';

  const TOKEN = `t${Date.now()}${Math.random().toString(36).slice(2, 9)}`;
  const TAG = '[企鹅提词板]';

  /* ==================== 环境 ==================== */

  const host = window.parent && window.parent !== window ? window.parent : window;
  const doc = host.document;

  /* ==================== 酒馆助手 API 探测 ==================== */
  // 铁律：不要假设任何全局函数一定存在

  const G = (name) => {
    try {
      if (typeof globalThis[name] === 'function') return globalThis[name].bind(globalThis);
    } catch (e) { /* ignore */ }
    try {
      const th = host.TavernHelper;
      if (th && typeof th[name] === 'function') return th[name].bind(th);
    } catch (e) { /* ignore */ }
    return null;
  };

  /**
   * 只在本脚本 iframe 内查找的接口探测。
   * eventOn / getButtonEvent / appendInexistentScriptButtons 等按官方文档标记为
   * 🚫TavernHelper（只能在脚本内使用），不能从宿主页面的 TavernHelper 上取——
   * 那样会"注册成功"但按钮点不动，还不如老实走降级入口。
   */
  const GScript = (name) => {
    try {
      if (typeof globalThis[name] === 'function') return globalThis[name].bind(globalThis);
    } catch (e) { /* ignore */ }
    return null;
  };

  /* ==================== 纯函数（可测试，见 test/test-parser.js） ==================== */
  /* __TEST_SLICE_START__ */

  /** 版本号比较：a > b 返回 1，a < b 返回 -1，相等返回 0 */
  function compareVersion(a, b) {
    const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const x = pa[i] || 0;
      const y = pb[i] || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  /**
   * 解析注入内容里的光标标记。
   * 第一个未被转义的 `|` 是光标落点，会被移除；`\|` 表示一个字面竖线。
   * 没有标记时，光标落在文本末尾。
   * @returns {{text: string, cursor: number}}
   */
  function parseContent(text) {
    const src = String(text == null ? '' : text);
    let out = '';
    let cursor = -1;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      const next = src[i + 1];
      // 反斜杠转义：`\\` → `\`，`\|` → `|`。两个都要支持——
      // 只转义竖线的话，"C:\|"这种内容（反斜杠紧跟光标标记）会被解析成
      // "C:\" + 字面竖线，光标标记被吞掉。
      if (ch === '\\' && (next === '|' || next === '\\')) {
        out += next;
        i++;
        continue;
      }
      if (ch === '|' && cursor < 0) {
        cursor = out.length;
        continue;
      }
      out += ch;
    }
    if (cursor < 0) cursor = out.length;
    return { text: out, cursor };
  }

  /**
   * 按注入模式拼出输入框的新值，并算出光标落点。
   * @param {string} oldValue 输入框当前值
   * @param {number} selStart 当前选区起点
   * @param {number} selEnd 当前选区终点
   * @param {string} injectText 要注入的文本（已去掉光标标记）
   * @param {number} injectCursor 光标在 injectText 里的下标
   * @param {'append'|'replace'|'cursor'} mode
   * @param {string} [separator] 追加模式下与已有内容的分隔符（默认换行）
   * @returns {{value: string, cursor: number}}
   */
  function buildInjectedValue(oldValue, selStart, selEnd, injectText, injectCursor, mode, separator) {
    const old = String(oldValue == null ? '' : oldValue);
    const text = String(injectText == null ? '' : injectText);
    let next;
    let base;

    if (mode === 'replace') {
      next = text;
      base = 0;
    } else if (mode === 'cursor') {
      const s = clamp(selStart == null ? old.length : selStart, 0, old.length);
      const e = clamp(selEnd == null ? s : selEnd, s, old.length);
      next = old.slice(0, s) + text + old.slice(e);
      base = s;
    } else {
      // append：输入框空则直接填，非空则清理末尾空白后用分隔符接上
      if (!old) {
        next = text;
        base = 0;
      } else {
        const trimmed = old.replace(/\s+$/, '');
        const sep = trimmed ? (typeof separator === 'string' ? separator : '\n') : '';
        next = trimmed + sep + text;
        base = trimmed.length + sep.length;
      }
    }

    let cursor = base + (Number.isFinite(injectCursor) ? injectCursor : text.length);
    if (cursor < 0) cursor = 0;
    if (cursor > next.length) cursor = next.length;
    return { value: next, cursor };
  }

  /** 新建条目时的默认注入内容（标题里的竖线要转义，否则会被当成光标标记） */
  function defaultContent(title) {
    // 反斜杠和竖线都要转义，否则标题里的这些字符会被 parseContent 当成转义序列
    const safe = String(title == null ? '' : title)
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|');
    return `${safe}：“${CURSOR_MARK}”`;
  }

  /** 生成条目 id */
  function newId() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch (e) { /* ignore */ }
    return `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }

  /** 把任意来源的数据规整成合法条目 */
  function normalizeEntry(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const now = Date.now();
    return {
      id: typeof r.id === 'string' && r.id ? r.id : newId(),
      title: typeof r.title === 'string' ? r.title : '',
      desc: typeof r.desc === 'string' ? r.desc : '',
      content: typeof r.content === 'string' ? r.content : '',
      // 脏数据兜底：负数/小数次数、未来到离谱的时间戳都会让排序失真，一律夹回合理范围
      useCount: Number.isFinite(r.useCount) ? Math.max(0, Math.floor(r.useCount)) : 0,
      lastUsedAt: Number.isFinite(r.lastUsedAt) && r.lastUsedAt > 0 && r.lastUsedAt <= now + 86400000
        ? r.lastUsedAt : 0,
      // v1.4.0 新增字段，旧数据缺省为未置顶 / 未分组；分组名截到 30 字防 chips 撑爆面板
      pinned: r.pinned === true,
      group: typeof r.group === 'string' ? r.group.trim().slice(0, 30) : '',
      createdAt: Number.isFinite(r.createdAt) ? r.createdAt : now,
      updatedAt: Number.isFinite(r.updatedAt) ? r.updatedAt : now,
      source: r.source && typeof r.source === 'object' ? r.source : null,
    };
  }

  /** 按关键词过滤条目（标题 + 描述 + 分组，忽略大小写） */
  function filterEntries(entries, keyword) {
    const kw = String(keyword == null ? '' : keyword).trim().toLowerCase();
    const list = Array.isArray(entries) ? entries : [];
    if (!kw) return list.slice();
    return list.filter((e) => {
      const t = String(e && e.title ? e.title : '').toLowerCase();
      const d = String(e && e.desc ? e.desc : '').toLowerCase();
      const g = String(e && e.group ? e.group : '').toLowerCase();
      return t.includes(kw) || d.includes(kw) || g.includes(kw);
    });
  }

  /**
   * 条目排序：置顶永远在前；其余按模式排。
   * mode: 'created' 添加顺序（原序）| 'recent' 最近使用 | 'frequent' 最常用。
   * 同键时保持原序（稳定排序），不打乱用户已经习惯的位置。
   */
  function sortEntries(entries, mode) {
    const list = (Array.isArray(entries) ? entries : []).map((e, i) => ({ e, i }));
    list.sort((a, b) => {
      const pa = a.e && a.e.pinned ? 0 : 1;
      const pb = b.e && b.e.pinned ? 0 : 1;
      if (pa !== pb) return pa - pb;
      if (mode === 'recent') {
        const d = ((b.e && b.e.lastUsedAt) || 0) - ((a.e && a.e.lastUsedAt) || 0);
        if (d) return d;
      } else if (mode === 'frequent') {
        const d = ((b.e && b.e.useCount) || 0) - ((a.e && a.e.useCount) || 0);
        if (d) return d;
        const d2 = ((b.e && b.e.lastUsedAt) || 0) - ((a.e && a.e.lastUsedAt) || 0);
        if (d2) return d2;
      }
      return a.i - b.i;
    });
    return list.map((x) => x.e);
  }

  /** 池子里出现过的分组名（去重、按拼音序），未分组不算一个分组 */
  function entryGroups(entries) {
    const seen = new Set();
    for (const e of Array.isArray(entries) ? entries : []) {
      const g = e && typeof e.group === 'string' ? e.group.trim() : '';
      if (g) seen.add(g);
    }
    return [...seen].sort((a, b) => a.localeCompare(b, 'zh'));
  }

  /**
   * 按分组筛选。groupFilter: null=全部，''=未分组，其余=指定分组名。
   */
  function filterByGroup(entries, groupFilter) {
    const list = Array.isArray(entries) ? entries : [];
    if (groupFilter == null) return list.slice();
    return list.filter((e) => {
      const g = e && typeof e.group === 'string' ? e.group.trim() : '';
      return g === groupFilter;
    });
  }

  /**
   * 展开注入内容里的 {{char}} / {{user}} 占位符，并修正光标落点。
   * names 里取不到（空/null）的占位符原样保留，并记进 missing 供调用方记日志。
   * 光标落在占位符内部时，展开后停在替换文本末尾。
   * @returns {{text: string, cursor: number, missing: string[]}}
   */
  function expandPlaceholders(text, cursor, names) {
    const src = String(text == null ? '' : text);
    const map = names || {};
    const missing = [];
    // 先切成「字面段 / 占位符段」再拼：光标位置只跟原坐标比，
    // 避免多个占位符时前一个的展开位移污染后一个的判断（v1.4.0 的 bug）
    const segs = [];
    const re = /\{\{\s*(char|user)\s*\}\}/gi;
    let last = 0;
    let m;
    while ((m = re.exec(src))) {
      if (m.index > last) segs.push({ start: last, end: m.index, text: src.slice(last, m.index), rep: false });
      const key = m[1].toLowerCase();
      const value = typeof map[key] === 'string' && map[key] ? map[key] : null;
      if (value == null && !missing.includes(key)) missing.push(key);
      segs.push({
        start: m.index,
        end: m.index + m[0].length,
        text: value == null ? m[0] : value,
        rep: value != null,
      });
      last = m.index + m[0].length;
    }
    if (last < src.length) segs.push({ start: last, end: src.length, text: src.slice(last), rep: false });

    const srcCursor = Number.isFinite(cursor) ? Math.min(Math.max(cursor, 0), src.length) : src.length;
    let out = '';
    let cur = null;
    for (const seg of segs) {
      if (cur == null && srcCursor >= seg.start && srcCursor <= seg.end) {
        if (seg.rep && srcCursor > seg.start) cur = out.length + seg.text.length;
        else cur = out.length + (seg.rep ? 0 : srcCursor - seg.start);
      }
      out += seg.text;
    }
    if (cur == null) cur = out.length;
    return { text: out, cursor: cur, missing };
  }

  /** 截断字符串但不切坏代理对（emoji 被切一半会变成乱码发给模型） */
  function sliceSafe(str, max) {
    const s = String(str == null ? '' : str);
    if (s.length <= max) return s;
    let end = max;
    const code = s.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    return s.slice(0, end);
  }

  /**
   * 解析 AI 辅助提取返回的名字列表。
   * 模型被要求只返回 JSON 字符串数组，但实际可能带代码围栏或解释文字，
   * 这里宽容提取：先找第一个 [...] 段尝试 JSON.parse，失败再退回逐行拆分。
   * 结果统一过人名判定与去重，最多 50 个。
   */
  function parseAiNpcNames(text) {
    const src = String(text == null ? '' : text);
    let items = null;
    // 逐个尝试每个 [...] 段（非贪婪）：解释文字里再出现方括号时，
    // 贪婪匹配会把整段吞掉导致解析失败、名字全丢（v1.4.0 的 bug）
    const bracketRe = /\[[\s\S]*?\]/g;
    let bracket;
    while (!items && (bracket = bracketRe.exec(src))) {
      try {
        // 容忍尾随逗号 ["徐渭",]
        const parsed = JSON.parse(bracket[0].replace(/,\s*\]$/, ']'));
        if (Array.isArray(parsed) && parsed.length) items = parsed;
      } catch (e) { /* 试下一个方括号段 */ }
    }
    if (!items) {
      items = src.split(/[\n,，、;；]+/)
        .map((s) => s.replace(/^[\s\-*•\d.、)）"“”'‘’「」【】]+|[\s"“”'‘’「」【】]+$/g, '').trim())
        .filter(Boolean);
    }
    const out = [];
    const seen = new Set();
    for (let raw of items) {
      // 模型可能返回对象数组 [{"name":"徐渭"}]，取 name/title 字段
      if (raw && typeof raw === 'object') raw = raw.name || raw.title || '';
      if (typeof raw !== 'string') continue;
      const name = normalizeNpcName(raw);
      if (!name || seen.has(name)) continue;
      if (!isLikelyPersonName(name, true)) continue;
      seen.add(name);
      out.push(name);
      if (out.length >= 50) break;
    }
    return out;
  }

  /** 快捷键设置值与键盘事件是否匹配（组合键精确匹配，避免误触） */
  function matchHotkey(event, setting) {
    if (!event || !setting || setting === 'off') return false;
    if (event.repeat) return false;   // 按住不放的连发不算多次按键，免得面板开开关关闪烁
    const key = String(event.key == null ? '' : event.key).toLowerCase();
    const alt = !!event.altKey;
    const ctrl = !!event.ctrlKey;
    const shift = !!event.shiftKey;
    const meta = !!event.metaKey;
    if (meta) return false;
    if (setting === 'alt+p') return key === 'p' && alt && !ctrl && !shift;
    if (setting === 'ctrl+shift+p') return key === 'p' && ctrl && shift && !alt;
    if (setting === 'ctrl+.') return key === '.' && ctrl && !alt && !shift;
    return false;
  }

  /** 字符串 → UTF-8 base64（uploadTavernFile 要 base64，中文必须先按 UTF-8 编码） */
  function utf8ToBase64(str) {
    const bytes = [];
    const s = String(str == null ? '' : str);
    for (let i = 0; i < s.length; i++) {
      let code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00);
          i++;
        } else {
          code = 0xfffd;   // 落单代理：按 U+FFFD 编码，不能写出非法 UTF-8
        }
      } else if (code >= 0xd800 && code <= 0xdfff) {
        code = 0xfffd;
      }
      if (code < 0x80) bytes.push(code);
      else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      out += CHARS[b0 >> 2];
      out += CHARS[((b0 & 3) << 4) | ((b1 || 0) >> 4)];
      out += b1 === undefined ? '=' : CHARS[((b1 & 15) << 2) | ((b2 || 0) >> 6)];
      out += b2 === undefined ? '=' : CHARS[b2 & 63];
    }
    return out;
  }

  /**
   * 拼自动备份的 JSON 内容。global/card 是条目数组（与导出格式兼容，
   * 备份文件也能走「导入条目」手动导入）；另带设置与世界书导入记录，
   * 恢复时整池替换用得上。card 为 null 表示备份时没有打开角色卡。
   */
  function buildBackupPayload(input) {
    const o = input || {};
    return {
      __企鹅提词板__: true,
      __企鹅提词板备份__: true,
      version: 1,
      scriptVersion: String(o.scriptVersion || ''),
      source: 'auto-backup',
      backedUpAt: o.backedUpAt || new Date().toISOString(),
      cardName: typeof o.cardName === 'string' ? o.cardName : '',
      global: Array.isArray(o.globalEntries) ? o.globalEntries : [],
      card: Array.isArray(o.cardEntries) ? o.cardEntries : null,
      importedWorldbookEntries: {
        global: (o.globalImported && typeof o.globalImported === 'object') ? o.globalImported : {},
        card: (o.cardImported && typeof o.cardImported === 'object') ? o.cardImported : {},
      },
      settings: (o.settings && typeof o.settings === 'object') ? o.settings : null,
    };
  }

  /** 校验并规整一份备份 JSON；不是提词板备份就返回 null */
  function parseBackupPayload(data) {
    const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
    if (!isPlainObject(data)) return null;
    if (!data.__企鹅提词板备份__ && !data.__企鹅提词板__) return null;
    if (!Array.isArray(data.global) && !Array.isArray(data.card)) return null;
    // importedWorldbookEntries 缺失/类型不对时返回 null 表示「别动现有记录」：
    // 普通导出 JSON 没有这个字段，恢复时若当成空对象会把世界书导入记录清掉
    const imported = isPlainObject(data.importedWorldbookEntries)
      ? {
        global: isPlainObject(data.importedWorldbookEntries.global)
          ? data.importedWorldbookEntries.global : null,
        card: isPlainObject(data.importedWorldbookEntries.card)
          ? data.importedWorldbookEntries.card : null,
      }
      : null;
    return {
      backedUpAt: typeof data.backedUpAt === 'string' ? data.backedUpAt : '',
      cardName: typeof data.cardName === 'string' ? data.cardName : '',
      global: Array.isArray(data.global) ? data.global.map(normalizeEntry) : null,
      card: Array.isArray(data.card) ? data.card.map(normalizeEntry) : null,
      importedWorldbookEntries: imported,
      settings: isPlainObject(data.settings) ? data.settings : null,
    };
  }

  /** 在已有标题集合里生成一个不重名的标题（重名则追加 2、3、4…） */
  function uniqueTitle(base, existingTitles) {
    const name = String(base == null ? '' : base).trim() || '未命名';
    const used = new Set((existingTitles || []).map((t) => String(t)));
    if (!used.has(name)) return name;
    let i = 2;
    while (used.has(`${name} ${i}`)) i++;
    return `${name} ${i}`;
  }

  /**
   * 从世界书条目里筛出可导入的候选。
   * 已导入过的按名字跳过；keyword 同时匹配条目名与内容摘要。
   */
  function worldbookCandidates(wbEntries, importedNames, keyword) {
    const imported = new Set((importedNames || []).map((n) => String(n)));
    const kw = String(keyword == null ? '' : keyword).trim().toLowerCase();
    const out = [];
    for (const e of Array.isArray(wbEntries) ? wbEntries : []) {
      if (!e) continue;
      const name = String(e.name == null ? '' : e.name).trim();
      if (!name || imported.has(name)) continue;
      const preview = String(e.content == null ? '' : e.content).replace(/\s+/g, ' ').trim().slice(0, 60);
      if (kw && !name.toLowerCase().includes(kw) && !preview.toLowerCase().includes(kw)) continue;
      out.push({ name, preview, enabled: e.enabled !== false });
    }
    out.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    return out;
  }

  /* ---------- NPC 列表获取（世界书分类 / 台词扫描 / 合并去重） ---------- */

  // 说话人标签里出现、但不是人名的词：代词、泛称、叙事标记（强弱标签都拦）
  const NPC_STOPWORDS = new Set([
    '他', '她', '它', '我', '你', '您', '我们', '你们', '他们', '她们', '自己', '对方', '有人', '此人',
    '那人', '这人', '众人', '人群', '角色', '人物', '主角', '配角', '反派', '男主', '女主',
    '时间', '地点', '场景', '旁白', '系统', '系统提示', '提示', '提示音', '警告', '注意',
    '作者', '读者', '镜头', '画面', '背景', '音乐', '音效', '内心', '心声', '备注', '说明',
    '规则', '设定', '世界', '任务', '奖励', '状态', '属性', '技能', '效果',
    // 状态栏类标签（好感度：+5 这类行不是台词）
    '好感度', '心情', '体力', '金钱', '位置', '当前', '日期', '天气', '温度', '等级',
    '经验', '生命', '魔法', '饱腹', '精力', '理智', '魅力', '智力', '力量', '敏捷',
    '防御', '攻击', '速度', '幸运', '声望', '关系', '阶段', '进度', '目标', '评价',
    '金币', '好感', '亲密度', '忠诚度', '黑化值', '经验值', '生命值', '体力值', '饱食度',
    'NPC', 'AI', 'OS', 'PS', 'HP', 'MP',
    // 资料卡/状态表的其余字段标签（年龄、性别这类人物字段跟着 NPC_PERSON_SIGNALS 走）
    '姓名', '名字', '种族', '阵营', '称号', '武器', '装备',
  ]);

  // 职业/身份泛称：弱标签（裸「名：“」）拦下，强标签（【掌柜】）放行——
  // 明确用方括号标出来的掌柜、小二就是可用的提词条目
  const NPC_SOFT_STOPWORDS = new Set([
    '男人', '女人', '少年', '少女', '老者', '老妇', '青年',
    '旁人', '路人', '侍卫', '士兵', '掌柜', '小二', '店员', '服务员', '司机', '医生', '护士',
  ]);

  // 世界书条目里常见的人物设定信号
  const NPC_PERSON_SIGNALS = [
    '年龄', '性别', '身高', '外貌', '长相', '头发', '眼睛', '声音', '性格', '脾气',
    '身份', '职业', '穿着', '衣着', '关系', '好感', '称呼', '口头禅', '习惯', '爱好',
    '出身', '经历', '擅长', '弱点', '目标', '动机', '容貌', '气质', '身世',
    // 英文/YAML 格式的人物卡字段
    'age:', 'gender:', 'personality', 'appearance', 'occupation', 'height:', 'hair:',
    'eyes:', 'voice:', 'background:', 'relationship', 'hobbies', 'likes:', 'dislikes:',
  ];

  // 这些字段在世界书条目里是"像人物"的信号；落到聊天正文里却是资料卡/状态表的标签
  // （「年龄：二十一」「性格：冷漠」），不是说话人。跟着同一份清单走，免得两处各记各的
  for (const label of NPC_PERSON_SIGNALS) {
    if (/^[\u3400-\u9fff]+$/.test(label)) NPC_STOPWORDS.add(label);
  }

  // 更像地点 / 物品 / 组织 / 规则条目的信号
  const NPC_NEGATIVE_SIGNALS = [
    '地点', '场景', '地图', '位于', '坐落', '人口', '面积', '建筑', '街道', '城门',
    '山脉', '河流', '森林', '岛屿', '大陆', '王国', '帝国', '宗门', '门派', '势力',
    '组织', '帮派', '物品', '道具', '价格', '货币', '规则', '系统', '世界观', '节日',
    '食物', '商店', '任务奖励', '历史事件',
  ];

  /** 把各种来源的名字规整成可比较的形式：去括号段、去「NPC-」这类前缀、去设定/敬称后缀、去尾标点 */
  function normalizeNpcName(raw) {
    let s = String(raw == null ? '' : raw).replace(/[\u200b-\u200d\ufeff]/g, '').trim();
    s = s.replace(/^【(.+)】$/, '$1').replace(/^\*\*(.+)\*\*$/, '$1');
    // 条目名常见的「【NPC】徐渭」「[角色]徐渭」：去掉开头的括号段
    s = s.replace(/^(?:【[^】]{1,12}】|\[[^\]]{1,12}\])\s*/, '');
    // NPC 前缀可直接贴名字（NPC徐渭）；角色/人物这类词必须带分隔符才算前缀，免得把「角色卡」削成「卡」
    s = s.replace(/^NPC(?=[\u3400-\u9fff\s\-_：:·])/i, '');
    s = s.replace(/^(角色|人物|配角|登场人物)[\s\-_：:·]+/, '');
    s = s.replace(/^[\s\-_：:·]+/, '');
    // 条目名尾巴上的括号注释（徐渭（剑客））
    s = s.replace(/[（(][^）)]{0,16}[）)]$/, '');
    // 世界书条目名常见的设定类后缀与敬称后缀（削掉后至少剩两字才削）
    s = s.replace(/(的)?(详细)?(设定|介绍|档案|资料|详情|信息)$/, (m, _a, _b, _c, off, whole) => (off >= 2 ? '' : m));
    s = s.replace(/(大人|先生|小姐|姑娘|公子|前辈|师父|师傅|殿下|陛下)$/, (m, _g, off) => (off >= 2 ? '' : m));
    s = s.replace(/[：:，,。！？；;、]+$/, '').trim();
    return s;
  }

  /**
   * 这个字符串像不像人名。
   * strong=true 时允许单字名（【名】、**名**：这类强标签里单字也算数），
   * 也放行职业泛称（【掌柜】）；弱标签（裸「名：“」）要求至少两字且不收泛称，
   * 免得把叙事片段误认成人名。
   */
  function isLikelyPersonName(raw, strong) {
    const name = normalizeNpcName(raw);
    if (!name || NPC_STOPWORDS.has(name)) return false;
    if (!strong && NPC_SOFT_STOPWORDS.has(name)) return false;
    const isLatinName = /^[A-Za-z][A-Za-z .'-]*$/.test(name);
    if (name.length > (isLatinName ? 20 : 12)) return false;
    if (!strong && name.length < 2) return false;
    if (/[：:，,。！？；;、（）()【】\[\]《》“”「」『』"'\\\/^$*+?{}|<>]/.test(name)) return false;
    if (/^\d+$/.test(name)) return false;
    if (/^[A-Z]{1,4}$/.test(name)) return false; // 缩略语（NPC、AI、OS…）不是人名
    if (/\s/.test(name) && !isLatinName) return false;
    // 以虚词结尾的多半是叙事片段（「他把」「众人就」），不是人名
    if (/(们|的|了|是|在|把|被|给|对|和|与|就|都|也|还|又|正|已|将|要|会|能)$/.test(name)) return false;
    // 以叙事/系统词结尾的是标签而不是人（「徐渭的内心」「系统提示」）
    if (/(内心|心声|独白|旁白|视角|提示|说明|状态|属性|效果|警告|任务|奖励|系统|规则|设定|时间|地点|场景|背景|音乐|音效|备注|注意|OS)$/i.test(name)) return false;
    // 章节标记（「第一章：」）不是台词
    if (/^第.{1,3}(章|节|回|幕|卷)$/.test(name)) return false;
    return true;
  }

  /**
   * 从一段聊天文本里提取「说话人标签」：行首的 【名】、**名**：、名：“”、名说道：“”、名：台词，
   * 以及同一行里句号/闭引号之后的第二个说话人。不猜句中主语——
   * 宁可漏掉，也不要把叙事片段误报成 NPC。
   * @returns {{name: string, count: number, snippet: string}[]}
   */
  function extractSpeakerNames(text) {
    const out = [];
    const seen = new Map();
    const push = (raw, snippet, strong, countIt = true) => {
      const name = normalizeNpcName(raw);
      if (!isLikelyPersonName(name, strong)) return;
      const prev = seen.get(name);
      if (prev) { if (countIt) prev.count++; return; }
      const item = {
        name,
        count: 1,
        snippet: String(snippet || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      };
      seen.set(name, item);
      out.push(item);
    };

    // 预处理：去掉代码块与 HTML 标签（前端卡的消息里标签常裹在 <div> 里）
    const cleaned = String(text == null ? '' : text)
      .replace(/```[\s\S]*?```/g, '\n')
      .replace(/<\/?[a-zA-Z][^>]*>/g, '\n');

    const NAME_CHARS = '[^\\s：:，,。！？；;、（）()【】“”「」『』]';
    // 「徐渭缓缓说道」里动词前的副词会粘进名字，剥掉；剥完不足两字说明整段只是副词，作废
    const cleanVerbName = (n) => {
      const s = String(n).replace(/(缓缓|轻轻|慢慢|低低|沉沉|冷冷|淡淡|微微|静静|默默|悄悄|幽幽|悠悠|徐徐|款款|喃喃|轻声|低声|沉声|冷声|高声|柔声|厉声|颤声|哑声)$/, '');
      return s.length >= 2 ? s : (s === n ? n : '');
    };
    const verbRe = new RegExp(`^(?<name>${NAME_CHARS}{1,12}?)(?:低声道|沉声道|轻声道|冷声道|高声道|笑道|冷笑道|苦笑道|叹道|说道|问道|答道|喊道|叫道|开口道|喃喃道|开口|低语|沉声|轻声|提醒|补充|解释|反驳|打断|说|道|问|答|喊|笑|叹)\\s*[:：]`);
    for (const rawLine of cleaned.split(/\n+/)) {
      // 去掉行首的引用标记、列表标记与编号（单个 * 是列表标记，** 是粗体不能动）
      const line = rawLine.trim().replace(/^>\s*/, '').replace(/^[-•·]\s*/, '').replace(/^\*(?!\*)\s*/, '').replace(/^\d{1,3}[.、)]\s*/, '');
      if (!line) continue;
      let m;
      if ((m = line.match(/^【([^】]{1,14})】/))) { push(m[1], line, true); continue; }
      if ((m = line.match(/^\*\*([^*]{1,14})\*\*\s*(?:[:：]\s*)?[“「『"]/))) { push(m[1], line, true); continue; }
      if ((m = line.match(/^\*\*([^*]{1,14})\*\*\s*[:：]/))) { push(m[1], line, true); continue; }
      // 说话动词式必须排在引号式前面：否则「徐渭说道：“」会被引号式把「说道」吞进名字
      // 名字以写/记/载等结尾的是「信上写道」这类叙事，不是人
      if ((m = line.match(verbRe))) { const vn = cleanVerbName(m.groups.name); if (vn && !/(写|记|载|传|报|述)$/.test(vn)) push(vn, line, false); continue; }
      if ((m = line.match(new RegExp(`^(${NAME_CHARS}{1,12})(?:（[^）]{0,20}）)?\\s*[:：]\\s*[“「『"]`)))) { push(m[1], line, false); continue; }
      // 无引号的「名：台词」式（不少卡是这个格式）；名字限 2–6 字，系统类标签靠停用词与后缀规则拦
      if ((m = line.match(new RegExp(`^(${NAME_CHARS}{2,6})(?:（[^）]{0,20}）)?\\s*[:：]\\s*\\S`)))) { push(m[1], line, false); continue; }
    }

    // 同一行内的后续说话人：「徐渭：“走。”沈砚：“等等。”」——只认句号/闭引号/换行之后的位置
    // 引号式会把「徐渭说道」整体当名字，先把尾巴上的说话动词剥掉（单字动词默认不剥，保住「王道」这类名字）
    const stripSpeechVerb = (n) => {
      const vm = String(n).match(/^(.*?)(低声道|沉声道|轻声道|冷声道|高声道|冷笑道|苦笑道|开口道|喃喃道|说道|问道|答道|喊道|叫道|笑道|叹道|开口|说|道|问|答|喊|笑|叹)$/);
      if (!vm) return n;
      // 剥完只剩一个字的，只有这个字是代词（他/她/我/你…）时才剥：「他说」→「他」会被停用词拦下；
      // 否则保住「王道」「张问」这类名字
      if (vm[2].length >= 2 || vm[1].length >= 2 || NPC_STOPWORDS.has(vm[1])) return vm[1];
      return n;
    };
    const inlineRe = new RegExp(`(?:^|[。！？…\\n”」』])\\s*(${NAME_CHARS}{1,12})(?:（[^）]{0,20}）)?\\s*[:：]\\s*[“「『"]`, 'g');
    let im;
    while ((im = inlineRe.exec(cleaned))) {
      const n = cleanVerbName(stripSpeechVerb(im[1]));
      // 剥掉动词后以写/记/载结尾的是「信上写道」式叙事，不是人
      if (!n || (n !== im[1] && /(写|记|载|传|报|述)$/.test(n))) continue;
      push(n, im[0], false, false);
    }
    const inlineVerbRe = new RegExp(`(?:^|[。！？…\\n”」』])\\s*(${NAME_CHARS}{1,12}?)(?:说道|问道|答道|喊道|笑道|叹道|说|道|问|答)\\s*[:：]`, 'g');
    while ((im = inlineVerbRe.exec(cleaned))) { const vn = cleanVerbName(im[1]); if (vn && !/(写|记|载|传|报|述)$/.test(vn)) push(vn, im[0], false, false); }

    return out;
  }

  /**
   * 扫描聊天记录找 NPC 候选：群聊消息的发言人、台词标签、以及词典里已有名字在正文中的出现。
   * @param {Array} messages getChatMessages 的返回（{message_id, name, role, message}）
   * @param {{excludeNames?: string[], dictionary?: {name: string, aliases?: string[]}[]}} [options]
   */
  function scanChatForNpcs(messages, options) {
    const opts = options || {};
    const exclude = new Set((opts.excludeNames || []).map(normalizeNpcName).filter(Boolean));
    const byName = new Map();
    const ensure = (name) => {
      let c = byName.get(name);
      if (!c) {
        c = {
          name, aliases: [], count: 0, speakerCount: 0, mentionCount: 0,
          firstMessageId: null, lastMessageId: null, snippets: [], fromMessageName: false,
        };
        byName.set(name, c);
      }
      return c;
    };

    // 词典按名字合并（同一 NPC 在多本世界书里出现时只记一份，免得提及次数翻倍）；
    // 单字词条不参与正文匹配，免得满篇都是「提及」
    const dictByName = new Map();
    for (const d of opts.dictionary || []) {
      const n = normalizeNpcName(d && d.name);
      if (!n || exclude.has(n)) continue;
      const terms = [n, ...((d && d.aliases) || []).map(normalizeNpcName).filter(Boolean)]
        .filter((t) => t.length >= 2);
      const prev = dictByName.get(n);
      if (prev) { for (const t of terms) if (!prev.terms.includes(t)) prev.terms.push(t); }
      else dictByName.set(n, { name: n, terms });
    }
    const dict = [...dictByName.values()].filter((d) => d.terms.length);

    for (const msg of Array.isArray(messages) ? messages : []) {
      if (!msg) continue;
      // 酒馆助手的 role='system' 只对应旁白类系统消息（隐藏楼层仍是 assistant/user），
      // 旁白文本里也可能有台词标签，照常扫文本；发言人名字只认 assistant 楼层（见下）
      const id = Number.isFinite(msg.message_id) ? msg.message_id : null;
      const text = String(msg.message == null ? '' : msg.message);
      const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 60);
      const touch = (c, isSpeaker) => {
        c.count++;
        if (isSpeaker) c.speakerCount++; else c.mentionCount++;
        if (id != null) {
          if (c.firstMessageId == null || id < c.firstMessageId) c.firstMessageId = id;
          if (c.lastMessageId == null || id > c.lastMessageId) c.lastMessageId = id;
        }
        if (snippet && c.snippets.length < 2 && !c.snippets.includes(snippet)) c.snippets.push(snippet);
      };

      // 同一楼里同一个人只记一次，发言标签与词典提及不重复计数
      const speakers = new Set();
      const speakerName = normalizeNpcName(msg.name);
      if (msg.role === 'assistant' && speakerName && !exclude.has(speakerName) && isLikelyPersonName(speakerName, true)) {
        ensure(speakerName).fromMessageName = true;
        speakers.add(speakerName);
      }
      for (const s of extractSpeakerNames(text)) {
        if (!exclude.has(s.name)) speakers.add(s.name);
      }
      for (const name of speakers) touch(ensure(name), true);

      for (const d of dict) {
        if (speakers.has(d.name)) continue;
        if (d.terms.some((t) => t && text.includes(t))) touch(ensure(d.name), false);
      }
    }

    const out = [...byName.values()];
    for (const c of out) {
      c.score = c.speakerCount > 0
        ? 4 + Math.min(2, c.speakerCount - 1) + (c.fromMessageName ? 1 : 0)
        : (c.mentionCount > 0 ? 2 : 0);
      c.preview = c.snippets[0] || '';
    }
    out.sort((a, b) => b.speakerCount - a.speakerCount || b.count - a.count || a.name.localeCompare(b.name, 'zh'));
    return out;
  }

  /**
   * 从世界书条目里筛 NPC 候选并打分：条目标记、人物设定字段、触发词形态加分，
   * 地点/物品/组织信号扣分。分数只用来排序与预勾选，最终由用户勾选确认。
   */
  function worldbookNpcCandidates(wbEntries, worldbookName) {
    const out = [];
    for (const e of Array.isArray(wbEntries) ? wbEntries : []) {
      if (!e) continue;
      const rawName = String(e.name == null ? '' : e.name).trim();
      // 触发词防御性处理：个别版本可能是逗号分隔字符串；酒馆助手会把 /正则/ 形式的
      // 触发词解析成 RegExp 对象，正则不能当名字，直接滤掉非字符串触发词
      let rawKeys = e.strategy && e.strategy.keys;
      if (typeof rawKeys === 'string') rawKeys = rawKeys.split(/[,，]/);
      let keys = (Array.isArray(rawKeys) ? rawKeys : [])
        .filter((k) => typeof k === 'string')
        .map((k) => k.trim()).filter(Boolean);
      if (e.use_regex) keys = keys.filter((k) => !/[\^$.*+?()[\]{}|\\]/.test(k) && !k.startsWith('/'));
      const head = String(e.content == null ? '' : e.content).replace(/\s+/g, ' ').trim().slice(0, 1000);

      const keyNames = keys.map(normalizeNpcName).filter((k) => isLikelyPersonName(k, false));
      // 别名放宽一档：掌柜/老板这类称呼触发词是作者明写的别名，留着才能把聊天里的
      // 【掌柜】合并到本条目；但它不能当显示名、也不能给「触发词像人名」加分
      const aliasNames = keys.map(normalizeNpcName)
        .filter((k) => isLikelyPersonName(k, false) || NPC_SOFT_STOPWORDS.has(k));
      let displayName = normalizeNpcName(rawName);
      // 条目名是长句或泛称时，优先用第一个像人名的触发词当显示名
      if ((!isLikelyPersonName(displayName, false) || displayName.length > 8) && keyNames.length) {
        displayName = keyNames[0];
      }
      // 显示名连强标签标准都过不了（带符号的拼接名等）就跳过，免得生成怪条目
      if (!displayName || !isLikelyPersonName(displayName, true)) continue;

      let score = 0;
      const reasons = [];
      const nameBlob = `${rawName} ${keys.join(' ')}`;
      if (/(NPC|npc|角色|人物|配角|登场)/.test(nameBlob)) { score += 3; reasons.push('条目标记为角色'); }
      const headLower = head.toLowerCase();
      const personHits = NPC_PERSON_SIGNALS.filter((s) => headLower.includes(s.toLowerCase()));
      if (personHits.length) { score += Math.min(3, personHits.length); reasons.push('含人物设定字段'); }
      if (keyNames.length && keys.length <= 4) { score += 2; reasons.push('触发词像人名'); }
      if (head.startsWith(displayName) || head.includes(`${displayName}是`) || head.includes(`名叫${displayName}`)) {
        score += 1; reasons.push('正文以人物介绍开头');
      }
      const negHits = NPC_NEGATIVE_SIGNALS.filter((s) => nameBlob.includes(s) || head.slice(0, 120).includes(s));
      if (negHits.length) { score -= Math.min(4, negHits.length * 2); reasons.push('更像地点/物品/规则条目'); }
      // 条目名明说自己是规则/系统/格式类的，基本不是人物
      if (/(规则|系统|设定|世界观|指南|说明|协议|格式|模板|指令|须知|总览|目录)/.test(rawName)) score -= 5;
      if (rawName.length > 14 || /[。！？]/.test(rawName)) score -= 2;

      out.push({
        name: displayName,
        aliases: aliasNames.filter((k) => k !== displayName).slice(0, 4),
        score,
        reasons,
        preview: head.slice(0, 60),
        enabled: e.enabled !== false,
        worldbook: String(worldbookName || ''),
        // 条目名为空时用显示名兜底，保证导入记录与旧页签去重有据可依
        entryName: rawName || displayName,
        uid: e.uid == null ? null : e.uid,
      });
    }
    out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh'));
    return out;
  }

  /**
   * 合并多来源 NPC 候选：按名字或别名重叠去重，来源与出现证据叠加。
   * 已在池里有同名条目的、以及排除名单里的（主角色/人设/群成员）直接滤掉并计数。
   * @returns {{candidates: object[], excludedCount: number}}
   */
  function mergeNpcCandidates(candidates, options) {
    const opts = options || {};
    const exclude = new Set((opts.excludeNames || []).map(normalizeNpcName).filter(Boolean));
    const existing = new Set((opts.existingTitles || []).map(normalizeNpcName).filter(Boolean));
    const byTerm = new Map();
    const merged = [];

    const list = [];
    for (const raw of Array.isArray(candidates) ? candidates : []) {
      if (!raw) continue;
      const name = normalizeNpcName(raw.name);
      if (!name) continue;
      const aliases = (raw.aliases || []).map(normalizeNpcName).filter((a) => a && a !== name);
      list.push({ raw, name, aliases });
    }

    // 预扫描出「整个人都排除」的名单：名字或别名命中排除名单（主角色/人设/群成员）
    // 或已有条目的候选，其名字与全部别名都进 banned——否则已导入「老周」后，
    // 聊天里以别名「掌柜」出现的同一人会漏过排除、复扫时以独立候选重现。
    // 别名链可能隔一层才命中，迭代到不再新增为止（与候选顺序无关）。
    const banned = new Set([...exclude, ...existing]);
    const bannedFlag = list.map(() => false);
    let changed = true;
    while (changed) {
      changed = false;
      list.forEach((c, i) => {
        if (bannedFlag[i]) return;
        if (banned.has(c.name) || c.aliases.some((a) => banned.has(a))) {
          bannedFlag[i] = true;
          banned.add(c.name);
          for (const a of c.aliases) banned.add(a);
          changed = true;
        }
      });
    }
    // 跳过计数按人头去重：被排除候选之间靠名字/别名连通的算同一个人
    const parent = new Map();
    const findRoot = (x) => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r);
      return r;
    };
    list.forEach((c, i) => {
      if (!bannedFlag[i]) return;
      const terms = [c.name, ...c.aliases];
      for (const t of terms) if (!parent.has(t)) parent.set(t, t);
      for (let k = 1; k < terms.length; k++) parent.set(findRoot(terms[k]), findRoot(terms[0]));
    });
    const excludedRoots = new Set();
    list.forEach((c, i) => { if (bannedFlag[i]) excludedRoots.add(findRoot(c.name)); });

    for (let ci = 0; ci < list.length; ci++) {
      if (bannedFlag[ci]) continue;
      const { raw, name, aliases } = list[ci];

      let target = null;
      for (const term of [name, ...aliases]) {
        if (byTerm.has(term)) { target = byTerm.get(term); break; }
      }
      if (!target) {
        target = {
          name, aliases: [], score: 0, count: 0,
          firstMessageId: null, lastMessageId: null,
          preview: '', snippets: [], sources: [], worldbookEntries: [], enabled: true,
        };
        merged.push(target);
      }
      byTerm.set(name, target);
      for (const a of aliases) {
        byTerm.set(a, target);
        if (!target.aliases.includes(a)) target.aliases.push(a);
      }
      target.score = Math.max(target.score, Number.isFinite(raw.score) ? raw.score : 0);
      target.count += Number.isFinite(raw.count) ? raw.count : 0;
      if (Number.isFinite(raw.firstMessageId)) {
        target.firstMessageId = target.firstMessageId == null ? raw.firstMessageId : Math.min(target.firstMessageId, raw.firstMessageId);
      }
      if (Number.isFinite(raw.lastMessageId)) {
        target.lastMessageId = target.lastMessageId == null ? raw.lastMessageId : Math.max(target.lastMessageId, raw.lastMessageId);
      }
      if (!target.preview && raw.preview) target.preview = String(raw.preview);
      for (const sn of raw.snippets || []) {
        if (sn && target.snippets.length < 2 && !target.snippets.includes(sn)) target.snippets.push(sn);
      }
      if (!target.preview && target.snippets.length) target.preview = target.snippets[0];
      if (raw.enabled === false) target.enabled = false;
      for (const src of raw.sources || []) {
        if (src && !target.sources.includes(src)) target.sources.push(src);
      }
      if (raw.worldbook && raw.entryName) {
        const wb = { worldbook: String(raw.worldbook), entryName: String(raw.entryName) };
        if (!target.worldbookEntries.some((x) => x.worldbook === wb.worldbook && x.entryName === wb.entryName)) {
          target.worldbookEntries.push(wb);
        }
        if (!target.sources.includes('worldbook')) target.sources.push('worldbook');
      }
    }

    merged.sort((a, b) => b.score - a.score || b.count - a.count || a.name.localeCompare(b.name, 'zh'));
    return { candidates: merged, excludedCount: excludedRoots.size };
  }

  /** NPC 候选导入成条目时自动填的描述（只给用户看，不注入） */
  function npcDesc(candidate) {
    const c = candidate || {};
    const parts = ['NPC'];
    const wb = Array.isArray(c.worldbookEntries) && c.worldbookEntries[0];
    if (wb) parts.push(`世界书「${wb.worldbook}」`);
    if (c.firstMessageId != null) parts.push(`第${c.firstMessageId}楼登场`);
    if (c.count > 1) parts.push(`出现${c.count}次`);
    if (Array.isArray(c.aliases) && c.aliases.length) parts.push(`别名：${c.aliases.join('、')}`);
    return parts.join(' · ');
  }

  /** HTML 转义 */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** 数值夹取 */
  function clamp(n, min, max) {
    const v = Number(n);
    if (!Number.isFinite(v)) return min;
    if (max < min) return min;
    return Math.min(Math.max(v, min), max);
  }

  /**
   * 内置预设库：常用格式片段。不自动进任何池子，由用户在「预设库」里勾选后手动添加。
   * content 里用 | 标记光标落点。
   */
  const LIBRARY = [
    // ---- 角色扮演常用 ----
    { group: '角色扮演', title: '对话', desc: '双引号台词，光标在引号中间', content: '“|”' },
    { group: '角色扮演', title: '心里话', desc: '星号内心独白（Markdown 里就是斜体）', content: '*|*' },
    { group: '角色扮演', title: '旁白', desc: '括号包住的动作或旁白', content: '（|）' },
    { group: '角色扮演', title: '双人对答', desc: '两句台词连着写，光标在第一句里', content: '“|”\n“”' },
    { group: '角色扮演', title: '场景切换', desc: '分隔线式转场', content: '—— | ——' },
    // ---- Markdown 格式 ----
    { group: 'Markdown 格式', title: '斜体', desc: '同 Ctrl+I（和「心里话」是同一种写法）', content: '*|*' },
    { group: 'Markdown 格式', title: '粗体', desc: '同 Ctrl+B', content: '**|**' },
    { group: 'Markdown 格式', title: '粗斜体', desc: '又粗又斜', content: '***|***' },
    { group: 'Markdown 格式', title: '下划线', desc: '同 Ctrl+U', content: '__|__' },
    { group: 'Markdown 格式', title: '删除线', desc: '同 Ctrl+Shift+`', content: '~~|~~' },
    { group: 'Markdown 格式', title: '行内代码', desc: '同 Ctrl+K', content: '`|`' },
    { group: 'Markdown 格式', title: '代码块', desc: '多行代码块', content: '```\n|\n```' },
    { group: 'Markdown 格式', title: '引用', desc: '引用块', content: '> |' },
    { group: 'Markdown 格式', title: '大标题', desc: '一级标题', content: '# |' },
    { group: 'Markdown 格式', title: '中标题', desc: '二级标题', content: '## |' },
    { group: 'Markdown 格式', title: '小标题', desc: '三级标题', content: '### |' },
    { group: 'Markdown 格式', title: '超链接', desc: '光标在链接文字处', content: '[|]()' },
    { group: 'Markdown 格式', title: '图像', desc: '光标在图片网址处', content: '![](|)' },
  ];

  /* __TEST_SLICE_END__ */

  /* ==================== 状态 ==================== */

  const DEFAULT_SETTINGS = {
    injectMode: 'append',        // append | replace | cursor
    appendSeparator: 'newline',  // newline | space | none —— 仅追加模式用
    autoCloseAfterInject: true,
    showFloatingBall: true,
    theme: 'auto',               // auto | dark | light
    ballPosition: null,          // {x, y}
    panelPosition: null,         // {x, y}
    // v1.4.0 新增
    sortMode: 'created',         // created | recent | frequent
    hotkey: 'alt+p',             // off | alt+p | ctrl+shift+p | ctrl+.
    autoBackup: true,            // 自动备份到酒馆 files（需酒馆助手 4.12+）
    aiNpcExtract: false,         // AI 辅助 NPC 提取（默认关，会把文本发给当前模型）
    backupFileName: '',          // uploadTavernFile 返回的实际备份文件名
    lastBackupAt: 0,             // 上次备份成功的时间戳
  };

  /** 把任意来源的设置规整成合法值（旧设置缺新字段、或被人手改坏时兜底） */
  function sanitizeSettings(raw) {
    const s = Object.assign({}, DEFAULT_SETTINGS, raw && typeof raw === 'object' ? raw : {});
    if (!['append', 'replace', 'cursor'].includes(s.injectMode)) s.injectMode = 'append';
    if (!['newline', 'space', 'none'].includes(s.appendSeparator)) s.appendSeparator = 'newline';
    if (!['auto', 'dark', 'light'].includes(s.theme)) s.theme = 'auto';
    if (!['created', 'recent', 'frequent'].includes(s.sortMode)) s.sortMode = 'created';
    if (!['off', 'alt+p', 'ctrl+shift+p', 'ctrl+.'].includes(s.hotkey)) s.hotkey = 'alt+p';
    s.autoCloseAfterInject = s.autoCloseAfterInject !== false;
    s.showFloatingBall = s.showFloatingBall !== false;
    s.autoBackup = s.autoBackup !== false;
    s.aiNpcExtract = s.aiNpcExtract === true;
    // 备份文件名会拿去读/删酒馆 files：只接受不带路径的 .json 文件名，
    // 防备份文件里夹带 ../ 之类路径删到别的存档文件
    if (typeof s.backupFileName !== 'string'
      || /[/\\]/.test(s.backupFileName)
      || (s.backupFileName && !/\.json$/i.test(s.backupFileName))) {
      s.backupFileName = '';
    }
    if (!Number.isFinite(s.lastBackupAt) || s.lastBackupAt < 0) s.lastBackupAt = 0;
    for (const k of ['ballPosition', 'panelPosition']) {
      const p = s[k];
      if (!p || typeof p !== 'object' || !Number.isFinite(p.x) || !Number.isFinite(p.y)) s[k] = null;
    }
    return s;
  }

  /** 把设置里的分隔符名转成实际字符串 */
  const SEPARATOR_MAP = { newline: '\n', space: ' ', none: '' };

  let globalStore = null;        // 通用池：{ version, entries, importedWorldbookEntries, settings }
  let cardStore = null;          // 本卡池：{ version, entries, importedWorldbookEntries }；无角色卡时为 null
  let settings = Object.assign({}, DEFAULT_SETTINGS);
  let state = {
    pool: 'card',                // card | global
    poolPinned: false,           // 用户是否手动切过页签（切过就不再自动改）
    keyword: '',
    groupFilter: null,           // null=全部，''=未分组，其余=分组名
    selectedId: null,            // 键盘导航当前选中的条目 id
    visibleIds: [],              // 当前列表里可见条目的 id 顺序（键盘导航用）
    editingId: null,
    lastClosedAt: 0,
    openModalEl: null,
    openModalToken: 0,           // 当前弹窗的令牌，closeModal 靠它避免关错弹窗
    openModalOnClose: null,
  };

  /* ==================== 运行日志 ==================== */

  // 面板里有一个可展开的日志区，方便用户截图反馈问题。
  // 只存内存（诊断用，不落盘），环形缓冲，最多 LOG_MAX 条。
  const LOG_MAX = 200;
  const logs = [];
  let logErrorCount = 0;          // 未查看的错误数，用来在按钮上提示

  function pushLog(level, msg) {
    let time = '';
    try {
      time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    } catch (e) {
      time = '';
    }
    logs.push({ time, level, msg: String(msg == null ? '' : msg) });
    if (logs.length > LOG_MAX) logs.splice(0, logs.length - LOG_MAX);
    if (level === 'error') logErrorCount++;
    renderLogs();
  }

  /** 把 console 风格的参数拼成一行可读文本 */
  function fmtLogArgs(args) {
    return args.map((a) => {
      if (typeof a === 'string') return a;
      if (a instanceof Error) return `${a.name}: ${a.message}`;
      if (a === null || a === undefined) return String(a);
      try {
        return JSON.stringify(a);
      } catch (e) {
        return String(a);
      }
    }).join(' ');
  }

  const log = (...args) => { console.info(TAG, ...args); pushLog('info', fmtLogArgs(args)); };
  const logWarn = (...args) => { console.warn(TAG, ...args); pushLog('warn', fmtLogArgs(args)); };
  const logError = (...args) => { console.error(TAG, ...args); pushLog('error', fmtLogArgs(args)); };

  /* ==================== 小工具 ==================== */

  function toast(msg, type = 'info') {
    try {
      const t = host.toastr || (typeof toastr !== 'undefined' ? toastr : null);
      if (t && typeof t[type] === 'function') { t[type](msg); return; }
    } catch (e) { /* ignore */ }
    log(`[${type}] ${msg}`);
  }

  /** 调用可能是异步的酒馆助手接口 */
  function callApi(fn, ...args) {
    try {
      const r = fn(...args);
      if (r && typeof r.then === 'function') {
        return r.catch((e) => { logError('接口调用失败', e); throw e; });
      }
      return r;
    } catch (e) {
      logError('接口调用失败', e);
      throw e;
    }
  }

  /* __EL_SLICE_START__ */
  function el(tag, attrs, children) {
    const node = doc.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'style') node.style.cssText = v;
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, v);
      }
    }
    if (children != null) {
      for (const c of [].concat(children)) {
        if (c == null || c === false) continue;
        node.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
      }
    }
    return node;
  }
  /* __EL_SLICE_END__ */

  // 统一登记注册在酒馆页面上的监听，卸载时一次性摘除，避免脚本停用后残留
  const pageListeners = [];
  function onPage(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    pageListeners.push([target, type, fn, opts]);
  }
  function clearPageListeners() {
    for (const [target, type, fn, opts] of pageListeners) {
      try { target.removeEventListener(type, fn, opts); } catch (e) { /* ignore */ }
    }
    pageListeners.length = 0;
  }

  /* ==================== 存储层 ==================== */

  const poolOption = (pool) => ({ type: pool === 'card' ? 'character' : 'global' });
  const poolName = (pool) => (pool === 'card' ? '本卡' : '通用');

  function emptyStore() {
    return { version: 1, entries: [], importedWorldbookEntries: {} };
  }

  // 读取异常标记：一旦读取出过问题，就禁止写盘，避免把真实数据覆盖成空
  let dataReadFailed = false;
  // 每个池这次是从哪个旧键（见 LEGACY_STORE_KEYS）读出来的，保存成功后要清掉那个旧键
  const legacyKeyUsed = { global: '', card: '' };

  /**
   * 读取某个池。返回 null 表示该池当前不可用（没有打开角色卡）。
   */
  function readStore(pool) {
    const fn = G('getVariables');
    if (!fn) return pool === 'card' ? null : emptyStore();
    try {
      const vars = callApi(fn, poolOption(pool));
      if (vars && typeof vars.then === 'function') {
        // getVariables 按类型定义是同步的。真返回 Promise 说明环境异常，
        // 此时绝不能当成"没有数据"——否则下一次保存会把真实数据整份覆盖掉。
        dataReadFailed = true;
        logError('getVariables 意外返回 Promise，已放弃本次读取以保护数据');
        return pool === 'card' ? null : emptyStore();
      }
      const table = vars || {};
      const rawValue = table[STORE_KEY];
      // 键存在但类型不对（被别的工具改过、或旧版本双序列化成了字符串）：
      // 同样不能当成"没有数据"，否则下一次保存会把真实数据整份覆盖掉
      if (rawValue !== undefined && (rawValue === null || typeof rawValue !== 'object' || Array.isArray(rawValue))) {
        dataReadFailed = true;
        logError(`变量「${STORE_KEY}」的类型异常（${Array.isArray(rawValue) ? 'array' : typeof rawValue}），已禁止写盘以防覆盖。请在酒馆助手的变量管理器里检查`);
        return pool === 'card' ? null : emptyStore();
      }
      let raw = rawValue;
      if (!raw) {
        // 兼容旧版键名，读到就沿用，等保存成功后清掉
        for (const key of LEGACY_STORE_KEYS) {
          const legacy = table[key];
          if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
            raw = legacy;
            legacyKeyUsed[pool] = key;
            log(`检测到旧版数据（键名「${key}」），已自动接管`);
            break;
          }
        }
      }
      if (!raw || typeof raw !== 'object') return emptyStore();
      const store = emptyStore();
      store.version = Number.isFinite(raw.version) ? raw.version : 1;
      store.entries = Array.isArray(raw.entries) ? raw.entries.map(normalizeEntry) : [];
      if (raw.importedWorldbookEntries && typeof raw.importedWorldbookEntries === 'object') {
        store.importedWorldbookEntries = raw.importedWorldbookEntries;
      }
      if (raw.settings && typeof raw.settings === 'object') store.settings = raw.settings;
      return store;
    } catch (e) {
      // 没有打开角色卡时，角色卡变量会抛错——这是正常情况，不是读取失败
      if (pool === 'card') return null;
      // 通用池读失败绝不能当成"空数据"：loadAll 之后任何一次保存
      // （包括拖面板、点条目这类顺带保存）都会把 entries 整份覆盖成空。
      dataReadFailed = true;
      logError('读取通用池变量失败，已禁止写盘以防覆盖数据', e);
      return emptyStore();
    }
  }

  /**
   * 真正写盘（内部实现，外部请用 saveStore）。
   * 用 insertOrAssignVariables（只动自己的键），
   * 绝不能用 replaceVariables——那会整体替换变量表，清掉其他脚本的数据。
   */
  async function writeStore(pool, capturedStore) {
    if (dataReadFailed) {
      toast('保存已阻止：之前的数据读取异常，刷新页面后再试', 'error');
      return false;
    }
    const fn = G('insertOrAssignVariables');
    if (!fn) { toast('保存失败：酒馆助手接口不可用', 'error'); return false; }

    const store = pool === 'card' ? cardStore : globalStore;
    if (!store) { toast('保存失败：数据池不可用（可能没有打开角色卡）', 'error'); return false; }

    // 调用方（mutateStore）是在 await 之前捕获 store 并改它的；如果这期间
    // CHAT_CHANGED 触发了 loadAll()，cardStore/globalStore 已经是新对象——
    // 此时继续写会把新对象的内容落盘（旧改动从未落盘）却对外报成功。
    // 所以这里必须校验引用，不一致就作废本次写入。
    if (capturedStore && capturedStore !== store) {
      logWarn('数据池已重载（聊天或角色卡切换），本次写入已作废');
      return false;
    }

    const payload = {
      version: 1,
      entries: store.entries,
      importedWorldbookEntries: store.importedWorldbookEntries,
    };
    if (pool === 'global') payload.settings = settings;

    try {
      await callApi(fn, { [STORE_KEY]: payload }, poolOption(pool));
      // 新键写成功后再清旧键，顺序不能反——万一清完写失败，数据就没了
      const legacyKey = legacyKeyUsed[pool];
      if (legacyKey) {
        legacyKeyUsed[pool] = '';
        try {
          const del = G('deleteVariable');
          if (del) await callApi(del, legacyKey, poolOption(pool));
          log('已清理旧版数据键');
        } catch (e) { /* 清不掉也无妨，下次读取仍会优先用新键 */ }
      }
      return true;
    } catch (e) {
      logError('保存失败', e);
      toast(`保存失败：${e && e.message ? e.message : e}`, 'error');
      return false;
    }
  }

  // 写盘串行队列：点击条目这类操作是"即发即忘"地保存，
  // 快速连点时如果并发写盘，先发的旧数据可能后落盘，把新数据盖掉。
  let saveChain = Promise.resolve();
  /**
   * @param {'global'|'card'} pool
   * @param {object} [capturedStore] 改动发生在这个 store 上；传了就校验它是否还是当前池
   */
  function saveStore(pool, capturedStore) {
    const run = saveChain.then(
      () => writeStore(pool, capturedStore),
      () => writeStore(pool, capturedStore),
    );
    saveChain = run.then(() => {}, () => {});
    return run;
  }

  /** 弹窗保存前的检查：数据池是否还是打开弹窗时那一个（切聊天/角色卡会换掉） */
  function storeStillValid(pool, captured) {
    const live = pool === 'card' ? cardStore : globalStore;
    if (!live || live !== captured) {
      toast('聊天或角色卡已切换，请关掉弹窗重新操作', 'warning');
      return false;
    }
    return true;
  }

  /**
   * 对某个池做一次「改动 → 保存 → 失败回滚」的原子操作。
   * 所有写盘路径都必须走这里：先改内存再保存，保存失败就把内存还原，
   * 否则会留下"界面显示已改、磁盘上没改"的幽灵状态，后续任何一次保存都会把它落盘。
   * @param {(store: object) => void} mutator 在 store 上做改动；抛错则自动回滚
   */
  async function mutateStore(pool, mutator) {
    const live = pool === 'card' ? cardStore : globalStore;
    if (!live) { toast('保存失败：数据池不可用', 'error'); return { ok: false, reason: 'no-store' }; }

    const snapshotEntries = live.entries.map((e) => JSON.parse(JSON.stringify(e)));
    const snapshotImported = JSON.parse(JSON.stringify(live.importedWorldbookEntries || {}));
    const rollback = () => {
      live.entries = snapshotEntries;
      live.importedWorldbookEntries = snapshotImported;
    };

    try {
      mutator(live);
    } catch (e) {
      logError('改动数据出错', e);
      rollback();
      toast('操作失败：' + (e && e.message ? e.message : e), 'error');
      return { ok: false, reason: 'mutator-error' };
    }

    // 把捕获的 store 传下去：写盘时会校验它是否还是当前池。
    // 若这期间切了聊天/角色卡（loadAll 换了对象），写盘会作废并返回失败，
    // 我们据此回滚内存，用户看到的是"失败"而不是假的"已保存"。
    const ok = await saveStore(pool, live);
    if (!ok) {
      rollback();
      return { ok: false, reason: 'save-failed' };
    }
    // 条目有变更：安排一次防抖自动备份；同时旧的删除撤销条作废
    // （删除/撤销自身走 mutateStore 时会用 undoGuard 挡住后者）
    scheduleAutoBackup();
    if (!undoGuard) clearUndoBar();
    return { ok: true };
  }

  function loadAll() {
    globalStore = readStore('global') || emptyStore();
    cardStore = readStore('card');
    settings = sanitizeSettings(globalStore.settings);
    // 用户手动切过页签就尊重他的选择，否则自动挑可用的池
    if (!state.poolPinned) state.pool = cardStore ? 'card' : 'global';
    else if (!cardStore && state.pool === 'card') state.pool = 'global';
  }

  const currentStore = () => (state.pool === 'card' ? cardStore : globalStore);
  const currentEntries = () => {
    const s = currentStore();
    return s ? s.entries : [];
  };

  /* ==================== 输入框注入 ==================== */
  /* __INJECT_SLICE_START__ */

  /** 降级查找输入框（快速回复等扩展可能替换掉整个输入栏） */
  function findSendTextarea() {
    const tries = [
      '#send_textarea',
      '#nonQRFormItems textarea',
      '#send_form textarea',
      '#form_sheld textarea',
    ];
    for (const sel of tries) {
      try {
        const node = doc.querySelector(sel);
        if (node) return node;
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  /**
   * 复制文本到剪贴板。返回 Promise<boolean>：只有任一通道确认成功才 resolve(true)；
   * 两条通道都失败时先调 onFail（不传就弹错误提示）再 resolve(false)。
   * @param {() => void} [onFail] 两条通道都复制失败时的处理。
   * 显示"已复制"的调用方必须等 Promise 结果再报成功，不能同步乐观报告：
   * 异步通道的失败同步抓不到，先报成功再失败就会出现成功与失败提示并存。
   */
  function copyToClipboard(text, onFail) {
    const fail = typeof onFail === 'function' ? onFail : () => toast('复制到剪贴板失败，请手动复制', 'error');
    /** 老式兜底：临时 textarea + execCommand('copy') */
    const legacy = () => {
      try {
        const ta = doc.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
        doc.body.appendChild(ta);
        ta.select();
        const ok = doc.execCommand('copy');
        ta.remove();
        return !!ok;
      } catch (e) {
        return false;
      }
    };
    const finish = (ok) => {
      if (!ok) fail();
      return ok;
    };

    try {
      const cb = host.navigator && host.navigator.clipboard;
      if (cb && typeof cb.writeText === 'function') {
        const p = cb.writeText(text);
        if (p && typeof p.then === 'function') {
          // 异步通道失败时退回 execCommand，两条都失败才算失败
          return p.then(() => true, () => finish(legacy()));
        }
        return Promise.resolve(true);
      }
    } catch (e) { /* 落到 legacy */ }
    return Promise.resolve(finish(legacy()));
  }

  /**
   * 把文本注入酒馆输入框。
   * 写法与 SillyTavern 官方一致（/setinput、/impersonate、发送后清空三处都这么写）：
   *   设 value → 派发 input 事件 → focus → setSelectionRange
   */
  function injectToInputBox(text, cursor, mode, separator) {
    const ta = findSendTextarea();
    if (!ta) {
      // 复制结果要等确认后才能报：异步通道失败时不能先说"已复制"
      copyToClipboard(text).then((ok) => {
        logError(`未找到酒馆输入框（试过 #send_textarea / #nonQRFormItems / #send_form / #form_sheld），${ok ? '已复制到剪贴板' : '复制也失败'}`);
        toast(ok ? '未找到输入框，已复制到剪贴板' : '未找到输入框，注入失败', ok ? 'warning' : 'error');
      });
      return false;
    }

    const selStart = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
    const selEnd = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : selStart;
    const built = buildInjectedValue(ta.value, selStart, selEnd, text, cursor, mode, separator);

    try {
      ta.value = built.value;
      // 让酒馆同步内部状态（高度自适应、自动补全、其他扩展）
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.focus();
      if (typeof ta.setSelectionRange === 'function') {
        ta.setSelectionRange(built.cursor, built.cursor);
      }
      return true;
    } catch (e) {
      logError('注入失败', e);
      toast('注入失败：' + (e && e.message ? e.message : e), 'error');
      return false;
    }
  }
  /* __INJECT_SLICE_END__ */

  /** 当前人设名（取不到返回空字符串，绝不抛错） */
  function getCurrentPersonaNameSafe() {
    try {
      const fn = G('getCurrentPersonaName');
      if (fn) return fn() || '';
    } catch (e) { /* ignore */ }
    return '';
  }

  /** 点击条目 → 注入 */
  function injectEntry(entry) {
    if (!entry) return;
    const parsed = parseContent(entry.content);
    if (!parsed.text) {
      logWarn(`条目「${entry.title}」没有注入内容，已跳过`);
      toast('这个条目还没有注入内容', 'warning');
      return;
    }

    // {{char}} / {{user}} 只在注入内容里展开，标题和描述不展开；
    // 取不到名字时原样保留并记日志，绝不把占位符吞掉
    const expanded = expandPlaceholders(parsed.text, parsed.cursor, {
      char: getCurrentCardName(),
      user: getCurrentPersonaNameSafe(),
    });
    if (expanded.missing.length) {
      logWarn(`占位符 ${expanded.missing.map((k) => `{{${k}}}`).join('、')} 取不到对应名字，已原样注入`);
    }

    const mode = settings.injectMode;
    const ok = injectToInputBox(
      expanded.text,
      expanded.cursor,
      mode,
      SEPARATOR_MAP[settings.appendSeparator],
    );
    if (!ok) return;

    const prevUseCount = entry.useCount || 0;
    const prevLastUsedAt = entry.lastUsedAt || 0;
    entry.useCount = prevUseCount + 1;
    entry.lastUsedAt = Date.now();
    // 保存失败就把计数还原，免得内存里是新值、磁盘上是旧值，
    // 还被自动备份把没落盘的计数备走
    saveStore(state.pool).then((saved) => {
      if (saved) scheduleAutoBackup();
      else {
        entry.useCount = prevUseCount;
        entry.lastUsedAt = prevLastUsedAt;
      }
    });
    clearUndoBar();

    log(`注入「${entry.title || '（无标题）'}」：模式=${mode}，光标=${expanded.cursor}，内容=${JSON.stringify(expanded.text)}`);
    setStatus(`已注入：${entry.title || '（无标题）'}`);
    if (settings.autoCloseAfterInject) closePanel();
    else renderList();   // 面板还开着时刷新最近/频率排序与选中态
  }

  /* ==================== 样式 ==================== */

  const CSS_TEXT = `
#${PANEL_ID} {
  --rpt-bg: #1e2127;
  --rpt-card: #262a33;
  --rpt-hover: #2f3542;
  --rpt-fg: #e2dfd7;
  --rpt-muted: #8b93a7;
  --rpt-border: #383e4d;
  --rpt-accent: #7c5cff;
  --rpt-danger: #d9534f;
  /* kbd 用独立配色：深色主题下 muted 灰在深底上对比度不够 */
  --rpt-key: #333a47;
  --rpt-key-fg: #f0eee8;
  position: fixed;
  z-index: 99991;
  width: 420px;
  max-width: calc(100vw - 16px);
  max-height: min(560px, calc(100vh - 60px));
  display: flex;
  flex-direction: column;
  background: var(--rpt-bg);
  color: var(--rpt-fg);
  border: 1px solid var(--rpt-border);
  border-radius: 12px;
  box-shadow: 0 12px 40px rgba(0,0,0,.45);
  font: 13px/1.5 "Noto Sans SC","Segoe UI","Microsoft YaHei",sans-serif;
  overflow: hidden;
  box-sizing: border-box;
}
#${PANEL_ID}.rpt-light {
  --rpt-bg: #f5f5f7;
  --rpt-card: #ffffff;
  --rpt-hover: #ececf0;
  --rpt-fg: #2c2c2e;
  --rpt-muted: #6b7280;
  --rpt-border: #d9d9de;
  --rpt-key: #e6e6eb;
  --rpt-key-fg: #2c2c2e;
}
#${PANEL_ID}.rpt-hidden { display: none; }
#${PANEL_ID} * { box-sizing: border-box; }

#${PANEL_ID} .rpt-head {
  display: flex; align-items: center; gap: 8px;
  padding: 9px 10px; border-bottom: 1px solid var(--rpt-border);
  cursor: grab; user-select: none; flex: 0 0 auto;
}
#${PANEL_ID} .rpt-head.rpt-dragging { cursor: grabbing; }
#${PANEL_ID} .rpt-brand { font-weight: 600; white-space: nowrap; }
#${PANEL_ID} .rpt-tabs { display: flex; gap: 4px; flex: 1 1 auto; }
#${PANEL_ID} .rpt-tab {
  padding: 3px 9px; border-radius: 999px; cursor: pointer;
  border: 1px solid transparent; background: transparent;
  color: var(--rpt-muted); font: inherit; font-size: 12px; white-space: nowrap;
}
#${PANEL_ID} .rpt-tab:hover:not(:disabled) { background: var(--rpt-hover); }
#${PANEL_ID} .rpt-tab.rpt-active { background: var(--rpt-accent); color: #fff; }
#${PANEL_ID} .rpt-tab:disabled { opacity: .4; cursor: not-allowed; }
#${PANEL_ID} .rpt-head-actions { display: flex; gap: 2px; flex: 0 0 auto; }
#${PANEL_ID} .rpt-icon {
  width: 26px; height: 26px; display: flex; align-items: center; justify-content: center;
  border: none; background: transparent; color: var(--rpt-muted);
  border-radius: 6px; cursor: pointer; font-size: 14px; line-height: 1; padding: 0;
}
#${PANEL_ID} .rpt-icon:hover { background: var(--rpt-hover); color: var(--rpt-fg); }

#${PANEL_ID} .rpt-notice {
  flex: 0 0 auto; padding: 6px 10px; font-size: 12px;
  color: var(--rpt-fg); background: var(--rpt-card);
  border-bottom: 1px solid var(--rpt-border); line-height: 1.7;
}
#${PANEL_ID} .rpt-search-row { padding: 8px 10px; border-bottom: 1px solid var(--rpt-border); flex: 0 0 auto; }
#${PANEL_ID} .rpt-search {
  width: 100%; padding: 6px 10px; border-radius: 8px; font: inherit;
  background: var(--rpt-card); color: var(--rpt-fg);
  border: 1px solid var(--rpt-border); outline: none;
}
#${PANEL_ID} .rpt-search:focus { border-color: var(--rpt-accent); }

#${PANEL_ID} .rpt-chips {
  flex: 0 0 auto; display: flex; gap: 4px; flex-wrap: wrap;
  padding: 6px 10px; border-bottom: 1px solid var(--rpt-border);
}
#${PANEL_ID} .rpt-chip {
  padding: 2px 9px; border-radius: 999px; cursor: pointer;
  border: 1px solid var(--rpt-border); background: transparent;
  color: var(--rpt-muted); font: inherit; font-size: 12px; white-space: nowrap;
  transition: background-color .12s, color .12s;
}
#${PANEL_ID} .rpt-chip:hover { background: var(--rpt-hover); color: var(--rpt-fg); }
#${PANEL_ID} .rpt-chip.rpt-active { background: var(--rpt-accent); border-color: transparent; color: #fff; }
#${PANEL_ID} .rpt-chip:focus-visible, #${PANEL_ID} .rpt-tab:focus-visible,
#${PANEL_ID} .rpt-btn:focus-visible, #${PANEL_ID} .rpt-icon:focus-visible {
  outline: 2px solid var(--rpt-accent); outline-offset: 1px;
}

#${PANEL_ID} .rpt-list { flex: 1 1 auto; overflow-y: auto; padding: 6px; overscroll-behavior: contain; }
#${PANEL_ID} .rpt-item {
  display: flex; align-items: center; gap: 8px;
  padding: 8px 10px; border-radius: 8px; cursor: pointer;
  border: 1px solid transparent;
}
#${PANEL_ID} .rpt-item:hover { background: var(--rpt-hover); border-color: var(--rpt-border); }
#${PANEL_ID} .rpt-item.rpt-flash { background: var(--rpt-accent); }
/* 键盘导航选中态：左边一条强调色 + 底色，和单纯 hover 区分开 */
#${PANEL_ID} .rpt-item.rpt-selected {
  background: var(--rpt-hover); border-color: var(--rpt-accent);
  box-shadow: inset 3px 0 0 var(--rpt-accent);
}
#${PANEL_ID} .rpt-group-tag {
  margin-left: 6px; padding: 0 5px; border-radius: 4px; font-size: 10.5px;
  font-weight: 400; background: var(--rpt-key); color: var(--rpt-muted);
  vertical-align: 1px;
}
#${PANEL_ID} .rpt-item-main { flex: 1 1 auto; min-width: 0; }
#${PANEL_ID} .rpt-item-title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${PANEL_ID} .rpt-item-desc {
  font-size: 12px; color: var(--rpt-muted); margin-top: 1px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
#${PANEL_ID} .rpt-item-actions { display: flex; gap: 2px; flex: 0 0 auto; opacity: 0; transition: opacity .12s; }
#${PANEL_ID} .rpt-item:hover .rpt-item-actions,
#${PANEL_ID} .rpt-item.rpt-selected .rpt-item-actions { opacity: 1; }
/* 置顶按钮：已置顶的常显（当状态标记用），未置顶的跟其他操作一起 hover 才显 */
#${PANEL_ID} .rpt-item-actions .rpt-pin { opacity: .45; filter: grayscale(1); }
#${PANEL_ID} .rpt-item.rpt-pinned .rpt-item-actions { opacity: 1; }
#${PANEL_ID} .rpt-item.rpt-pinned .rpt-pin { opacity: 1; filter: none; }

#${PANEL_ID} .rpt-undo {
  flex: 0 0 auto; display: flex; align-items: center; gap: 8px;
  padding: 7px 10px; font-size: 12px;
  background: var(--rpt-card); border-top: 1px solid var(--rpt-border);
}
#${PANEL_ID} .rpt-undo-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${PANEL_ID} .rpt-item-actions .rpt-icon { width: 24px; height: 24px; font-size: 13px; }
#${PANEL_ID} .rpt-item-actions .rpt-del:hover { background: var(--rpt-danger); color: #fff; }
#${PANEL_ID} .rpt-empty { padding: 26px 16px; text-align: center; color: var(--rpt-muted); font-size: 12px; line-height: 1.9; }
#${PANEL_ID} .rpt-empty kbd, #${PANEL_ID} .rpt-notice kbd {
  background: var(--rpt-key); color: var(--rpt-key-fg);
  border: 1px solid var(--rpt-border); border-radius: 4px;
  padding: 0 5px; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 12px;
}

#${PANEL_ID} .rpt-foot {
  flex: 0 0 auto; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  padding: 7px 10px; border-top: 1px solid var(--rpt-border);
  font-size: 12px; color: var(--rpt-muted);
}
#${PANEL_ID} .rpt-status { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 60px; }
#${PANEL_ID} .rpt-foot .rpt-btn { flex: 0 0 auto; }
#${PANEL_ID} .rpt-btn.rpt-btn-danger {
  background: var(--rpt-danger); border-color: transparent; color: #fff;
}

/* 折叠工具类。必须带 !important：
   它和被折叠元素的样式优先级相同（都是 1 个 id + 1 个 class），谁写在后面谁赢。
   之前没加 !important，而 .rpt-logs 恰好写在它后面且设了 display: flex，
   于是折叠类名加上了也看不到效果——日志区展开后关不掉。 */
#${PANEL_ID} .rpt-collapsed { display: none !important; }

#${PANEL_ID} .rpt-logs {
  flex: 0 0 auto; border-top: 1px solid var(--rpt-border);
  background: var(--rpt-card);
  max-height: 220px; display: flex; flex-direction: column;
}
#${PANEL_ID} .rpt-logs-head {
  display: flex; align-items: center; gap: 6px;
  padding: 5px 10px; font-size: 12px; color: var(--rpt-muted);
}
#${PANEL_ID} .rpt-logs-title { flex: 1 1 auto; font-weight: 600; }
#${PANEL_ID} .rpt-logs-head .rpt-btn { font-size: 11px; padding: 2px 8px; }
#${PANEL_ID} .rpt-logs-body {
  overflow-y: auto; padding: 0 10px 8px;
  font: 11.5px/1.6 ui-monospace, "Cascadia Mono", Consolas, monospace;
}
#${PANEL_ID} .rpt-log { display: flex; gap: 6px; padding: 1px 0; word-break: break-word; }
#${PANEL_ID} .rpt-log-time { flex: 0 0 auto; color: var(--rpt-muted); }
#${PANEL_ID} .rpt-log-msg { flex: 1 1 auto; min-width: 0; }
#${PANEL_ID} .rpt-log-warn .rpt-log-msg { color: #d9a441; }
#${PANEL_ID} .rpt-log-error .rpt-log-msg { color: var(--rpt-danger); }
#${PANEL_ID} .rpt-log-empty { color: var(--rpt-muted); }

#${PANEL_ID} .rpt-btn {
  padding: 4px 10px; border-radius: 6px; cursor: pointer; font: inherit; font-size: 12px;
  background: var(--rpt-card); color: var(--rpt-fg); border: 1px solid var(--rpt-border);
}
#${PANEL_ID} .rpt-btn:hover { background: var(--rpt-hover); }
#${PANEL_ID} .rpt-btn:disabled { opacity: .5; cursor: default; }
#${PANEL_ID} .rpt-btn.rpt-primary { background: var(--rpt-accent); border-color: transparent; color: #fff; }
#${PANEL_ID} .rpt-btn.rpt-danger { background: var(--rpt-danger); border-color: transparent; color: #fff; }

#${BALL_ID} {
  position: fixed; z-index: 999990;
  width: 46px; height: 46px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  font-size: 21px; line-height: 1;
  background: rgba(15,23,42,.92); color: #fff;
  border: 1px solid rgba(255,255,255,.2);
  box-shadow: 0 4px 14px rgba(0,0,0,.4);
  cursor: grab; user-select: none; touch-action: none;
}
#${BALL_ID}.rpt-dragging { cursor: grabbing; }

.rpt-modal-mask {
  position: fixed; inset: 0; z-index: 99999;
  background: rgba(0,0,0,.5);
  display: flex; align-items: center; justify-content: center;
}
.rpt-modal {
  --rpt-bg: #1e2127;
  --rpt-card: #262a33;
  --rpt-hover: #2f3542;
  --rpt-fg: #e2dfd7;
  --rpt-muted: #8b93a7;
  --rpt-border: #383e4d;
  --rpt-accent: #7c5cff;
  --rpt-danger: #d9534f;
  --rpt-key: #333a47;
  --rpt-key-fg: #f0eee8;
  width: min(560px, 94vw); max-height: 88vh; overflow: auto;
  background: var(--rpt-bg); color: var(--rpt-fg);
  border: 1px solid var(--rpt-border); border-radius: 12px;
  padding: 16px 18px;
  box-shadow: 0 16px 48px rgba(0,0,0,.55);
  font: 13px/1.55 "Noto Sans SC","Segoe UI","Microsoft YaHei",sans-serif;
  box-sizing: border-box;
}
.rpt-modal.rpt-light {
  --rpt-bg: #f5f5f7;
  --rpt-card: #ffffff;
  --rpt-hover: #ececf0;
  --rpt-fg: #2c2c2e;
  --rpt-muted: #6b7280;
  --rpt-border: #d9d9de;
  --rpt-key: #e6e6eb;
  --rpt-key-fg: #2c2c2e;
}
.rpt-modal * { box-sizing: border-box; }
.rpt-modal h3 { margin: 0 0 14px; font-size: 15px; font-weight: 600; }
.rpt-modal .rpt-field { margin-bottom: 12px; }
.rpt-modal .rpt-label { display: block; font-size: 12px; color: var(--rpt-muted); margin-bottom: 4px; }
.rpt-modal .rpt-input, .rpt-modal .rpt-textarea {
  width: 100%; padding: 7px 10px; border-radius: 8px; font: inherit;
  background: var(--rpt-card); color: var(--rpt-fg);
  border: 1px solid var(--rpt-border); outline: none;
}
.rpt-modal .rpt-textarea { min-height: 88px; resize: vertical; line-height: 1.5; }
.rpt-modal .rpt-input:focus, .rpt-modal .rpt-textarea:focus { border-color: var(--rpt-accent); }
.rpt-modal .rpt-hint { font-size: 11.5px; color: var(--rpt-muted); margin-top: 5px; }
.rpt-modal kbd {
  background: var(--rpt-key); color: var(--rpt-key-fg);
  border: 1px solid var(--rpt-border); border-radius: 4px;
  padding: 0 5px; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 12px;
}
.rpt-modal .rpt-preview {
  margin-top: 8px; padding: 8px 10px; border-radius: 8px;
  background: var(--rpt-card); border: 1px dashed var(--rpt-border);
  font-size: 12.5px; word-break: break-all; white-space: pre-wrap;
}
.rpt-modal .rpt-caret {
  display: inline-block; width: 2px; height: 1.05em; vertical-align: -.15em;
  background: var(--rpt-accent); animation: rpt-blink 1s steps(1) infinite;
}
@keyframes rpt-blink { 50% { opacity: 0; } }
.rpt-modal .rpt-actions {
  display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px;
}
.rpt-modal .rpt-actions.rpt-split { justify-content: space-between; }
.rpt-modal .rpt-btn {
  padding: 6px 14px; border-radius: 7px; cursor: pointer; font: inherit;
  background: var(--rpt-card); color: var(--rpt-fg); border: 1px solid var(--rpt-border);
}
.rpt-modal .rpt-btn:hover { background: var(--rpt-hover); }
.rpt-modal .rpt-btn:disabled { opacity: .5; cursor: default; }
.rpt-modal .rpt-btn.rpt-primary { background: var(--rpt-accent); border-color: transparent; color: #fff; }
.rpt-modal .rpt-btn.rpt-danger { background: var(--rpt-danger); border-color: transparent; color: #fff; }
.rpt-modal .rpt-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.rpt-modal .rpt-row label { flex: 1 1 auto; }
.rpt-modal select.rpt-input { cursor: pointer; }
.rpt-modal .rpt-check-list {
  max-height: 320px; overflow-y: auto; overscroll-behavior: contain; margin-top: 8px;
  border: 1px solid var(--rpt-border); border-radius: 8px; padding: 4px;
}
.rpt-modal .rpt-check-item {
  display: flex; align-items: flex-start; gap: 8px;
  padding: 6px 8px; border-radius: 6px; cursor: pointer;
}
.rpt-modal .rpt-check-item:hover { background: var(--rpt-hover); }
.rpt-modal .rpt-check-item.rpt-exists { opacity: .5; cursor: not-allowed; }
.rpt-modal .rpt-check-item input { margin-top: 3px; flex: 0 0 auto; }
.rpt-modal .rpt-check-main { min-width: 0; flex: 1 1 auto; }
.rpt-modal .rpt-check-name { font-weight: 600; }
.rpt-modal .rpt-check-preview {
  font-size: 11.5px; color: var(--rpt-muted); margin-top: 1px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.rpt-modal .rpt-lib-group {
  font-size: 11.5px; color: var(--rpt-muted); font-weight: 600;
  padding: 8px 8px 4px; letter-spacing: .04em;
}
.rpt-modal .rpt-lib-group:first-child { padding-top: 4px; }
.rpt-modal .rpt-lib-sample {
  display: inline-block; margin-left: 6px; padding: 0 5px;
  background: var(--rpt-key); color: var(--rpt-key-fg);
  border-radius: 4px; font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;
  font-size: 11px; white-space: pre;
}
.rpt-modal .rpt-tag {
  margin-left: 6px; padding: 0 5px; border-radius: 4px; font-size: 10.5px;
  font-weight: 400; background: var(--rpt-key); color: var(--rpt-muted);
}
.rpt-modal .rpt-danger-zone {
  border: 1px solid var(--rpt-danger); border-radius: 8px;
  padding: 10px 12px; margin-top: 4px;
}
.rpt-modal .rpt-danger-zone .rpt-hint { margin-top: 8px; }
.rpt-modal .rpt-tabs { display: flex; gap: 6px; margin-bottom: 12px; }
.rpt-modal .rpt-tab {
  padding: 4px 12px; border-radius: 999px; cursor: pointer; font: inherit; font-size: 12.5px;
  background: var(--rpt-card); color: var(--rpt-muted); border: 1px solid var(--rpt-border);
}
.rpt-modal .rpt-tab.rpt-active { background: var(--rpt-accent); color: #fff; border-color: transparent; }
`;

  function detectDark() {
    // 酒馆没有明暗类名，改为计算背景色亮度
    try {
      const body = doc.body;
      if (body && (body.classList.contains('dark') || doc.documentElement.classList.contains('dark'))) return true;
      let node = body;
      for (let i = 0; i < 4 && node; i++) {
        const bg = host.getComputedStyle(node).backgroundColor;
        const m = bg && bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\)/);
        if (m && (m[4] === undefined || parseFloat(m[4]) > 0.5)) {
          const lum = (0.2126 * +m[1] + 0.7152 * +m[2] + 0.0722 * +m[3]) / 255;
          return lum < 0.55;
        }
        node = node.parentElement || doc.documentElement;
      }
    } catch (e) { /* ignore */ }
    return true;
  }

  function injectStyles() {
    let style = doc.getElementById(STYLE_ID);
    if (!style) {
      style = doc.createElement('style');
      style.id = STYLE_ID;
      doc.head.appendChild(style);
    }
    style.textContent = CSS_TEXT;
  }

  const isLight = () => settings.theme === 'light' || (settings.theme !== 'dark' && !detectDark());

  function applyTheme(node) {
    if (!node) return;
    node.classList.toggle('rpt-light', isLight());
  }

  /* ==================== 弹窗 ==================== */
  /* __MODAL_SLICE_START__ */

  let modalSeq = 0;              // 弹窗令牌自增源

  /**
   * 弹出弹窗。
   *
   * 关于令牌：`closeModal()` 只关「令牌匹配」的那一个弹窗。
   * 原因是一个真实踩过的时序坑——按钮处理器里 `await b.onClick()` 之后才调
   * closeModal，而 onClick 里 resolve 的 Promise 续体是更早入队的微任务，
   * 于是续体可能已经弹出了下一个弹窗、`state.openModalEl` 已经指向新弹窗，
   * 这时无令牌的 closeModal 会把**新弹窗**关掉。串联确认（清空数据的三次确认）
   * 正是这种模式，表现为"点继续等于取消"。
   */
  function showModal({ title, contentEl, buttons, wide, onClose }) {
    closeModal();
    const token = ++modalSeq;
    const box = el('div', { class: 'rpt-modal' }, [
      el('h3', { text: title }),
      contentEl || null,
    ]);
    if (wide) box.style.width = 'min(720px, 96vw)';

    const actions = el('div', { class: 'rpt-actions' });
    const buttonList = buttons || [];
    const btnEls = [];
    for (const b of buttonList) {
      const btn = el('button', {
        class: `rpt-btn${b.primary ? ' rpt-primary' : ''}${b.danger ? ' rpt-danger' : ''}`,
        text: b.text,
        type: 'button',
      });
      btn.addEventListener('click', async () => {
        // 异步回调期间禁用整组按钮：否则双击「保存」会跑两遍回调，
        // 新建条目时就会生成两条（"徐渭" 和 "徐渭 2"）
        if (btn.disabled) return;
        for (const s of btnEls) s.disabled = true;
        let ok = true;
        try {
          if (b.onClick) {
            ok = (await b.onClick()) !== false;
          }
        } catch (e) {
          logError('弹窗按钮回调出错', e);
          ok = false;
        } finally {
          // 回调里可能已经把这个弹窗换掉了（如导入流程），
          // 恢复 detached 按钮的状态无害，所以不做额外判断
          for (const s of btnEls) s.disabled = false;
        }
        if (ok !== false) closeModal(token);
      });
      btnEls.push(btn);
      actions.appendChild(btn);
    }
    // 按钮为空时不渲染操作行（面板自带操作行的弹窗用这个分支）
    if (buttonList.length) box.appendChild(actions);

    const mask = el('div', { class: 'rpt-modal-mask' }, box);
    mask.addEventListener('mousedown', (e) => { if (e.target === mask) closeModal(token); });
    doc.body.appendChild(mask);
    applyTheme(box);
    state.openModalEl = mask;
    state.openModalToken = token;
    state.openModalOnClose = typeof onClose === 'function' ? onClose : null;
    return mask;
  }

  /**
   * 关闭弹窗。
   * @param {number} [token] 只关这一个；不传则关当前弹窗（用于"替换"场景）
   */
  function closeModal(token) {
    // 容错：closeModal 有时被当作事件处理器直接绑定（`onclick: closeModal`），
    // 那样第一个参数是 MouseEvent 而不是令牌。不认成令牌，按"关当前弹窗"处理。
    if (typeof token !== 'number') token = undefined;
    if (!state.openModalEl) return;
    if (token !== undefined && token !== state.openModalToken) return;
    const cb = state.openModalOnClose;
    state.openModalEl.remove();
    state.openModalEl = null;
    state.openModalToken = 0;
    state.openModalOnClose = null;
    if (cb) {
      try { cb(); } catch (e) { /* ignore */ }
    }
  }

  const modalOpen = () => !!state.openModalEl;

  /**
   * Promise 化的确认框。返回 true 表示用户确认，false 表示取消/关闭。
   * 用于需要串联多次确认的危险操作。
   * @param {string|Array} message 正文；传数组时按 el() 的 children 拼接，可夹 el('b') 强调
   */
  function askConfirm(title, message, opts = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (v) => {
        if (settled) return;
        settled = true;
        resolve(v);
      };
      showModal({
        title,
        contentEl: el('div', { style: 'line-height:1.9;' }, message),
        onClose: () => finish(false),
        buttons: [
          { text: opts.cancelText || '取消', onClick: () => finish(false) },
          {
            text: opts.okText || '确定',
            danger: !!opts.danger,
            primary: !opts.danger,
            onClick: () => finish(true),
          },
        ],
      });
    });
  }
  /* __MODAL_SLICE_END__ */

  /* ==================== 面板 ==================== */

  function buildPanel() {
    const existing = doc.getElementById(PANEL_ID);
    if (existing) return existing;

    let searchTimer = null;

    const panel = el('div', { id: PANEL_ID, class: 'rpt-hidden' });

    const head = el('div', { class: 'rpt-head' }, [
      el('span', { class: 'rpt-brand', text: '🐧 企鹅提词板' }),
      el('div', { class: 'rpt-tabs' }, [
        el('button', { class: 'rpt-tab', dataset: { pool: 'card' }, type: 'button' }),
        el('button', { class: 'rpt-tab', dataset: { pool: 'global' }, type: 'button' }),
      ]),
      el('div', { class: 'rpt-head-actions' }, [
        el('button', { class: 'rpt-icon', title: '新建条目', text: '＋', dataset: { act: 'add' }, type: 'button' }),
        el('button', { class: 'rpt-icon', title: '设置', text: '⚙', dataset: { act: 'settings' }, type: 'button' }),
        el('button', { class: 'rpt-icon', title: '关闭', text: '✕', dataset: { act: 'close' }, type: 'button' }),
      ]),
    ]);

    const searchRow = el('div', { class: 'rpt-search-row' }, [
      el('input', { class: 'rpt-search', placeholder: '🔍 搜索标题、描述或分组…', type: 'text' }),
    ]);

    // 分组筛选 chips（没有分组时整行隐藏，见 renderGroupChips）
    const chipsRow = el('div', { class: 'rpt-chips rpt-collapsed' });

    const list = el('div', { class: 'rpt-list' });

    // 删除撤销条：单条删除后出现约 6 秒（见 showUndoBar）
    const undoBar = el('div', { class: 'rpt-undo rpt-collapsed' }, [
      el('span', { class: 'rpt-undo-text' }),
      el('button', { class: 'rpt-btn', text: '撤销', dataset: { act: 'undoDelete' }, type: 'button' }),
    ]);

    // 运行日志区：默认折叠，排查问题时展开，可复制给作者
    const logBox = el('div', { class: 'rpt-logs rpt-collapsed' }, [
      el('div', { class: 'rpt-logs-head' }, [
        el('span', { class: 'rpt-logs-title', text: '运行日志' }),
        el('button', { class: 'rpt-btn', text: '复制', dataset: { act: 'copyLogs' }, type: 'button' }),
        el('button', { class: 'rpt-btn', text: '清空', dataset: { act: 'clearLogs' }, type: 'button' }),
      ]),
      el('div', { class: 'rpt-logs-body' }),
    ]);

    const logBtn = el('button', { class: 'rpt-btn', text: '日志', dataset: { act: 'toggleLogs' }, type: 'button' });

    const foot = el('div', { class: 'rpt-foot' }, [
      el('span', { class: 'rpt-status', text: '就绪' }),
      logBtn,
      el('button', { class: 'rpt-btn', text: '预设库', dataset: { act: 'library' }, type: 'button' }),
      el('button', { class: 'rpt-btn', text: '批量导入', dataset: { act: 'import' }, type: 'button' }),
    ]);

    panel.appendChild(head);
    panel.appendChild(searchRow);
    panel.appendChild(chipsRow);
    panel.appendChild(list);
    panel.appendChild(undoBar);
    panel.appendChild(logBox);
    panel.appendChild(foot);
    doc.body.appendChild(panel);

    // 拖动
    makeDraggable(panel, head, (pos) => {
      settings.panelPosition = pos;
      saveStore('global');
    });

    // 头部按钮
    head.querySelector('.rpt-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.rpt-tab');
      if (!btn || btn.disabled) return;
      state.pool = btn.dataset.pool;
      state.poolPinned = true;
      state.keyword = '';
      state.groupFilter = null;
      state.selectedId = null;
      clearTimeout(searchTimer);          // 取消挂起的搜索防抖，否则旧关键词会被写回来
      const s = panel.querySelector('.rpt-search');
      if (s) s.value = '';
      renderAll();
    });

    const handleAct = (act) => {
      if (act === 'add') openEntryEditor(null);
      else if (act === 'import') openImportDialog();
      else if (act === 'library') openLibraryDialog();
      else if (act === 'settings') openSettings();
      else if (act === 'close') closePanel();
      else if (act === 'undoDelete') void undoDelete();
      else if (act === 'toggleLogs') toggleLogs();
      else if (act === 'copyLogs') {
        // 成功提示只在复制确认成功后发；失败时状态栏报失败，不能留着"已复制"
        copyToClipboard(logsToText(), () => setStatus('日志复制失败，请手动复制')).then((ok) => {
          if (!ok) return;
          setStatus('日志已复制到剪贴板');
          toast('日志已复制', 'success');
        });
      } else if (act === 'clearLogs') {
        logs.length = 0;
        logErrorCount = 0;
        pushLog('info', '日志已清空');
      }
    };

    head.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (btn) handleAct(btn.dataset.act);
    });

    foot.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (btn) handleAct(btn.dataset.act);
    });

    logBox.querySelector('.rpt-logs-head').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (btn) handleAct(btn.dataset.act);
    });

    undoBar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (btn) handleAct(btn.dataset.act);
    });

    // 分组 chips（事件委托；data-group 为空串表示未分组，缺失表示全部）
    chipsRow.addEventListener('click', (e) => {
      const chip = e.target.closest('.rpt-chip');
      if (!chip) return;
      state.groupFilter = chip.dataset.group === undefined ? null : chip.dataset.group;
      state.selectedId = null;
      renderList();
    });

    // 搜索（防抖；searchTimer 在页签切换时会被清掉）
    searchRow.querySelector('.rpt-search').addEventListener('input', (e) => {
      const v = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.keyword = v; renderList(); }, 120);
    });

    // 列表点击（事件委托）
    list.addEventListener('click', (e) => {
      const item = e.target.closest('.rpt-item');
      if (!item) return;
      const id = item.dataset.id;
      const actBtn = e.target.closest('[data-act]');
      if (actBtn) {
        e.stopPropagation();
        if (actBtn.dataset.act === 'edit') openEntryEditor(id);
        else if (actBtn.dataset.act === 'del') confirmDelete(id);
        else if (actBtn.dataset.act === 'pin') void togglePin(id);
        return;
      }
      const entry = currentEntries().find((x) => x.id === id);
      if (entry) injectEntry(entry);
    });

    // 鼠标划过哪条，键盘选中态就跟到哪条，免得两种导航各记各的
    list.addEventListener('mouseover', (e) => {
      const item = e.target.closest && e.target.closest('.rpt-item');
      if (!item || item.dataset.id === state.selectedId) return;
      state.selectedId = item.dataset.id;
      list.querySelectorAll('.rpt-item').forEach((n) => {
        n.classList.toggle('rpt-selected', n.dataset.id === state.selectedId);
      });
    });

    applyTheme(panel);
    return panel;
  }

  function renderTabs() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const cardBtn = panel.querySelector('.rpt-tab[data-pool="card"]');
    const globalBtn = panel.querySelector('.rpt-tab[data-pool="global"]');
    const cardCount = cardStore ? cardStore.entries.length : 0;
    const globalCount = globalStore ? globalStore.entries.length : 0;

    cardBtn.textContent = `本卡 ${cardCount}`;
    globalBtn.textContent = `通用 ${globalCount}`;
    cardBtn.disabled = !cardStore;
    cardBtn.title = cardStore ? '当前角色卡的条目（随角色卡导出）' : '没有打开角色卡';
    globalBtn.title = '跨角色卡通用的条目（随用户存档）';

    cardBtn.classList.toggle('rpt-active', state.pool === 'card');
    globalBtn.classList.toggle('rpt-active', state.pool === 'global');

    // 没有角色卡时给一行常驻提示（页签置灰容易被忽略）
    let notice = panel.querySelector('.rpt-notice');
    if (!cardStore) {
      if (!notice) {
        notice = el('div', { class: 'rpt-notice', text: '没有打开角色卡，只能看到「通用」条目' });
        panel.insertBefore(notice, panel.querySelector('.rpt-search-row'));
      }
    } else if (notice) {
      notice.remove();
    }
  }

  /** 分组筛选 chips：池里有分组（或正筛着分组）时才显示整行 */
  function renderGroupChips() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const row = panel.querySelector('.rpt-chips');
    if (!row) return;
    const entries = currentEntries();
    const groups = entryGroups(entries);
    // 当前筛选的分组已被删光时自动回到「全部」，免得对着空列表发呆
    if (state.groupFilter && !groups.includes(state.groupFilter)) state.groupFilter = null;
    if (!groups.length && state.groupFilter == null) {
      row.classList.add('rpt-collapsed');
      row.textContent = '';
      return;
    }
    row.classList.remove('rpt-collapsed');
    row.textContent = '';
    const countOf = (g) => entries.filter((e) => (typeof e.group === 'string' ? e.group.trim() : '') === g).length;
    const mkChip = (label, value) => {
      const chip = el('button', {
        class: `rpt-chip${state.groupFilter === value ? ' rpt-active' : ''}`,
        text: label,
        type: 'button',
      });
      if (value != null) chip.dataset.group = value;
      return chip;
    };
    row.appendChild(mkChip(`全部 ${entries.length}`, null));
    for (const g of groups) row.appendChild(mkChip(`${g} ${countOf(g)}`, g));
    if (countOf('')) row.appendChild(mkChip(`未分组 ${countOf('')}`, ''));
  }

  function renderList() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    renderGroupChips();
    const list = panel.querySelector('.rpt-list');
    list.textContent = '';
    state.visibleIds = [];

    if (!currentStore()) {
      list.appendChild(el('div', { class: 'rpt-empty' }, [
        '当前没有打开角色卡，看不到「本卡」条目。',
        el('br'),
        '可以切到「通用」页签，或先打开一张角色卡。',
      ]));
      return;
    }

    // 流水线：搜索 → 分组筛选 → 排序（置顶永远在前）
    const entries = sortEntries(
      filterByGroup(filterEntries(currentEntries(), state.keyword), state.groupFilter),
      settings.sortMode,
    );
    state.visibleIds = entries.map((e) => e.id);
    if (!state.visibleIds.includes(state.selectedId)) {
      state.selectedId = state.visibleIds.length ? state.visibleIds[0] : null;
    }
    if (!entries.length) {
      const isFiltering = !!String(state.keyword || '').trim() || state.groupFilter != null;
      list.appendChild(el('div', { class: 'rpt-empty' }, isFiltering ? [
        '没有匹配的条目。',
      ] : [
        '这里还没有条目。',
        el('br'),
        '点右上角 ',
        el('kbd', { text: '＋' }),
        ' 新建一条，或点底部的「预设库」挑几个常用格式。',
        el('br'),
        '「批量导入」的「NPC列表」能把世界书自带的、开场白和聊天里登场的 NPC 一起列出来，也可以直接粘贴名字列表。',
        el('br'),
        '在注入内容里写 ',
        el('kbd', { text: '|' }),
        ' 可以指定光标落点。',
      ]));
      return;
    }

    for (const entry of entries) {
      const item = el('div', {
        class: `rpt-item${entry.pinned ? ' rpt-pinned' : ''}${entry.id === state.selectedId ? ' rpt-selected' : ''}`,
        dataset: { id: entry.id },
      }, [
        el('div', { class: 'rpt-item-main' }, [
          el('div', { class: 'rpt-item-title' }, [
            entry.title || '（无标题）',
            entry.group ? el('span', { class: 'rpt-group-tag', text: entry.group }) : null,
          ]),
          entry.desc ? el('div', { class: 'rpt-item-desc', title: entry.desc, text: entry.desc }) : null,
        ]),
        el('div', { class: 'rpt-item-actions' }, [
          el('button', {
            class: 'rpt-icon rpt-pin',
            title: entry.pinned ? '取消置顶' : '置顶',
            text: '📌',
            dataset: { act: 'pin' },
            type: 'button',
          }),
          el('button', { class: 'rpt-icon', title: '编辑', text: '✎', dataset: { act: 'edit' }, type: 'button' }),
          el('button', { class: 'rpt-icon rpt-del', title: '删除', text: '×', dataset: { act: 'del' }, type: 'button' }),
        ]),
      ]);
      list.appendChild(item);
    }
  }

  /** 置顶/取消置顶 */
  async function togglePin(id) {
    const store = currentStore();
    if (!store) return;
    const entry = store.entries.find((x) => x.id === id);
    if (!entry) return;
    const next = !entry.pinned;
    const res = await mutateStore(state.pool, (live) => {
      const target = live.entries.find((x) => x.id === id);
      if (!target) throw new Error('条目已不存在，可能已被删除');
      target.pinned = next;
    });
    if (res.ok) {
      renderList();
      setStatus(next ? `已置顶：${entry.title}` : `已取消置顶：${entry.title}`);
    }
  }

  /* ---------- 删除撤销 ---------- */
  // undoGuard: 删除/撤销自身走 mutateStore 时挡住「新操作清撤销条」的逻辑
  let undoGuard = false;
  let undoState = null;   // { pool, entry, index, timer }

  function clearUndoBar() {
    if (undoState && undoState.timer) clearTimeout(undoState.timer);
    undoState = null;
    const panel = doc.getElementById(PANEL_ID);
    const bar = panel && panel.querySelector('.rpt-undo');
    if (bar) bar.classList.add('rpt-collapsed');
  }

  function showUndoBar(pool, entry, index) {
    clearUndoBar();
    const panel = doc.getElementById(PANEL_ID);
    const bar = panel && panel.querySelector('.rpt-undo');
    if (!bar) return;
    const text = bar.querySelector('.rpt-undo-text');
    if (text) text.textContent = `已删除「${entry.title || '（无标题）'}」`;
    bar.classList.remove('rpt-collapsed');
    undoState = {
      pool,
      entry: JSON.parse(JSON.stringify(entry)),
      index,
      timer: setTimeout(clearUndoBar, 6000),
    };
  }

  async function undoDelete() {
    if (!undoState) return;
    const { pool, entry, index } = undoState;
    clearUndoBar();
    undoGuard = true;
    try {
      const res = await mutateStore(pool, (live) => {
        if (live.entries.some((x) => x.id === entry.id)) return;
        const at = clamp(index, 0, live.entries.length);
        live.entries.splice(at, 0, normalizeEntry(entry));
      });
      if (res.ok) {
        renderAll();
        setStatus(`已恢复：${entry.title || '（无标题）'}`);
      }
    } finally {
      undoGuard = false;
    }
  }

  function renderAll() {
    renderTabs();
    renderList();
  }

  function setStatus(text) {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const node = panel.querySelector('.rpt-status');
    if (node) node.textContent = text;
  }

  /**
   * 重绘日志区。会在任何时刻被 pushLog 调用（包括面板还没建的时候），
   * 所以这里必须容忍"节点不存在"。
   */
  function renderLogs() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const body = panel.querySelector('.rpt-logs-body');
    if (!body) return;

    // 只渲染尾部若干条，避免日志长了之后每次重绘都卡
    const shown = logs.slice(-80);
    const frag = doc.createDocumentFragment();
    for (const entry of shown) {
      frag.appendChild(el('div', { class: `rpt-log rpt-log-${entry.level}` }, [
        el('span', { class: 'rpt-log-time', text: entry.time }),
        el('span', { class: 'rpt-log-msg', text: entry.msg }),
      ]));
    }
    body.textContent = '';
    if (!shown.length) {
      body.appendChild(el('div', { class: 'rpt-log rpt-log-empty', text: '（还没有日志）' }));
    } else {
      body.appendChild(frag);
      body.scrollTop = body.scrollHeight;   // 滚到底部看最新
    }

    // 有未查看的错误时，把「日志」按钮标红
    const btn = panel.querySelector('[data-act="toggleLogs"]');
    if (btn) {
      const hasErr = logErrorCount > 0;
      btn.classList.toggle('rpt-btn-danger', hasErr);
      btn.textContent = hasErr ? `日志 (${logErrorCount})` : '日志';
    }
  }

  /** 把日志拼成可粘贴的纯文本 */
  function logsToText() {
    const header = [
      `企鹅提词板 v${SCRIPT_VERSION}`,
      `导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      `环境：SillyTavern ${safeVersion('getTavernVersion')} / 酒馆助手 ${safeVersion('getTavernHelperVersion')}`,
      `条目：本卡 ${cardStore ? cardStore.entries.length : '不可用'} 条，通用 ${globalStore ? globalStore.entries.length : '?'} 条`,
      `设置：注入方式=${settings.injectMode}，分隔符=${settings.appendSeparator}，自动收起=${settings.autoCloseAfterInject}，排序=${settings.sortMode}，快捷键=${settings.hotkey}，自动备份=${settings.autoBackup}，AI提取=${settings.aiNpcExtract}`,
      `日志 ${logs.length} 条：`,
      '',
    ].join('\n');
    return header + logs.map((e) => `[${e.time}] [${e.level}] ${e.msg}`).join('\n');
  }

  function safeVersion(fnName) {
    try {
      const fn = G(fnName);
      return fn ? (fn() || '未知') : '未知';
    } catch (e) {
      return '未知';
    }
  }

  function toggleLogs() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const box = panel.querySelector('.rpt-logs');
    if (!box) return;
    const collapsed = box.classList.toggle('rpt-collapsed');
    if (!collapsed) {
      logErrorCount = 0;         // 展开就算看过了
      renderLogs();
    }
    // 展开后重新夹一下面板位置，避免超出视口
    const p = doc.getElementById(PANEL_ID);
    if (p && !collapsed) {
      p.style.top = clamp(parseFloat(p.style.top) || 8, 8, Math.max(8, host.innerHeight - p.offsetHeight - 8)) + 'px';
    }
  }

  function applyPanelPosition() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const w = panel.offsetWidth || 420;
    const h = panel.offsetHeight || 480;

    const saved = settings.panelPosition;
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      panel.style.left = clamp(saved.x, 8, Math.max(8, host.innerWidth - w - 8)) + 'px';
      panel.style.top = clamp(saved.y, 8, Math.max(8, host.innerHeight - h - 8)) + 'px';
      return;
    }

    let left = clamp(Math.round((host.innerWidth - w) / 2), 8, Math.max(8, host.innerWidth - w - 8));
    let top = clamp(Math.round((host.innerHeight - h) / 2), 8, Math.max(8, host.innerHeight - h - 8));

    const ta = findSendTextarea();
    if (ta) {
      try {
        const r = ta.getBoundingClientRect();
        left = clamp(Math.round(r.left + r.width / 2 - w / 2), 8, Math.max(8, host.innerWidth - w - 8));
        const above = Math.round(r.top - h - 10);
        top = above >= 8 ? above : clamp(Math.round(r.bottom + 10), 8, Math.max(8, host.innerHeight - h - 8));
      } catch (e) { /* ignore */ }
    }
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
  }

  function openPanel(force) {
    if (host[INSTANCE_KEY] !== TOKEN) {
      toast('检测到另一个企鹅提词板实例在运行，请到脚本库只保留一个', 'error');
      return;
    }
    // 同一次点击里刚被"点击外部"关掉时不立刻重开，让入口表现为开关切换。
    // 快捷键没有 mousedown 这一环，force 时绕过，免得快速连按没反应。
    if (!force && Date.now() - state.lastClosedAt < 400) return;

    buildPanel();
    const panel = doc.getElementById(PANEL_ID);
    panel.style.visibility = 'hidden';
    panel.classList.remove('rpt-hidden');
    applyTheme(panel);
    applyPanelPosition();
    renderAll();
    panel.style.visibility = '';
  }

  function closePanel() {
    const panel = doc.getElementById(PANEL_ID);
    if (panel) panel.classList.add('rpt-hidden');
    state.lastClosedAt = Date.now();
  }

  const panelOpen = () => {
    const panel = doc.getElementById(PANEL_ID);
    return !!(panel && !panel.classList.contains('rpt-hidden'));
  };

  function togglePanel(force) {
    // 注意：togglePanel 也被直接当事件处理器绑定，参数可能是 Event，只认 true
    if (panelOpen()) closePanel();
    else openPanel(force === true);
  }

  /* ==================== 拖动 ==================== */

  function makeDraggable(target, handle, onEnd) {
    let dragging = false;
    let moved = false;
    let sx = 0; let sy = 0; let ox = 0; let oy = 0;

    const begin = (x, y) => {
      const r = target.getBoundingClientRect();
      sx = x; sy = y; ox = r.left; oy = r.top;
      dragging = true; moved = false;
      target.classList.add('rpt-dragging');
    };
    const move = (x, y) => {
      if (!dragging) return;
      const dx = x - sx;
      const dy = y - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      const w = target.offsetWidth;
      const h = target.offsetHeight;
      target.style.left = clamp(ox + dx, 8, Math.max(8, host.innerWidth - w - 8)) + 'px';
      target.style.top = clamp(oy + dy, 8, Math.max(8, host.innerHeight - h - 8)) + 'px';
    };
    const end = () => {
      if (!dragging) return;
      dragging = false;
      target.classList.remove('rpt-dragging');
      if (moved && typeof onEnd === 'function') {
        onEnd({
          x: parseFloat(target.style.left) || 0,
          y: parseFloat(target.style.top) || 0,
        });
      }
      // 拖动结束后紧跟的 click 要拦掉，否则会误触发点击
      if (moved) {
        const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
        doc.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => doc.removeEventListener('click', swallow, { capture: true }), 0);
      }
    };

    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest && e.target.closest('button,input,textarea,select')) return;
      e.preventDefault();
      begin(e.clientX, e.clientY);
    });
    onPage(doc, 'mousemove', (e) => move(e.clientX, e.clientY));
    onPage(doc, 'mouseup', end);

    handle.addEventListener('touchstart', (e) => {
      if (e.target.closest && e.target.closest('button,input,textarea,select')) return;
      const t = e.touches[0];
      if (t) begin(t.clientX, t.clientY);
    }, { passive: true });
    onPage(doc, 'touchmove', (e) => {
      const t = e.touches[0];
      if (t) move(t.clientX, t.clientY);
    }, { passive: true });
    onPage(doc, 'touchend', end);
  }

  /* ==================== 悬浮球 ==================== */

  // 悬浮球会在设置里开关，重建时必须撤掉上一轮注册在 doc 上的监听，否则会越积越多
  let ballListeners = [];
  function clearBallListeners() {
    for (const [target, type, fn] of ballListeners) {
      try { target.removeEventListener(type, fn); } catch (e) { /* ignore */ }
    }
    ballListeners = [];
  }
  function onBall(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    ballListeners.push([target, type, fn]);
  }

  function buildBall() {
    clearBallListeners();
    const old = doc.getElementById(BALL_ID);
    if (old) old.remove();
    if (!settings.showFloatingBall) return;

    const size = 46;
    const pos = settings.ballPosition && Number.isFinite(settings.ballPosition.x)
      ? settings.ballPosition
      : { x: host.innerWidth - size - 18, y: Math.round(host.innerHeight * 0.72) };

    const ball = el('div', {
      id: BALL_ID,
      title: '企鹅提词板（点击打开，右键隐藏）',
      text: '🐧',
    });
    ball.style.left = clamp(pos.x, 8, Math.max(8, host.innerWidth - size - 8)) + 'px';
    ball.style.top = clamp(pos.y, 8, Math.max(8, host.innerHeight - size - 8)) + 'px';

    let sx = 0; let sy = 0; let ox = 0; let oy = 0;
    let dragging = false;
    let moved = false;

    const move = (x, y) => {
      if (!dragging) return;
      const dx = x - sx;
      const dy = y - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      ball.style.left = clamp(ox + dx, 8, Math.max(8, host.innerWidth - size - 8)) + 'px';
      ball.style.top = clamp(oy + dy, 8, Math.max(8, host.innerHeight - size - 8)) + 'px';
    };
    const end = () => {
      if (!dragging) return;
      dragging = false;
      ball.classList.remove('rpt-dragging');
      if (moved) {
        settings.ballPosition = {
          x: parseFloat(ball.style.left) || 0,
          y: parseFloat(ball.style.top) || 0,
        };
        saveStore('global');
        setTimeout(() => { moved = false; }, 120);
      }
    };
    const begin = (x, y) => {
      const r = ball.getBoundingClientRect();
      sx = x; sy = y; ox = r.left; oy = r.top;
      dragging = true; moved = false;
      ball.classList.add('rpt-dragging');
    };

    ball.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      begin(e.clientX, e.clientY);
    });
    onBall(doc, 'mousemove', (e) => move(e.clientX, e.clientY));
    onBall(doc, 'mouseup', end);

    ball.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      if (t) begin(t.clientX, t.clientY);
    }, { passive: true });
    onBall(doc, 'touchmove', (e) => {
      const t = e.touches[0];
      if (t) move(t.clientX, t.clientY);
    }, { passive: true });
    onBall(doc, 'touchend', end);

    ball.addEventListener('click', (e) => {
      if (moved) return;
      e.stopPropagation();
      togglePanel();
    });

    ball.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      // 右键是唯一的"破坏性"入口，加一次确认，避免误触后找不到入口
      let yes = true;
      try {
        yes = typeof host.confirm === 'function' ? host.confirm('隐藏悬浮球？可在设置里重新开启。') : true;
      } catch (err) { yes = true; }
      if (!yes) return;
      settings.showFloatingBall = false;
      saveStore('global');
      clearBallListeners();
      ball.remove();
      toast('悬浮球已隐藏，可在设置里重新开启');
    });

    doc.body.appendChild(ball);
  }

  /* ==================== 条目编辑 ==================== */

  function openEntryEditor(id) {
    const store = currentStore();
    if (!store) { toast('当前没有可用条目池', 'warning'); return; }

    const editing = id ? store.entries.find((x) => x.id === id) : null;
    state.editingId = editing ? editing.id : null;

    const titleInput = el('input', {
      class: 'rpt-input', type: 'text', placeholder: '例如：徐渭',
      value: editing ? editing.title : '',
    });
    const descInput = el('input', {
      class: 'rpt-input', type: 'text', placeholder: '例如：{{user}}，冷漠剑客（只给自己看，不会注入）',
      value: editing ? editing.desc : '',
    });
    const contentArea = el('textarea', {
      class: 'rpt-textarea',
      placeholder: '例如：徐渭：“|”',
    });
    contentArea.value = editing ? editing.content : '';

    // 分组：自由填，datalist 给已有分组做建议；新建时默认跟当前筛选的分组走
    const groupInput = el('input', {
      class: 'rpt-input', type: 'text', placeholder: '例如：NPC、常用格式（留空 = 未分组）',
      value: editing ? (editing.group || '') : (state.groupFilter || ''),
      maxlength: '30',
      list: 'rpt-group-suggestions',
    });
    const groupList = el('datalist', { id: 'rpt-group-suggestions' },
      entryGroups(store.entries).map((g) => el('option', { value: g })));

    const preview = el('div', { class: 'rpt-preview' });
    const renderPreview = () => {
      const raw = contentArea.value;
      if (!raw) {
        preview.textContent = '（还没有注入内容）';
        return;
      }
      const parsed = parseContent(raw);
      // 预览和真实注入一致：{{char}}/{{user}} 按当前名字展开
      const expanded = expandPlaceholders(parsed.text, parsed.cursor, {
        char: getCurrentCardName(),
        user: getCurrentPersonaNameSafe(),
      });
      preview.textContent = '';
      const before = expanded.text.slice(0, expanded.cursor);
      const after = expanded.text.slice(expanded.cursor);
      preview.appendChild(doc.createTextNode(before));
      preview.appendChild(el('span', { class: 'rpt-caret' }));
      preview.appendChild(doc.createTextNode(after));
    };
    contentArea.addEventListener('input', renderPreview);
    renderPreview();

    const body = el('div', {}, [
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '标题' }),
        titleInput,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '描述（只给自己看，不会注入）' }),
        descInput,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '分组（可留空）' }),
        groupInput,
        groupList,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '注入内容' }),
        contentArea,
        el('div', { class: 'rpt-hint' }, [
          '用 ',
          el('kbd', { text: '|' }),
          ' 标记光标落点（注入后光标停在这里，标记本身不会出现）。',
          el('br'),
          '想注入一个真正的竖线就写 ',
          el('kbd', { text: '\\|' }),
          '。不写标记时光标停在末尾。',
          el('br'),
          '占位符 ',
          el('kbd', { text: '{{char}}' }),
          ' / ',
          el('kbd', { text: '{{user}}' }),
          ' 注入时展开为当前角色名 / 人设名（只展开注入内容）。',
        ]),
        preview,
      ]),
    ]);

    const save = async () => {
      const title = titleInput.value.trim();
      if (!title) { toast('标题不能为空', 'warning'); return false; }
      // 注入内容留空时按设计自动填默认模板，而不是拦着不让存
      const content = contentArea.value.trim() ? contentArea.value : defaultContent(title);

      if (!storeStillValid(state.pool, store)) return false;

      const editingId = editing ? editing.id : null;
      const res = await mutateStore(state.pool, (live) => {
        if (editingId) {
          const target = live.entries.find((x) => x.id === editingId);
          if (!target) throw new Error('条目已不存在，可能已被删除');
          target.title = title;
          target.desc = descInput.value;
          target.content = content;
          target.group = groupInput.value.trim();
          target.updatedAt = Date.now();
        } else {
          const titles = live.entries.map((x) => x.title);
          live.entries.push(normalizeEntry({
            id: newId(),
            title: uniqueTitle(title, titles),
            desc: descInput.value,
            content,
            group: groupInput.value.trim(),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          }));
        }
      });

      if (res.ok) {
        renderAll();
        setStatus(editingId ? '已保存修改' : '已新建条目');
      }
      return res.ok;
    };

    showModal({
      title: editing ? '编辑条目' : '新建条目',
      contentEl: body,
      buttons: [
        { text: '取消' },
        { text: '保存', primary: true, onClick: save },
      ],
    });

    titleInput.focus();
    titleInput.select();
  }

  function confirmDelete(id) {
    const store = currentStore();
    if (!store) return;
    const entry = store.entries.find((x) => x.id === id);
    if (!entry) return;

    showModal({
      title: '删除条目',
      contentEl: el('div', {}, [
        '确定要删除「',
        el('b', { text: entry.title || '（无标题）' }),
        '」吗？删除后 6 秒内可以在面板里撤销。',
      ]),
      buttons: [
        { text: '取消' },
        {
          text: '删除',
          danger: true,
          onClick: async () => {
            if (!storeStillValid(state.pool, store)) return false;
            const index = store.entries.findIndex((x) => x.id === id);
            undoGuard = true;
            let res;
            try {
              res = await mutateStore(state.pool, (live) => {
                live.entries = live.entries.filter((x) => x.id !== id);
              });
            } finally {
              undoGuard = false;
            }
            if (res.ok) {
              renderAll();
              setStatus(`已删除：${entry.title}`);
              showUndoBar(state.pool, entry, index < 0 ? 0 : index);
            }
            return res.ok;
          },
        },
      ],
    });
  }

  /* ==================== 批量导入 ==================== */

  function openImportDialog() {
    const store = currentStore();
    if (!store) { toast('当前没有可用条目池', 'warning'); return; }

    let mode = 'npc';

    const body = el('div', {});
    const tabs = el('div', { class: 'rpt-tabs' }, [
      el('button', { class: 'rpt-tab rpt-active', text: 'NPC列表', dataset: { mode: 'npc' }, type: 'button' }),
      el('button', { class: 'rpt-tab', text: '从世界书导入', dataset: { mode: 'worldbook' }, type: 'button' }),
      el('button', { class: 'rpt-tab', text: '批量粘贴', dataset: { mode: 'paste' }, type: 'button' }),
    ]);
    const pane = el('div', {});
    body.appendChild(tabs);
    body.appendChild(pane);

    let buildNpcPane = () => {};
    let buildWorldbookPane = () => {};
    let buildPastePane = () => {};

    const switchMode = (next) => {
      mode = next;
      tabs.querySelectorAll('.rpt-tab').forEach((b) => b.classList.toggle('rpt-active', b.dataset.mode === mode));
      pane.textContent = '';
      if (mode === 'npc') buildNpcPane();
      else if (mode === 'worldbook') buildWorldbookPane();
      else buildPastePane();
    };
    tabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.rpt-tab');
      if (btn) switchMode(btn.dataset.mode);
    });

    /* ---- NPC列表 ---- */
    buildNpcPane = () => {
      const hint = el('div', { class: 'rpt-hint', text: '正在获取 NPC 列表…' });
      pane.appendChild(hint);

      const mkToggle = (labelText, checkedDefault) => {
        const input = el('input', { type: 'checkbox' });
        input.checked = checkedDefault;
        const label = el('label', {}, [input, ` ${labelText}`]);
        label.style.flex = '0 0 auto';
        return { label, input };
      };
      const tgWorldbook = mkToggle('世界书', true);
      const tgGreeting = mkToggle('开场白', true);
      const tgChat = mkToggle('聊天记录', true);
      const tgGlobal = mkToggle('含全局世界书', false);
      const rescanBtn = el('button', { class: 'rpt-btn', text: '重新扫描', type: 'button' });
      const toggleRow = el('div', { class: 'rpt-row' }, [
        tgWorldbook.label, tgGreeting.label, tgChat.label, tgGlobal.label, rescanBtn,
      ]);
      toggleRow.style.flexWrap = 'wrap';
      pane.appendChild(toggleRow);

      const status = el('div', { class: 'rpt-hint' });
      const filterInput = el('input', { class: 'rpt-input', type: 'text', placeholder: '🔍 过滤 NPC 名、别名或出处…' });
      const listBox = el('div', { class: 'rpt-check-list' });
      const toolbar = el('div', { class: 'rpt-row' }, [
        el('button', { class: 'rpt-btn', text: '全选', type: 'button' }),
        el('button', { class: 'rpt-btn', text: '全不选', type: 'button' }),
        el('button', { class: 'rpt-btn', text: '反选', type: 'button' }),
      ]);

      let candidates = [];
      const checked = new Set();

      const sourceTags = (c) => {
        const tags = [];
        if (c.sources.includes('worldbook')) tags.push('世界书');
        if (c.sources.includes('greeting')) tags.push('开场白');
        if (c.sources.includes('chat')) tags.push(c.firstMessageId != null ? `聊天·第${c.firstMessageId}楼` : '聊天');
        if (c.sources.includes('ai')) tags.push('AI');
        if (c.count > 1) tags.push(`出现${c.count}次`);
        if (c.aliases && c.aliases.length) tags.push(`别名：${c.aliases.join('、')}`);
        if (c.enabled === false) tags.push('世界书已停用');
        if (c.score < 3) tags.push('低可信');
        return tags;
      };

      const matchesFilter = (c, kw) => {
        if (!kw) return true;
        const blob = `${c.name} ${(c.aliases || []).join(' ')} ${c.preview || ''} ${sourceTags(c).join(' ')}`.toLowerCase();
        return blob.includes(kw);
      };

      const renderCandidates = () => {
        listBox.textContent = '';
        const kw = String(filterInput.value || '').trim().toLowerCase();
        const shown = candidates.filter((c) => matchesFilter(c, kw));

        if (!shown.length) {
          listBox.appendChild(el('div', {
            class: 'rpt-hint',
            text: candidates.length ? '没有匹配的 NPC。' : '没有找到 NPC 候选。可以勾上更多来源重新扫描，或切到「批量粘贴」手动输入。',
          }));
        }

        for (const c of shown) {
          const cb = el('input', { type: 'checkbox' });
          cb.checked = checked.has(c.name);
          cb.addEventListener('change', () => {
            if (cb.checked) checked.add(c.name);
            else checked.delete(c.name);
            updateStatus();
          });
          const nameLine = el('div', { class: 'rpt-check-name' }, [
            c.name,
            ...sourceTags(c).map((t) => el('span', { class: 'rpt-tag', text: t })),
          ]);
          const item = el('label', { class: 'rpt-check-item' }, [
            cb,
            el('div', { class: 'rpt-check-main' }, [
              nameLine,
              c.preview ? el('div', { class: 'rpt-check-preview', title: c.preview, text: c.preview }) : null,
            ]),
          ]);
          listBox.appendChild(item);
        }
        updateStatus();
      };

      const updateStatus = () => {
        status.textContent = `候选 ${candidates.length} 个 NPC，已选 ${checked.size} 个（高可信的已自动勾选）`;
      };

      let filterTimer = null;
      filterInput.addEventListener('input', () => {
        clearTimeout(filterTimer);
        filterTimer = setTimeout(renderCandidates, 120);
      });

      toolbar.addEventListener('click', (e) => {
        const btn = e.target.closest('.rpt-btn');
        if (!btn) return;
        const kw = String(filterInput.value || '').trim().toLowerCase();
        const visible = candidates.filter((c) => matchesFilter(c, kw));
        if (btn.textContent === '全选') visible.forEach((c) => checked.add(c.name));
        else if (btn.textContent === '全不选') visible.forEach((c) => checked.delete(c.name));
        else visible.forEach((c) => { if (checked.has(c.name)) checked.delete(c.name); else checked.add(c.name); });
        renderCandidates();
      });

      // 扫描令牌与加载状态：连点重新扫描/切换来源时，旧扫描的结果直接作废，
      // 扫描期间禁用按钮，避免拿着半旧的候选导入
      let loadSeq = 0;
      let importBtn = null;
      let aiBtn = null;
      let lastExcludeNames = [];
      const setLoading = (on) => {
        rescanBtn.disabled = on;
        for (const tg of [tgWorldbook, tgGreeting, tgChat, tgGlobal]) tg.input.disabled = on;
        if (importBtn) importBtn.disabled = on;
        if (aiBtn) aiBtn.disabled = on;
      };

      const load = async () => {
        const mySeq = ++loadSeq;
        const stale = () => mySeq !== loadSeq;
        setLoading(true);
        hint.textContent = '正在获取 NPC 列表…';
        const notes = [];
        const rawCandidates = [];
        const dictionary = [];
        let wbCount = 0;
        let chatCount = 0;

        // 主角色、用户人设与群成员不是 NPC，扫描前先排除
        const excludeNames = [];
        try {
          const fn = G('getCurrentCharacterName');
          if (fn) { const n = await callApi(fn); if (n) excludeNames.push(n); }
        } catch (e) { log('读取当前角色名失败，NPC 扫描未排除主角色'); }
        try {
          const fn = G('getCurrentPersonaName');
          if (fn) { const n = await callApi(fn); if (n) excludeNames.push(n); }
        } catch (e) { log('读取当前人设名失败，NPC 扫描未排除人设'); }
        // 群聊时当前角色名为空，群成员本就是可发言角色，单独排除
        for (const n of getGroupMemberNames()) excludeNames.push(n);
        lastExcludeNames = excludeNames.slice();

        /* 来源一：世界书（角色卡绑定 + 聊天世界书，可选全局） */
        if (tgWorldbook.input.checked) {
          const fnGet = G('getWorldbook');
          if (!fnGet) {
            notes.push('世界书接口不可用');
          } else {
            const names = [];
            try {
              const fnChar = G('getCharWorldbookNames');
              if (fnChar) {
                const binds = await callApi(fnChar, 'current');
                if (binds && binds.primary) names.push(binds.primary);
                if (binds && Array.isArray(binds.additional)) names.push(...binds.additional);
              }
            } catch (e) {
              logError('读取角色卡世界书绑定失败', e);
            }
            try {
              const fnChatWb = G('getChatWorldbookName');
              if (fnChatWb) {
                const chatWb = await callApi(fnChatWb, 'current');
                if (chatWb) names.push(chatWb);
              }
            } catch (e) {
              logError('读取聊天世界书失败', e);
            }
            if (tgGlobal.input.checked) {
              try {
                const fnGlobal = G('getGlobalWorldbookNames');
                if (fnGlobal) {
                  const g = await callApi(fnGlobal);
                  if (Array.isArray(g)) names.push(...g);
                }
              } catch (e) { /* ignore */ }
            }

            const uniq = [...new Set(names.filter(Boolean))];
            if (!uniq.length) notes.push('没找到绑定的世界书');
            for (const wbName of uniq) {
              if (stale()) return;
              try {
                const entries = await callApi(fnGet, wbName);
                wbCount++;
                const cands = worldbookNpcCandidates(Array.isArray(entries) ? entries : [], wbName)
                  .filter((c) => c.score >= 1);
                for (const c of cands) {
                  rawCandidates.push({ ...c, sources: ['worldbook'] });
                  dictionary.push({ name: c.name, aliases: c.aliases });
                }
              } catch (e) {
                logError(`读取世界书「${wbName}」失败`, e);
              }
            }
          }
        }

        /* 来源二：角色卡开场白里的说话人 */
        if (tgGreeting.input.checked) {
          try {
            const fnChar = G('getCharacter');
            if (!fnChar) {
              notes.push('开场白接口不可用');
            } else {
              const ch = await callApi(fnChar, 'current');
              const greetings = ch && Array.isArray(ch.first_messages) ? ch.first_messages : [];
              for (const g of greetings) {
                for (const s of extractSpeakerNames(String(g || ''))) {
                  rawCandidates.push({
                    name: s.name, aliases: [], score: 3, count: s.count,
                    preview: s.snippet, snippets: [s.snippet], sources: ['greeting'],
                  });
                }
              }
              if (!greetings.length) notes.push('开场白里没找到说话人标签');
            }
          } catch (e) {
            log('读取开场白失败（可能没打开角色卡）');
          }
        }

        /* 来源三：聊天记录（游玩过程中登场的 NPC） */
        if (tgChat.input.checked) {
          try {
            const fnLast = G('getLastMessageId');
            const fnMsgs = G('getChatMessages');
            if (!fnLast || !fnMsgs) {
              notes.push('聊天记录接口不可用');
            } else {
              const last = await callApi(fnLast);
              if (Number.isFinite(last) && last >= 0) {
                // 显式写明选项：含隐藏楼层（被总结隐藏的早期楼层里也有 NPC），只要当前选中的消息页
                const msgs = await callApi(fnMsgs, `0-${last}`, { hide_state: 'all', include_swipes: false });
                const list = Array.isArray(msgs) ? msgs : [];
                chatCount = list.length;
                // 分块扫描并让出主线程，长聊天不会把界面冻住；分块结果靠合并去重汇总
                const CHUNK = 400;
                for (let i = 0; i < list.length; i += CHUNK) {
                  if (stale()) return;
                  if (list.length > CHUNK) hint.textContent = `正在扫描聊天记录 ${Math.min(i + CHUNK, list.length)}/${list.length}…`;
                  // 不在这里传 excludeNames：主角色/人设的跳过计数统一在合并阶段按人头算，免得少报
                  for (const c of scanChatForNpcs(list.slice(i, i + CHUNK), { dictionary })) {
                    rawCandidates.push({ ...c, sources: ['chat'] });
                  }
                  if (i + CHUNK < list.length) await new Promise((r) => setTimeout(r, 0));
                }
              } else {
                notes.push('当前聊天还没有楼层');
              }
            }
          } catch (e) {
            logError('扫描聊天记录失败', e);
          }
        }

        if (stale()) return;
        const merged = mergeNpcCandidates(rawCandidates, {
          excludeNames,
          existingTitles: store.entries.map((x) => x.title),
        });
        candidates = merged.candidates;
        checked.clear();
        // 世界书里已停用的条目不自动勾选（仍可手动勾）
        for (const c of candidates) if (c.score >= 4 && c.enabled !== false) checked.add(c.name);

        hint.textContent = `已扫描 ${wbCount} 本世界书、${chatCount} 条聊天记录，找到 ${candidates.length} 个 NPC 候选`
          + (merged.excludedCount ? `（另有 ${merged.excludedCount} 个已在池里或为主角色/人设，已跳过）` : '')
          + (notes.length ? `；${notes.join('；')}` : '');
        log(`NPC 列表扫描完成：候选 ${candidates.length} 个，跳过 ${merged.excludedCount} 个`);
        setLoading(false);
        renderCandidates();
      };

      const runLoad = () => {
        load().catch((e) => {
          logError('NPC 列表扫描失败', e);
          setLoading(false);
          hint.textContent = 'NPC 列表扫描失败，详情见日志，可点「重新扫描」再试。';
        });
      };
      for (const tg of [tgWorldbook, tgGreeting, tgChat, tgGlobal]) {
        tg.input.addEventListener('change', () => { candidates = []; checked.clear(); listBox.textContent = ''; runLoad(); });
      }
      rescanBtn.addEventListener('click', () => runLoad());

      /* ---- AI 辅助提取（设置里开启后才出现；纯本地扫描仍是默认路径） ---- */
      const runAiExtract = async () => {
        const fnRaw = G('generateRaw');
        const fnGen = G('generate');
        if (!fnRaw && !fnGen) {
          toast('当前酒馆助手没有生成接口，无法 AI 提取', 'warning');
          return;
        }
        setLoading(true);
        hint.textContent = '正在用当前模型提取 NPC（静默生成，不占发送按钮）…';
        try {
          // 摘录：开场白 + 近期聊天，截断到约 6000 字，控制费用与上下文占用
          const parts = [];
          try {
            const fnChar = G('getCharacter');
            if (fnChar) {
              const ch = await callApi(fnChar, 'current');
              const greetings = ch && Array.isArray(ch.first_messages) ? ch.first_messages : [];
              if (greetings.length) parts.push(`【开场白】\n${sliceSafe(greetings[0] || '', 2000)}`);
            }
          } catch (e) { log('AI 提取读取开场白失败，跳过这部分'); }
          try {
            const fnLast = G('getLastMessageId');
            const fnMsgs = G('getChatMessages');
            if (fnLast && fnMsgs) {
              const last = await callApi(fnLast);
              if (Number.isFinite(last) && last >= 0) {
                const from = Math.max(0, last - 29);
                const msgs = await callApi(fnMsgs, `${from}-${last}`, { hide_state: 'all', include_swipes: false });
                const lines = (Array.isArray(msgs) ? msgs : [])
                  .map((m) => `${m && m.name ? m.name : ''}：${sliceSafe(m && m.message ? m.message : '', 300)}`);
                if (lines.length) parts.push(`【近期聊天】\n${lines.join('\n')}`);
              }
            }
          } catch (e) { log('AI 提取读取聊天记录失败，跳过这部分'); }

          const excerpt = sliceSafe(parts.join('\n\n'), 6000);
          if (!excerpt.trim()) {
            toast('没有可提取的文本（开场白与聊天记录都读不到）', 'warning');
            hint.textContent = 'AI 提取没有可用文本。';
            return;
          }

          const excludeText = lastExcludeNames.filter(Boolean).join('、');
          const systemPrompt = '你是一个人名提取工具。从用户给出的角色扮演文本里，提取所有登场人物的名字（NPC 与配角）。'
            + '只返回一个 JSON 字符串数组，例如 ["徐渭","沈砚"]，不要解释、不要代码围栏。'
            + '不要地点、组织、物品名；不要代词与泛称；同一个人只出现一次。'
            + (excludeText ? `以下名字不要返回：${excludeText}。` : '');
          let result;
          if (fnRaw) {
            result = await callApi(fnRaw, {
              ordered_prompts: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: excerpt },
              ],
              should_stream: false,
              should_silence: true,
            });
          } else {
            result = await callApi(fnGen, {
              user_input: `${systemPrompt}\n\n${excerpt}`,
              should_stream: false,
              should_silence: true,
            });
          }
          // 酒馆助手 4.11+ 开启思考返回时结果可能是 { content, reasoning }
          const text = typeof result === 'string' ? result
            : (result && typeof result.content === 'string' ? result.content : '');
          const names = parseAiNpcNames(text);
          if (!names.length) {
            toast('AI 没有提取到可用的人名', 'warning');
            hint.textContent = 'AI 提取完成，但没有可用人名（返回内容无法解析或为空）。';
            logWarn(`AI 提取返回无法解析：${String(text).slice(0, 200)}`);
            return;
          }

          // 并入现有候选：与本地候选去重、排除主角色/人设/已有条目；
          // AI 新名字默认不勾选，已勾选状态保持不变
          const aiRaw = names.map((name) => ({
            name, aliases: [], score: 2, count: 0,
            preview: 'AI 辅助提取', snippets: [], sources: ['ai'],
          }));
          const merged = mergeNpcCandidates([...candidates, ...aiRaw], {
            excludeNames: lastExcludeNames,
            existingTitles: store.entries.map((x) => x.title),
          });
          const before = new Set(candidates.map((c) => c.name));
          candidates = merged.candidates;
          const added = candidates.filter((c) => !before.has(c.name)).length;
          hint.textContent = `AI 提取到 ${names.length} 个名字，新并入候选 ${added} 个（带 AI 标签，默认不勾选，请自行确认）。`;
          log(`AI 辅助 NPC 提取完成：返回 ${names.length} 个名字，新并入 ${added} 个`);
          renderCandidates();
        } catch (e) {
          logError('AI 辅助提取失败', e);
          toast('AI 提取失败：' + (e && e.message ? e.message : e), 'error');
          hint.textContent = 'AI 提取失败（可能是没有可用模型或接口报错），详情见日志。本地扫描结果不受影响。';
        } finally {
          setLoading(false);
        }
      };

      if (settings.aiNpcExtract) {
        aiBtn = el('button', { class: 'rpt-btn', text: '🤖 AI 辅助提取', type: 'button' });
        aiBtn.addEventListener('click', () => { void runAiExtract(); });
        const aiRow = el('div', { class: 'rpt-row' }, [
          aiBtn,
          el('span', {
            class: 'rpt-hint',
            text: '会把开场白与近期聊天摘录发给当前酒馆模型提取人名，可能产生 API 费用；结果默认不勾选。',
          }),
        ]);
        aiRow.style.flexWrap = 'wrap';
        pane.appendChild(aiRow);
      }

      importBtn = el('button', {
          class: 'rpt-btn rpt-primary', text: '导入所选NPC', type: 'button',
          onclick: async (e) => {
            if (!checked.size) { toast('还没有选中任何 NPC', 'warning'); return; }
            if (!storeStillValid(state.pool, store)) return;
            e.target.disabled = true;

            const picked = candidates.filter((c) => checked.has(c.name));
            const res = await mutateStore(state.pool, (live) => {
              const titles = live.entries.map((x) => x.title);
              for (const c of picked) {
                const title = uniqueTitle(c.name, titles);
                titles.push(title);
                const wb = c.worldbookEntries && c.worldbookEntries[0];
                live.entries.push(normalizeEntry({
                  title,
                  desc: npcDesc(c),
                  content: defaultContent(c.name),
                  group: 'NPC',
                  // 世界书来源的保持旧 source 形态，让「从世界书导入」页签的去重继续生效
                  source: wb
                    ? { type: 'worldbook', worldbook: wb.worldbook, entryName: wb.entryName, npc: true, npcSources: c.sources.slice() }
                    : { type: 'npc', npcSources: c.sources.slice(), firstMessageId: c.firstMessageId },
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                }));
                for (const w of c.worldbookEntries || []) {
                  const imp = live.importedWorldbookEntries;
                  if (!imp[w.worldbook]) imp[w.worldbook] = [];
                  if (!imp[w.worldbook].includes(w.entryName)) imp[w.worldbook].push(w.entryName);
                }
              }
            });

            if (res.ok) {
              renderAll();
              setStatus(`已导入 ${picked.length} 个 NPC`);
              toast(`已导入 ${picked.length} 个 NPC`, 'success');
            }
            e.target.disabled = false;
            if (res.ok) closeModal();
          },
        });
      const actions = el('div', { class: 'rpt-actions' }, [
        el('button', { class: 'rpt-btn', text: '取消', type: 'button', onclick: () => closeModal() }),
        importBtn,
      ]);

      pane.appendChild(el('div', { class: 'rpt-field' }, [filterInput]));
      const filterRow = el('div', { class: 'rpt-row' }, [
        el('div', { class: 'rpt-hint', text: '世界书自带的与游玩中登场的 NPC 都会列出，勾选后生成条目，注入内容自动填成「名字：“|”」。' }),
        toolbar,
      ]);
      filterRow.style.flexWrap = 'wrap';
      pane.appendChild(filterRow);
      pane.appendChild(listBox);
      pane.appendChild(status);
      pane.appendChild(actions);
      runLoad();
    };

    /* ---- 批量粘贴 ---- */
    buildPastePane = () => {
      const area = el('textarea', {
        class: 'rpt-textarea',
        placeholder: '一行一个名字，例如：\n徐渭\n沈砚\n柳娘',
      });
      area.style.minHeight = '180px';

      pane.appendChild(el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '名字列表' }),
        area,
        el('div', { class: 'rpt-hint', text: '每行生成一个条目，注入内容自动填成「名字：“|”」，生成后可以逐个改。' }),
      ]));

      const stats = el('div', { class: 'rpt-hint' });
      const refresh = () => {
        const n = area.value.split('\n').map((s) => s.trim()).filter(Boolean).length;
        stats.textContent = n ? `将生成 ${n} 个条目` : '';
      };
      area.addEventListener('input', refresh);
      pane.appendChild(stats);

      const doImport = async () => {
        const names = area.value.split('\n').map((s) => s.trim()).filter(Boolean);
        if (!names.length) { toast('请先粘贴名字', 'warning'); return false; }
        if (!storeStillValid(state.pool, store)) return false;

        let added = 0;
        const res = await mutateStore(state.pool, (live) => {
          const titles = live.entries.map((x) => x.title);
          for (const name of names) {
            const title = uniqueTitle(name, titles);
            titles.push(title);
            live.entries.push(normalizeEntry({
              title,
              desc: '',
              content: defaultContent(name),
              createdAt: Date.now(),
              updatedAt: Date.now(),
            }));
            added++;
          }
        });

        if (res.ok) {
          renderAll();
          setStatus(`已导入 ${added} 个条目`);
          toast(`已导入 ${added} 个条目`, 'success');
        }
        return res.ok;
      };

      const actions = el('div', { class: 'rpt-actions' }, [
        el('button', { class: 'rpt-btn', text: '取消', type: 'button', onclick: () => closeModal() }),
        el('button', {
          class: 'rpt-btn rpt-primary', text: '导入', type: 'button',
          onclick: async (e) => {
            e.target.disabled = true;
            const ok = await doImport();
            e.target.disabled = false;
            if (ok) closeModal();
          },
        }),
      ]);
      pane.appendChild(actions);
    };

    /* ---- 世界书扫描 ---- */
    buildWorldbookPane = () => {
      const hint = el('div', { class: 'rpt-hint', text: '正在读取世界书…' });
      pane.appendChild(hint);

      const status = el('div', { class: 'rpt-hint' });
      const filterInput = el('input', { class: 'rpt-input', type: 'text', placeholder: '🔍 过滤条目名或内容…' });
      const listBox = el('div', { class: 'rpt-check-list' });
      const toolbar = el('div', { class: 'rpt-row' }, [
        el('button', { class: 'rpt-btn', text: '全选', type: 'button' }),
        el('button', { class: 'rpt-btn', text: '全不选', type: 'button' }),
        el('button', { class: 'rpt-btn', text: '反选', type: 'button' }),
      ]);
      const includeGlobalLabel = el('label', {}, [
        el('input', { type: 'checkbox' }),
        ' 同时扫描全局世界书',
      ]);

      let candidates = [];
      // 按候选对象记勾选状态：不同世界书里的同名条目是两条不同的候选，各记各的
      const checked = new Set();

      const renderCandidates = () => {
        listBox.textContent = '';
        const kw = filterInput.value;
        const shown = candidates.filter((c) => {
          const k = String(kw || '').trim().toLowerCase();
          if (!k) return true;
          return c.name.toLowerCase().includes(k) || c.preview.toLowerCase().includes(k);
        });

        if (!shown.length) {
          listBox.appendChild(el('div', { class: 'rpt-hint', text: candidates.length ? '没有匹配的条目。' : '没有可导入的新条目。' }));
        }

        for (const c of shown) {
          const cb = el('input', { type: 'checkbox' });
          cb.checked = checked.has(c);
          cb.addEventListener('change', () => {
            if (cb.checked) checked.add(c);
            else checked.delete(c);
            updateStatus();
          });
          const item = el('label', { class: 'rpt-check-item' }, [
            cb,
            el('div', { class: 'rpt-check-main' }, [
              el('div', { class: 'rpt-check-name', text: c.name }),
              c.preview ? el('div', { class: 'rpt-check-preview', title: c.preview, text: c.preview }) : null,
            ]),
          ]);
          listBox.appendChild(item);
        }
        updateStatus();
      };

      const updateStatus = () => {
        status.textContent = `候选 ${candidates.length} 条，已选 ${checked.size} 条`;
      };

      let filterTimer = null;
      filterInput.addEventListener('input', () => {
        clearTimeout(filterTimer);
        filterTimer = setTimeout(renderCandidates, 120);
      });

      toolbar.addEventListener('click', (e) => {
        const btn = e.target.closest('.rpt-btn');
        if (!btn) return;
        const kw = String(filterInput.value || '').trim().toLowerCase();
        const visible = candidates.filter((c) => !kw || c.name.toLowerCase().includes(kw) || c.preview.toLowerCase().includes(kw));
        if (btn.textContent === '全选') visible.forEach((c) => checked.add(c));
        else if (btn.textContent === '全不选') visible.forEach((c) => checked.delete(c));
        else visible.forEach((c) => { if (checked.has(c)) checked.delete(c); else checked.add(c); });
        renderCandidates();
      });

      const load = async () => {
        const fnChar = G('getCharWorldbookNames');
        const fnGlobal = G('getGlobalWorldbookNames');
        const fnGet = G('getWorldbook');
        if (!fnGet) {
          hint.textContent = '酒馆助手接口不可用，无法读取世界书。';
          return;
        }

        const names = [];
        try {
          if (fnChar) {
            const binds = await callApi(fnChar, 'current');
            if (binds && binds.primary) names.push(binds.primary);
            if (binds && Array.isArray(binds.additional)) names.push(...binds.additional);
          }
        } catch (e) {
          logError('读取角色卡世界书绑定失败', e);
        }

        if (includeGlobalLabel.querySelector('input').checked && fnGlobal) {
          try {
            const g = await callApi(fnGlobal);
            if (Array.isArray(g)) names.push(...g);
          } catch (e) { /* ignore */ }
        }

        const uniq = [...new Set(names.filter(Boolean))];
        if (!uniq.length) {
          hint.textContent = '没有找到世界书。可以切到「批量粘贴」手动输入名字。';
          return;
        }

        // "已导入过"以池里真实存在的条目为准，而不是只看 importedWorldbookEntries 那份记录：
        // 那份记录在删除/改名条目时不会跟着清理，只信它会导致删掉的条目永远无法再导入。
        const imported = {};
        for (const e of store.entries) {
          const src = e.source;
          if (src && src.type === 'worldbook' && src.worldbook && src.entryName) {
            (imported[src.worldbook] = imported[src.worldbook] || []).push(src.entryName);
          }
        }

        const collected = [];
        for (const wbName of uniq) {
          try {
            const entries = await callApi(fnGet, wbName);
            const list = Array.isArray(entries) ? entries : [];
            const cands = worldbookCandidates(list, imported[wbName] || [], '');
            for (const c of cands) collected.push({ ...c, worldbook: wbName });
          } catch (e) {
            logError(`读取世界书「${wbName}」失败`, e);
          }
        }

        candidates = collected;
        hint.textContent = `已扫描 ${uniq.length} 本世界书：${uniq.join('、')}`;
        renderCandidates();
      };

      includeGlobalLabel.querySelector('input').addEventListener('change', () => {
        candidates = [];
        checked.clear();
        listBox.textContent = '';
        load();
      });

      const actions = el('div', { class: 'rpt-actions' }, [
        el('button', { class: 'rpt-btn', text: '取消', type: 'button', onclick: () => closeModal() }),
        el('button', {
          class: 'rpt-btn rpt-primary', text: '导入所选', type: 'button',
          onclick: async (e) => {
            if (!checked.size) { toast('还没有选中任何条目', 'warning'); return; }
            if (!storeStillValid(state.pool, store)) return;
            e.target.disabled = true;

            const picked = candidates.filter((c) => checked.has(c));
            const res = await mutateStore(state.pool, (live) => {
              const titles = live.entries.map((x) => x.title);
              for (const c of picked) {
                const title = uniqueTitle(c.name, titles);
                titles.push(title);
                live.entries.push(normalizeEntry({
                  title,
                  desc: '',
                  content: defaultContent(c.name),
                  group: '世界书',
                  source: { type: 'worldbook', worldbook: c.worldbook, entryName: c.name },
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                }));
                const imp = live.importedWorldbookEntries;
                if (!imp[c.worldbook]) imp[c.worldbook] = [];
                if (!imp[c.worldbook].includes(c.name)) imp[c.worldbook].push(c.name);
              }
            });

            if (res.ok) {
              renderAll();
              setStatus(`已从世界书导入 ${picked.length} 个条目`);
              toast(`已导入 ${picked.length} 个条目`, 'success');
            }
            e.target.disabled = false;
            if (res.ok) closeModal();
          },
        }),
      ]);

      pane.appendChild(el('div', { class: 'rpt-field' }, [filterInput]));
      pane.appendChild(el('div', { class: 'rpt-row' }, [
        el('div', { style: 'flex:1 1 auto' }, [includeGlobalLabel]),
        toolbar,
      ]));
      pane.appendChild(listBox);
      pane.appendChild(status);
      pane.appendChild(actions);
      load();
    };

    showModal({
      title: `批量导入到「${poolName(state.pool)}」`,
      contentEl: body,
      buttons: [],
      wide: true,
    });

    switchMode('npc');
  }

  /* ==================== 预设库 ==================== */

  /**
   * 内置预设库：列出常用格式片段供勾选。
   * 默认不放进任何池子——用户勾了才加，且固定加到「通用」池（这些是通用格式，不属于某张卡）。
   */
  function openLibraryDialog() {
    const target = globalStore;
    if (!target) { toast('通用池不可用', 'error'); return; }

    const existingTitles = new Set(target.entries.map((x) => x.title));
    const checked = new Set();
    const listBox = el('div', { class: 'rpt-check-list' });
    listBox.style.maxHeight = '360px';

    const render = () => {
      listBox.textContent = '';
      let lastGroup = null;
      for (const item of LIBRARY) {
        if (item.group !== lastGroup) {
          lastGroup = item.group;
          listBox.appendChild(el('div', { class: 'rpt-lib-group', text: item.group }));
        }
        const exists = existingTitles.has(item.title);
        const cb = el('input', { type: 'checkbox' });
        cb.checked = checked.has(item.title);
        cb.disabled = exists;
        cb.addEventListener('change', () => {
          if (cb.checked) checked.add(item.title);
          else checked.delete(item.title);
          updateStatus();
        });
        listBox.appendChild(el('label', {
          class: `rpt-check-item${exists ? ' rpt-exists' : ''}`,
        }, [
          cb,
          el('div', { class: 'rpt-check-main' }, [
            el('div', { class: 'rpt-check-name' }, [
              item.title,
              exists ? el('span', { class: 'rpt-tag', text: '已存在' }) : null,
            ]),
            el('div', { class: 'rpt-check-preview' }, [
              item.desc,
              el('span', { class: 'rpt-lib-sample', text: parseContent(item.content).text || item.content }),
            ]),
          ]),
        ]));
      }
      updateStatus();
    };

    const status = el('div', { class: 'rpt-hint' });
    const updateStatus = () => {
      const total = LIBRARY.filter((i) => !existingTitles.has(i.title)).length;
      status.textContent = `可添加 ${total} 项，已选 ${checked.size} 项`;
    };

    const toolbar = el('div', { class: 'rpt-row' }, [
      el('button', {
        class: 'rpt-btn', text: '全选', type: 'button',
        onclick: () => {
          for (const i of LIBRARY) if (!existingTitles.has(i.title)) checked.add(i.title);
          render();
        },
      }),
      el('button', {
        class: 'rpt-btn', text: '全不选', type: 'button',
        onclick: () => { checked.clear(); render(); },
      }),
    ]);

    const body = el('div', {}, [
      el('div', { class: 'rpt-hint', text: '这些是常用格式片段，勾选后加进「通用」池（跨角色卡通用）。加入后可以随时编辑或删除。' }),
      toolbar,
      listBox,
      status,
    ]);

    render();

    showModal({
      title: '预设库',
      contentEl: body,
      wide: true,
      buttons: [
        { text: '取消' },
        {
          text: '加入通用池',
          primary: true,
          onClick: async () => {
            if (!checked.size) { toast('还没有勾选任何项', 'warning'); return false; }
            if (!storeStillValid('global', target)) return false;
            const picked = LIBRARY.filter((i) => checked.has(i.title));
            const res = await mutateStore('global', (live) => {
              const titles = live.entries.map((x) => x.title);
              for (const item of picked) {
                const title = uniqueTitle(item.title, titles);
                titles.push(title);
                live.entries.push(normalizeEntry({
                  title,
                  desc: item.desc,
                  content: item.content,
                  group: '预设',
                  source: { type: 'library', libraryTitle: item.title },
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                }));
              }
            });
            if (res.ok) {
              renderAll();
              setStatus(`已从预设库加入 ${picked.length} 项`);
              toast(`已加入 ${picked.length} 项到通用池`, 'success');
            }
            return res.ok;
          },
        },
      ],
    });
  }

  /* ==================== 自动备份 ==================== */
  // 用酒馆助手 4.12+ 的 uploadTavernFile/getTavernFile 把两池条目+设置
  // 备份到酒馆存档的 users/files/。接口不存在（旧版酒馆助手）时整体降级：
  // 设置里禁用开关并说明，绝不影响主流程。备份失败只记日志，不打扰用户。

  const BACKUP_FILENAME = 'penguin-cue-card-backup.json';
  const BACKUP_PRERESTORE_FILENAME = 'penguin-cue-card-backup-prerestore.json';
  let backupTimer = null;
  let backupInFlight = false;
  let backupPending = false;    // 备份进行中又有变更：结束后补跑一次，别让最新状态漏备
  let backupSuppressed = false; // 恢复进行中：不让中间态自动备份覆盖掉好备份

  const backupAvailable = () => !!(G('uploadTavernFile') && G('getTavernFile'));

  function currentBackupPayload() {
    return buildBackupPayload({
      scriptVersion: SCRIPT_VERSION,
      cardName: getCurrentCardName(),
      globalEntries: globalStore ? globalStore.entries : [],
      cardEntries: cardStore ? cardStore.entries : null,
      globalImported: globalStore ? globalStore.importedWorldbookEntries : {},
      cardImported: cardStore ? cardStore.importedWorldbookEntries : {},
      settings: Object.assign({}, settings),
    });
  }

  /** 条目/设置变更后防抖安排一次自动备份 */
  function scheduleAutoBackup() {
    if (!settings.autoBackup || !backupAvailable() || backupSuppressed) {
      // 开关已关/恢复中：把之前排队的也一并取消，关了就是关了
      clearTimeout(backupTimer);
      backupTimer = null;
      return;
    }
    clearTimeout(backupTimer);
    backupTimer = setTimeout(() => { void doBackup({ silent: true }); }, 1500);
  }

  /**
   * 执行一次备份。silent=true（自动）时失败只记日志；
   * 手动时用 toast 报告结果。返回是否成功。
   */
  async function doBackup(opts = {}) {
    const silent = !!opts.silent;
    // 自动备份在真正执行前再查一次开关：排队期间用户可能已经关掉了
    if (silent && (!settings.autoBackup || backupSuppressed)) return false;
    const fnUpload = G('uploadTavernFile');
    if (!fnUpload) {
      if (!silent) toast('自动备份需要酒馆助手 4.12+（当前版本没有文件接口）', 'warning');
      return false;
    }
    if (backupInFlight) {
      backupPending = true;
      return false;
    }
    backupInFlight = true;
    try {
      const payload = currentBackupPayload();
      const base64 = utf8ToBase64(JSON.stringify(payload, null, 2));
      // 返回的是实际存储文件名，可能与期望不同；之后读取/删除都要用它
      const actual = await callApi(fnUpload, BACKUP_FILENAME, base64);
      const actualName = typeof actual === 'string' && actual ? actual : BACKUP_FILENAME;
      const previous = settings.backupFileName;
      settings.backupFileName = actualName;
      settings.lastBackupAt = Date.now();
      // 实际文件名变了就删掉旧文件，保持 files 里只有一份备份
      if (previous && previous !== actualName) {
        try {
          const fnDelete = G('deleteTavernFile');
          if (fnDelete) await callApi(fnDelete, previous);
        } catch (e) { log('删除旧备份文件失败（不影响新备份）', e); }
      }
      // 把实际文件名落盘；这一步失败不算备份失败，下次会重新上传
      try { await saveStore('global'); } catch (e) { /* ignore */ }
      log(`自动备份完成：${actualName}（通用 ${payload.global.length} 条，本卡 ${payload.card ? payload.card.length : '无卡'} 条）`);
      if (!silent) toast('备份完成', 'success');
      return true;
    } catch (e) {
      logError('自动备份失败', e);
      if (!silent) toast('备份失败：' + (e && e.message ? e.message : e), 'error');
      return false;
    } finally {
      backupInFlight = false;
      if (backupPending) {
        backupPending = false;
        scheduleAutoBackup();
      }
    }
  }

  /** 从备份恢复：整池替换 + 确认；恢复前先把当前数据另存一份，恢复错了还能找回来 */
  async function restoreFromBackup() {
    const fnGet = G('getTavernFile');
    if (!fnGet) {
      toast('从备份恢复需要酒馆助手 4.12+（当前版本没有文件接口）', 'warning');
      return;
    }
    let backup;
    try {
      const response = await callApi(fnGet, settings.backupFileName || BACKUP_FILENAME);
      if (response && response.ok === false) throw new Error(`读取备份文件失败（HTTP ${response.status || '?'}）`);
      let data = null;
      if (response && typeof response.json === 'function') data = await response.json();
      else if (response && typeof response.text === 'function') data = JSON.parse(await response.text());
      backup = parseBackupPayload(data);
    } catch (e) {
      logError('读取备份失败', e);
      toast('读取备份失败：' + (e && e.message ? e.message : e), 'error');
      return;
    }
    if (!backup) {
      toast('备份文件内容无法识别（可能还没有备份过）', 'warning');
      return;
    }

    const when = backup.backedUpAt
      ? new Date(backup.backedUpAt).toLocaleString('zh-CN', { hour12: false })
      : '未知时间';
    const cardLine = backup.card == null
      ? '本卡池：备份时没有打开角色卡，不恢复'
      : `本卡池 ${backup.card.length} 条${backup.cardName ? `（来自「${backup.cardName}」）` : ''}`
        + (cardStore ? '，将替换当前卡的本卡池' : '，但当前没有打开角色卡，将跳过');
    const globalLine = backup.global == null
      ? '通用池：备份里没有，不恢复'
      : `通用池 ${backup.global.length} 条，将整池替换当前通用池`;
    const ok = await askConfirm('从备份恢复', [
      `备份时间：${when}`,
      el('br'),
      globalLine + '。',
      el('br'),
      cardLine + '。',
      el('br'),
      backup.settings ? '设置也会恢复为备份时的样子。' : '备份里没有设置，不恢复设置。',
      '恢复前会把当前数据另存为 prerestore 备份文件。',
    ], { danger: true, okText: '确认恢复' });
    if (!ok) return;

    // 恢复前另存当前数据。另存失败意味着恢复错了找不回来，必须再确认一次，
    // 不能只记日志就继续（v1.4.0 的问题）
    try {
      const fnUpload = G('uploadTavernFile');
      if (fnUpload) {
        await callApi(fnUpload, BACKUP_PRERESTORE_FILENAME,
          utf8ToBase64(JSON.stringify(currentBackupPayload(), null, 2)));
        log(`恢复前已另存当前数据：${BACKUP_PRERESTORE_FILENAME}`);
      }
    } catch (e) {
      logError('恢复前另存当前数据失败', e);
      const goOn = await askConfirm('另存当前数据失败', [
        '恢复前另存当前数据失败，继续恢复的话，当前数据将无法找回。',
        el('br'),
        '确定还要继续恢复吗？',
      ], { danger: true, okText: '仍要恢复' });
      if (!goOn) return;
    }

    // 恢复期间抑制自动备份，免得半恢复的中间态把好备份覆盖掉
    backupSuppressed = true;
    clearTimeout(backupTimer);
    backupTimer = null;
    try {
      if (backup.global) {
        const res = await mutateStore('global', (live) => {
          live.entries = backup.global;
          if (backup.importedWorldbookEntries && backup.importedWorldbookEntries.global) {
            live.importedWorldbookEntries = backup.importedWorldbookEntries.global;
          }
        });
        if (!res.ok) { toast('恢复通用池失败，已中止', 'error'); return; }
      }
      if (backup.card && cardStore) {
        const res = await mutateStore('card', (live) => {
          live.entries = backup.card;
          if (backup.importedWorldbookEntries && backup.importedWorldbookEntries.card) {
            live.importedWorldbookEntries = backup.importedWorldbookEntries.card;
          }
        });
        if (!res.ok) { toast('恢复本卡池失败（通用池已恢复）', 'error'); return; }
      }
      if (backup.settings) {
        const keepFileName = settings.backupFileName;
        const keepLastBackupAt = settings.lastBackupAt;
        settings = sanitizeSettings(backup.settings);
        settings.backupFileName = keepFileName || settings.backupFileName;
        settings.lastBackupAt = Math.max(keepLastBackupAt || 0, settings.lastBackupAt || 0);
        await saveStore('global');
        buildBall();
        const panel = doc.getElementById(PANEL_ID);
        if (panel) applyTheme(panel);
      }
    } finally {
      backupSuppressed = false;
    }
    state.groupFilter = null;
    state.selectedId = null;
    renderAll();
    setStatus('已从备份恢复');
    toast('已从备份恢复', 'success');
    log(`已从备份恢复（备份时间 ${when}）`);
    scheduleAutoBackup();
  }

  /* ==================== 设置 ==================== */

  function openSettings() {
    const modeSelect = el('select', { class: 'rpt-input' }, [
      el('option', { value: 'append', text: '追加到末尾（默认）' }),
      el('option', { value: 'replace', text: '替换输入框全部内容' }),
      el('option', { value: 'cursor', text: '插入到当前光标处' }),
    ]);
    modeSelect.value = settings.injectMode;

    const sepSelect = el('select', { class: 'rpt-input' }, [
      el('option', { value: 'newline', text: '另起一行（默认）' }),
      el('option', { value: 'space', text: '空一格' }),
      el('option', { value: 'none', text: '直接接上，不分隔' }),
    ]);
    sepSelect.value = settings.appendSeparator || 'newline';

    const autoClose = el('input', { type: 'checkbox' });
    autoClose.checked = !!settings.autoCloseAfterInject;

    const showBall = el('input', { type: 'checkbox' });
    showBall.checked = !!settings.showFloatingBall;

    const themeSelect = el('select', { class: 'rpt-input' }, [
      el('option', { value: 'auto', text: '跟随酒馆（自动判断明暗）' }),
      el('option', { value: 'dark', text: '始终用深色' }),
      el('option', { value: 'light', text: '始终用浅色' }),
    ]);
    themeSelect.value = settings.theme || 'auto';

    const sortSelect = el('select', { class: 'rpt-input' }, [
      el('option', { value: 'created', text: '添加顺序（默认）' }),
      el('option', { value: 'recent', text: '最近使用在前' }),
      el('option', { value: 'frequent', text: '最常用在前' }),
    ]);
    sortSelect.value = settings.sortMode || 'created';

    const hotkeySelect = el('select', { class: 'rpt-input' }, [
      el('option', { value: 'off', text: '关闭' }),
      el('option', { value: 'alt+p', text: 'Alt + P（默认）' }),
      el('option', { value: 'ctrl+shift+p', text: 'Ctrl + Shift + P' }),
      el('option', { value: 'ctrl+.', text: 'Ctrl + .' }),
    ]);
    hotkeySelect.value = settings.hotkey || 'alt+p';

    const canBackup = backupAvailable();
    const autoBackupBox = el('input', { type: 'checkbox' });
    autoBackupBox.checked = !!settings.autoBackup && canBackup;
    autoBackupBox.disabled = !canBackup;
    const backupStatus = el('div', { class: 'rpt-hint' });
    const refreshBackupStatus = () => {
      if (!canBackup) {
        backupStatus.textContent = '当前酒馆助手没有文件接口，自动备份不可用（需要酒馆助手 4.12+）。手动导出条目不受影响。';
      } else if (settings.lastBackupAt) {
        backupStatus.textContent = `上次备份：${new Date(settings.lastBackupAt).toLocaleString('zh-CN', { hour12: false })}（文件 ${settings.backupFileName || BACKUP_FILENAME}，在酒馆存档 users/files/ 里）`;
      } else {
        backupStatus.textContent = '还没有备份过。开启后条目或设置变更会自动备份到酒馆存档 users/files/。';
      }
    };
    refreshBackupStatus();

    const aiBox = el('input', { type: 'checkbox' });
    aiBox.checked = !!settings.aiNpcExtract;

    const body = el('div', {}, [
      el('div', { class: 'rpt-hint', style: 'margin-bottom:12px;' }, [
        '把常写的角色名、台词格式存成条目，点一下注入输入框，光标停在预设位置。',
        '注入内容里用 ',
        el('kbd', { text: '|' }),
        ' 标记光标落点。',
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '注入方式' }),
        modeSelect,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '追加时与已有内容的分隔符（只对「追加」有效）' }),
        sepSelect,
      ]),
      el('div', { class: 'rpt-row' }, [
        el('label', {}, [autoClose, ' 注入后自动收起面板']),
      ]),
      el('div', { class: 'rpt-row' }, [
        el('label', {}, [showBall, ' 显示悬浮球']),
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '面板配色' }),
        themeSelect,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '条目排序（置顶永远在前）' }),
        sortSelect,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '打开/关闭面板快捷键' }),
        hotkeySelect,
        el('div', { class: 'rpt-hint', text: '面板打开时可用 ↑↓ 选条目、Enter 注入、Esc 关闭。若与浏览器或其他扩展冲突，换一个或关闭。' }),
      ]),
      el('hr', { style: 'border:none;border-top:1px solid var(--rpt-border);margin:14px 0;' }),

      el('div', { class: 'rpt-row' }, [
        el('label', {}, [autoBackupBox, ' 自动备份条目与设置到酒馆 files']),
      ]),
      backupStatus,
      el('div', { class: 'rpt-row' }, [
        el('button', {
          class: 'rpt-btn', text: '立即备份', type: 'button',
          onclick: async (e) => {
            e.target.disabled = true;
            await doBackup({ silent: false });
            refreshBackupStatus();
            e.target.disabled = false;
          },
        }),
        el('button', {
          class: 'rpt-btn', text: '从备份恢复…', type: 'button',
          onclick: () => { void restoreFromBackup(); },
        }),
      ]),
      el('div', { class: 'rpt-row' }, [
        el('label', {}, [aiBox, ' AI 辅助 NPC 提取（批量导入里多一个按钮）']),
      ]),
      el('div', { class: 'rpt-hint', text: '开启后，NPC列表里可让当前酒馆模型从开场白与近期聊天提取人名。会把文本发给当前模型，可能产生 API 费用；默认关闭，纯本地扫描不受影响。' }),
      el('hr', { style: 'border:none;border-top:1px solid var(--rpt-border);margin:14px 0;' }),

      el('div', { class: 'rpt-row' }, [
        el('button', { class: 'rpt-btn', text: '📚 预设库', type: 'button', onclick: openLibraryDialog }),
        el('button', { class: 'rpt-btn', text: '导出条目…', type: 'button', onclick: openExportDialog }),
        el('button', { class: 'rpt-btn', text: '导入条目…', type: 'button', onclick: openImportJson }),
      ]),

      el('div', { class: 'rpt-hint' }, [
        '条目存在哪：',
        el('br'),
        '· 「本卡」条目存在',
        el('b', { text: '角色卡自己' }),
        '里（角色卡数据的 extensions 字段），所以分享角色卡时会一起带走；',
        '反过来，',
        el('b', { text: '更新或替换角色卡会让本卡条目变成新卡里的内容' }),
        '——新卡没带就会清空。开着自动备份（酒馆助手 4.12+）时可以从备份恢复；否则更新卡前请先导出备份。',
        el('br'),
        '· 「通用」条目存在酒馆全局变量里，跨角色卡通用，随用户存档。',
      ]),

      el('hr', { style: 'border:none;border-top:1px solid var(--rpt-border);margin:14px 0;' }),

      el('div', { class: 'rpt-danger-zone' }, [
        el('div', { style: 'font-weight:600;margin-bottom:6px;' }, ['危险操作']),
        el('button', { class: 'rpt-btn rpt-danger', text: '清空数据…', type: 'button', onclick: openClearData }),
        el('div', { class: 'rpt-hint', text: '清空前建议先导出备份。' }),
      ]),

      el('div', { class: 'rpt-hint' }, [
        `企鹅提词板 v${SCRIPT_VERSION}`,
        el('br'),
        '要求 SillyTavern 1.18+ / 酒馆助手 4.x+',
      ]),
    ]);

    const save = async () => {
      settings.injectMode = modeSelect.value;
      settings.appendSeparator = sepSelect.value;
      settings.autoCloseAfterInject = autoClose.checked;
      settings.showFloatingBall = showBall.checked;
      settings.theme = themeSelect.value;
      settings.sortMode = sortSelect.value;
      settings.hotkey = hotkeySelect.value;
      if (canBackup) settings.autoBackup = autoBackupBox.checked;
      settings.aiNpcExtract = aiBox.checked;
      // settings 是模块级单例，改动已经落在内存里了；写盘失败必须如实报错，
      // 否则用户看到"已保存"，重载后设置又变回去。
      const ok = await saveStore('global');
      if (!ok) {
        setStatus('设置保存失败');
        return false;                 // 保持弹窗打开，让用户重试
      }
      buildBall();
      const panel = doc.getElementById(PANEL_ID);
      if (panel) applyTheme(panel);
      renderList();
      scheduleAutoBackup();
      log(`设置已保存：注入方式=${settings.injectMode}，分隔符=${settings.appendSeparator}，自动收起=${settings.autoCloseAfterInject}，悬浮球=${settings.showFloatingBall}，配色=${settings.theme}，排序=${settings.sortMode}，快捷键=${settings.hotkey}，自动备份=${settings.autoBackup}，AI提取=${settings.aiNpcExtract}`);
      setStatus('设置已保存');
      return true;
    };

    showModal({
      title: '设置',
      contentEl: body,
      buttons: [
        { text: '取消' },
        { text: '保存', primary: true, onClick: save },
      ],
    });
  }

  /* ==================== 清空数据 ==================== */

  /** 清空指定池（走 mutateStore，失败会回滚） */
  async function clearOnePool(pool) {
    if (pool === 'card' && !cardStore) {
      toast('没有打开角色卡，无法清空本卡池', 'warning');
      return false;
    }
    const res = await mutateStore(pool, (live) => {
      live.entries = [];
      live.importedWorldbookEntries = {};
    });
    if (res.ok) {
      renderAll();
      setStatus(`已清空「${poolName(pool)}」池`);
      toast(`「${poolName(pool)}」池已清空`, 'success');
    }
    return res.ok;
  }

  /** 三次确认后清空 */
  async function clearPools(which) {
    const label = which === 'both' ? '通用池 + 本卡池' : `「${poolName(which)}」池`;
    const countOf = (pool) => (pool === 'card' ? (cardStore ? cardStore.entries.length : 0) : (globalStore ? globalStore.entries.length : 0));
    const total = which === 'both' ? countOf('global') + countOf('card') : countOf(which);

    if (total === 0) { toast('要清空的池子里没有条目', 'warning'); return; }

    const steps = [
      `即将清空 ${label}，共 ${total} 条。这个操作不可撤销，确定继续吗？`,
      [`再确认一次：${label} 的条目会被`, el('b', { text: '全部删除' }), '，包括标题、描述和注入内容。'],
      `最后一次确认：删除后无法恢复（除非你之前导出过备份）。真的清空吗？`,
    ];

    for (let i = 0; i < steps.length; i++) {
      // eslint-disable-next-line no-await-in-loop
      const ok = await askConfirm(
        `清空 ${label}（第 ${i + 1}/3 次确认）`,
        steps[i],
        { danger: true, okText: i === 2 ? '确认清空' : '继续' },
      );
      if (!ok) { toast('已取消清空'); return; }
    }

    if (which === 'global' || which === 'both') await clearOnePool('global');
    if ((which === 'card' || which === 'both') && cardStore) await clearOnePool('card');
  }

  function openClearData() {
    const hasCard = !!cardStore;
    const gCount = globalStore ? globalStore.entries.length : 0;
    const cCount = cardStore ? cardStore.entries.length : 0;

    const makeBtn = (text, which, disabled) => {
      const btn = el('button', {
        class: 'rpt-btn rpt-danger', text, type: 'button',
        onclick: async () => {
          closeModal();
          // 等弹窗关闭再弹确认，避免确认框叠在设置框上
          setTimeout(() => { void clearPools(which); }, 0);
        },
      });
      btn.disabled = !!disabled;
      if (disabled) btn.style.opacity = '.45';
      return btn;
    };

    const body = el('div', {}, [
      el('div', { class: 'rpt-hint' }, [
        '三个选项都是',
        el('b', { text: '不可撤销' }),
        '的，每个都需要连续确认三次。',
        el('br'),
        '注意：本卡池只能清空',
        el('b', { text: '当前打开的那张卡' }),
        '。其他卡的数据要逐张打开才能清。',
      ]),
      el('div', { class: 'rpt-field', style: 'margin-top:12px;' }, [
        el('div', { style: 'font-weight:600;margin-bottom:6px;' }, [`通用池（${gCount} 条）`]),
        makeBtn('清空通用池', 'global', gCount === 0),
      ]),
      el('div', { class: 'rpt-field' }, [
        el('div', { style: 'font-weight:600;margin-bottom:6px;' }, [
          hasCard ? `本卡池（${cCount} 条）` : '本卡池（没有打开角色卡）',
        ]),
        makeBtn('清空本卡池', 'card', !hasCard || cCount === 0),
      ]),
      el('div', { class: 'rpt-field' }, [
        el('div', { style: 'font-weight:600;margin-bottom:6px;' }, ['两个一起清']),
        makeBtn('清空通用池 + 本卡池', 'both', gCount + cCount === 0),
      ]),
    ]);

    showModal({
      title: '清空数据',
      contentEl: body,
      buttons: [{ text: '取消' }],
    });
  }

  /* ==================== 导出 ==================== */

  function openExportDialog() {
    const gCount = globalStore ? globalStore.entries.length : 0;
    const cCount = cardStore ? cardStore.entries.length : 0;
    const hasCard = !!cardStore;

    const target = el('select', { class: 'rpt-input' }, [
      el('option', { value: 'global', text: `通用池（${gCount} 条）` }),
      el('option', { value: 'card', text: hasCard ? `本卡池（${cCount} 条）` : '本卡池（没有打开角色卡）' }),
      el('option', { value: 'both', text: `两个都导（${gCount} + ${cCount} 条）` }),
    ]);
    if (!hasCard) {
      const opt = target.querySelector('option[value="card"]');
      if (opt) opt.disabled = true;
    }
    // 有卡时默认导出本卡池——因为卡池有"更新卡被冲掉"的风险，备份它更重要
    target.value = hasCard ? 'card' : 'global';

    const body = el('div', {}, [
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '导出哪些条目' }),
        target,
      ]),
      el('div', { class: 'rpt-hint' }, [
        '本卡池条目虽然会随角色卡一起导出，但更新/替换角色卡时会被新卡覆盖，',
        '所以更新卡之前单独导出一份本卡池是稳妥做法。',
      ]),
    ]);

    showModal({
      title: '导出条目',
      contentEl: body,
      buttons: [
        { text: '取消' },
        {
          text: '导出',
          primary: true,
          onClick: () => {
            const which = target.value;
            if (which === 'card' && !hasCard) { toast('没有打开角色卡', 'warning'); return false; }
            const payload = {
              __企鹅提词板__: true,
              version: 1,
              exportedAt: new Date().toISOString(),
            };
            let n = 0;
            if (which === 'global' || which === 'both') {
              payload.global = globalStore ? globalStore.entries : [];
              n += payload.global.length;
            }
            if ((which === 'card' || which === 'both') && cardStore) {
              payload.card = cardStore.entries;
              payload.cardName = getCurrentCardName();
              n += payload.card.length;
            }
            if (!n) { toast('要导出的池子里没有条目', 'warning'); return false; }
            downloadJson(payload, which, n);
            return true;
          },
        },
      ],
    });
  }

  function getCurrentCardName() {
    try {
      const fn = G('getCurrentCharacterName');
      if (fn) return fn() || '';
    } catch (e) { /* ignore */ }
    return '';
  }

  /**
   * 群聊成员名。酒馆助手没有群成员接口，改读宿主的 SillyTavern.getContext()：
   * groupId 非空时按 group.members（角色 avatar 文件名）映射回角色名。
   * 任何一步对不上都返回空数组——排除名单少几个名字只是候选多几个，
   * 绝不能让 NPC 扫描因为这里抛错而中断。
   */
  function getGroupMemberNames() {
    try {
      const st = host.SillyTavern;
      if (!st || typeof st.getContext !== 'function') return [];
      const ctx = st.getContext();
      if (!ctx || !ctx.groupId || !Array.isArray(ctx.groups) || !Array.isArray(ctx.characters)) return [];
      const group = ctx.groups.find((g) => g && String(g.id) === String(ctx.groupId));
      if (!group || !Array.isArray(group.members)) return [];
      const byAvatar = new Map();
      for (const c of ctx.characters) {
        if (c && c.avatar && c.name) byAvatar.set(String(c.avatar), String(c.name));
      }
      const names = [];
      for (const m of group.members) {
        const n = byAvatar.get(String(m));
        if (n && !names.includes(n)) names.push(n);
      }
      return names;
    } catch (e) {
      log('读取群聊成员失败，NPC 扫描未排除群成员');
      return [];
    }
  }

  function downloadJson(payload, which, count) {
    const text = JSON.stringify(payload, null, 2);
    const suffix = which === 'both' ? '全部' : poolName(which);
    const stamp = new Date().toISOString().slice(0, 10);
    try {
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url;
      a.download = `企鹅提词板-${suffix}-${stamp}.json`;
      doc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast(`已导出 ${count} 条`, 'success');
    } catch (e) {
      // 下载不可用（某些内嵌环境）：退回复制到剪贴板；确认成功后才报"已复制"，失败走默认错误提示
      copyToClipboard(text).then((ok) => {
        if (ok) toast('已复制到剪贴板（文件下载不可用）');
      });
    }
  }

  /* ==================== 导入 ==================== */

  /** 把导入文件解析成「每个池要导入哪些条目」 */
  function parseImportPayload(data) {
    if (!data || typeof data !== 'object') return null;
    // 新格式：global / card 分开；旧格式（v1.0.0）：entries 就是通用池
    const out = { global: null, card: null, cardName: '' };
    if (Array.isArray(data.global)) out.global = data.global;
    if (Array.isArray(data.card)) out.card = data.card;
    if (out.global === null && out.card === null && Array.isArray(data.entries)) {
      out.global = data.entries;
    }
    if (typeof data.cardName === 'string') out.cardName = data.cardName;
    if (out.global === null && out.card === null) return null;
    return out;
  }

  function openImportJson() {
    const area = el('textarea', { class: 'rpt-textarea', placeholder: '把导出的 JSON 粘贴到这里' });
    area.style.minHeight = '160px';
    const fileInput = el('input', { type: 'file', accept: '.json,application/json' });
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => { area.value = String(reader.result || ''); };
      reader.readAsText(f);
    });

    const body = el('div', {}, [
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', text: '粘贴 JSON' }),
        area,
        el('div', { class: 'rpt-hint' }, [
          el('button', { class: 'rpt-btn', text: '选择文件…', type: 'button', onclick: () => fileInput.click() }),
          ' 导入时会检测标题重名，让你逐个决定怎么处理。',
        ]),
        fileInput,
      ]),
    ]);

    const doImport = async () => {
      let data;
      try {
        data = JSON.parse(area.value);
      } catch (e) {
        toast('JSON 解析失败：' + (e && e.message ? e.message : e), 'error');
        return false;
      }
      const parsed = parseImportPayload(data);
      if (!parsed) {
        toast('这份 JSON 里没有可导入的条目（缺少 global / card / entries 字段）', 'error');
        return false;
      }

      const gIncoming = (parsed.global || []).map(normalizeEntry);
      const cIncoming = (parsed.card || []).map(normalizeEntry);
      const cardAvailable = !!cardStore;
      const sourceCardName = parsed.cardName || '';

      /** 按目标选择算出「每个池要导入哪些条目」 */
      const plan = (which) => {
        const out = { global: [], card: [] };
        if (which === 'global') {
          out.global = gIncoming.concat(cIncoming);
        } else if (which === 'card') {
          out.card = gIncoming.concat(cIncoming);
        } else {
          out.global = gIncoming.slice();
          out.card = cIncoming.slice();
          // 没有角色卡时本卡条目无处可放，退回通用池
          if (!cardAvailable && out.card.length) {
            out.global = out.global.concat(out.card);
            out.card = [];
          }
        }
        return out;
      };

      // ---- 目标选择 ----
      const targetSelect = el('select', { class: 'rpt-input' }, [
        el('option', { value: 'bySource', text: '按来源归位（通用→通用池，本卡→本卡池）' }),
        el('option', { value: 'global', text: '全部导入通用池' }),
        el('option', { value: 'card', text: cardAvailable ? '全部导入本卡池' : '全部导入本卡池（没有打开角色卡）' }),
      ]);
      const cardOpt = targetSelect.querySelector('option[value="card"]');
      if (!cardAvailable && cardOpt) cardOpt.disabled = true;
      if (!cardAvailable) targetSelect.value = 'global';
      else if (!cIncoming.length && gIncoming.length) targetSelect.value = 'bySource';
      else if (!gIncoming.length && cIncoming.length) targetSelect.value = 'bySource';

      const summary = el('div', { class: 'rpt-hint' });
      const conflictBox = el('div', {});
      const resolutions = new Map();

      const renderPlan = () => {
        const which = targetSelect.value;
        const p = plan(which);

        summary.textContent = '';
        summary.appendChild(doc.createTextNode(
          `文件里：通用池 ${gIncoming.length} 条${sourceCardName ? `，来自「${sourceCardName}」的本卡池 ${cIncoming.length} 条` : cIncoming.length ? `，本卡池 ${cIncoming.length} 条` : ''}。`,
        ));
        summary.appendChild(el('br'));
        summary.appendChild(doc.createTextNode(
          `将导入：通用池 ${p.global.length} 条，本卡池 ${p.card.length} 条。`,
        ));
        if (!cardAvailable && cIncoming.length) {
          summary.appendChild(el('br'));
          summary.appendChild(doc.createTextNode('（没有打开角色卡，本卡池条目已改投通用池）'));
        }

        // 冲突检测
        resolutions.clear();
        conflictBox.textContent = '';
        const conflicts = [];
        for (const pool of ['global', 'card']) {
          const store = pool === 'card' ? cardStore : globalStore;
          if (!store) continue;
          for (const entry of p[pool]) {
            const dup = store.entries.find((x) => x.title === entry.title);
            if (dup) conflicts.push({ pool, entry, dup });
          }
        }
        if (!conflicts.length) return;

        conflictBox.appendChild(el('div', { class: 'rpt-hint', text: `有 ${conflicts.length} 个标题重名，请逐个选择处理方式：` }));
        const listBox = el('div', { class: 'rpt-check-list' });
        for (const { pool, entry, dup } of conflicts) {
          const key = `${pool}::${entry.title}`;
          const sel = el('select', { class: 'rpt-input' }, [
            el('option', { value: 'skip', text: '保留我的（跳过这条）' }),
            el('option', { value: 'theirs', text: '用对方的覆盖' }),
            el('option', { value: 'both', text: '两个都留' }),
          ]);
          sel.addEventListener('change', () => resolutions.set(key, sel.value));
          resolutions.set(key, 'skip');
          listBox.appendChild(el('div', { class: 'rpt-check-item' }, [
            el('div', { class: 'rpt-check-main' }, [
              el('div', { class: 'rpt-check-name', text: `${entry.title}　（${poolName(pool)}池）` }),
              el('div', { class: 'rpt-check-preview', text: `我的：${dup.content || '（空）'}` }),
              el('div', { class: 'rpt-check-preview', text: `对方：${entry.content || '（空）'}` }),
              sel,
            ]),
          ]));
        }
        conflictBox.appendChild(listBox);
      };

      targetSelect.addEventListener('change', renderPlan);

      const body = el('div', {}, [
        el('div', { class: 'rpt-field' }, [
          el('label', { class: 'rpt-label', text: '导入到哪' }),
          targetSelect,
        ]),
        summary,
        conflictBox,
      ]);

      const apply = async () => {
        const which = targetSelect.value;
        const p = plan(which);
        let added = 0;
        let replaced = 0;

        // 在任何 await 之前把两个池的引用捕获下来。之前这里是"取出后立刻和自己比"，
        // 恒为真、形同虚设——切了聊天之后循环里重新取到的已经是新卡，守卫照样放行，
        // 导入结果会落进新角色卡，而 CHAT_CHANGED 那边还弹过"操作已取消"。
        const captured = { global: globalStore, card: cardStore };

        for (const pool of ['global', 'card']) {
          const list = p[pool];
          if (!list.length) continue;
          if (!storeStillValid(pool, captured[pool])) return false;

          // 文件自己内部的重名（两个池并成一个池导入，或导出前把标题改重了）不在冲突列表里，
          // 用户没机会选：同一个标题从第二条起按「两个都留」处理，不能悄悄丢掉
          const seenInFile = new Set();
          // eslint-disable-next-line no-await-in-loop
          const res = await mutateStore(pool, (live) => {
            for (const entry of list) {
              // 文件里的 id 可能与池里已有条目重复（手改过或第三方拼接）。
              // 重了会让两条条目在界面上不可区分，点击永远命中第一条。
              if (live.entries.some((x) => x.id === entry.id)) entry.id = newId();

              const idx = live.entries.findIndex((x) => x.title === entry.title);
              if (idx < 0) {
                live.entries.push(entry);
                added++;
                seenInFile.add(entry.title);
                continue;
              }
              const key = `${pool}::${entry.title}`;
              const how = seenInFile.has(entry.title) ? 'both' : resolutions.get(key);
              seenInFile.add(entry.title);
              if (how === 'theirs') {
                entry.id = live.entries[idx].id;
                live.entries[idx] = entry;
                replaced++;
              } else if (how === 'both') {
                const titles = live.entries.map((x) => x.title);
                entry.title = uniqueTitle(entry.title, titles);
                entry.id = newId();
                live.entries.push(entry);
                added++;
              }
            }
          });
          if (!res.ok) {
            toast('导入已中止：数据池被切换或保存失败', 'error');
            return false;
          }
        }

        renderAll();
        setStatus(`导入完成：新增 ${added}，覆盖 ${replaced}`);
        toast(`导入完成：新增 ${added}，覆盖 ${replaced}`, 'success');
        return true;
      };

      renderPlan();

      showModal({
        title: '确认导入',
        contentEl: body,
        wide: true,
        buttons: [
          { text: '取消' },
          { text: '确认导入', primary: true, onClick: apply },
        ],
      });
      return false; // 不关闭当前弹窗，交给确认弹窗处理
    };

    showModal({
      title: '导入条目',
      contentEl: body,
      buttons: [
        { text: '取消' },
        { text: '下一步', primary: true, onClick: doImport },
      ],
    });
  }

  /* ==================== 入口与生命周期 ==================== */

  function registerScriptButton() {
    const appendBtns = GScript('appendInexistentScriptButtons');
    const getBtnEvent = GScript('getButtonEvent');
    const eventOn = GScript('eventOn');
    if (appendBtns && getBtnEvent && eventOn) {
      try {
        appendBtns([{ name: BUTTON_NAME, visible: true }]);
        eventOn(getBtnEvent(BUTTON_NAME), togglePanel);
        log(`已注册脚本按钮「${BUTTON_NAME}」`);
        return true;
      } catch (e) {
        log('注册脚本按钮失败', e);
      }
    } else {
      log('缺少脚本按钮 API，改用输入框旁的按钮');
    }
    return false;
  }

  function injectFallbackEntry() {
    const old = doc.getElementById(ENTRY_ID);
    if (old) old.remove();

    const entry = el('div', {
      id: ENTRY_ID,
      title: '企鹅提词板',
      text: '🐧',
    });
    entry.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:center;width:28px;height:28px;font-size:16px;';
    entry.addEventListener('click', togglePanel);

    try {
      const rightForm = doc.querySelector('#rightSendForm');
      const sendBut = rightForm && rightForm.querySelector('#send_but');
      if (rightForm) {
        if (sendBut) rightForm.insertBefore(entry, sendBut);
        else rightForm.appendChild(entry);
        return;
      }
      const sheld = doc.querySelector('#form_sheld');
      if (sheld) { sheld.appendChild(entry); return; }
      entry.style.cssText += 'position:fixed;right:12px;bottom:12px;z-index:99990;background:rgba(15,23,42,.92);border-radius:50%;color:#fff;';
      doc.body.appendChild(entry);
    } catch (e) {
      logError('注入入口按钮失败', e);
    }
  }

  /**
   * 点击是否落在酒馆输入区里。
   * 必须豁免：用户会先点输入框把光标挪到想插入的位置，再点条目注入。
   * 如果这时面板被"点击外部"逻辑关掉，"插入到光标处"就没法用了。
   */
  function isInSendArea(target) {
    try {
      if (!target || typeof target.closest !== 'function') return false;
      return !!target.closest('#form_sheld, #send_form, #send_textarea, #nonQRFormItems, #rightSendForm');
    } catch (e) {
      return false;
    }
  }

  function registerGlobalHandlers() {
    // 点击面板外部关闭（弹窗打开时不生效；点悬浮球/入口按钮/输入区不算外部）
    onPage(doc, 'mousedown', (e) => {
      if (!panelOpen() || modalOpen()) return;
      const panel = doc.getElementById(PANEL_ID);
      if (panel && panel.contains(e.target)) return;
      const ball = doc.getElementById(BALL_ID);
      if (ball && ball.contains(e.target)) return;
      const entry = doc.getElementById(ENTRY_ID);
      if (entry && entry.contains(e.target)) return;
      if (isInSendArea(e.target)) return;
      closePanel();
    }, true);

    // 键盘：Esc 关闭（弹窗优先）；可选快捷键开关面板；
    // 面板打开且焦点在面板内时，↑↓ 选条目、Enter 注入
    onPage(doc, 'keydown', (e) => {
      if (e.key === 'Escape') {
        if (modalOpen()) { closeModal(); return; }
        if (panelOpen()) closePanel();
        return;
      }
      if (e.isComposing) return;
      // 快捷键都是组合键，打字时不会误触；弹窗开着时不开关面板
      if (!modalOpen() && matchHotkey(e, settings.hotkey)) {
        e.preventDefault();
        togglePanel(true);
        return;
      }
      if (!panelOpen() || modalOpen()) return;
      const panel = doc.getElementById(PANEL_ID);
      if (!panel || !e.target || typeof e.target.closest !== 'function') return;
      // 只在焦点位于面板内时接管方向键/Enter，酒馆输入框里打字不受影响
      if (!panel.contains(e.target)) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!state.visibleIds.length) return;
        e.preventDefault();
        const idx = state.visibleIds.indexOf(state.selectedId);
        const next = e.key === 'ArrowDown'
          ? Math.min(state.visibleIds.length - 1, idx + 1)
          : Math.max(0, idx - 1);
        state.selectedId = state.visibleIds[next < 0 ? 0 : next];
        panel.querySelectorAll('.rpt-item').forEach((n) => {
          const on = n.dataset.id === state.selectedId;
          n.classList.toggle('rpt-selected', on);
          if (on && typeof n.scrollIntoView === 'function') {
            n.scrollIntoView({ block: 'nearest' });
          }
        });
      } else if (e.key === 'Enter') {
        if (e.repeat) return;   // 按住回车连发不能连注入多次
        // 搜索框里回车注入选中条目；按钮上回车保持按钮自身行为
        const tag = e.target.tagName;
        if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        const entry = currentEntries().find((x) => x.id === state.selectedId);
        if (entry) {
          e.preventDefault();
          injectEntry(entry);
        }
      }
    });

    // 窗口尺寸变化：把面板与悬浮球夹回视口
    onPage(host, 'resize', () => {
      const panel = doc.getElementById(PANEL_ID);
      if (panel && !panel.classList.contains('rpt-hidden')) {
        panel.style.left = clamp(parseFloat(panel.style.left) || 8, 8, Math.max(8, host.innerWidth - panel.offsetWidth - 8)) + 'px';
        panel.style.top = clamp(parseFloat(panel.style.top) || 8, 8, Math.max(8, host.innerHeight - panel.offsetHeight - 8)) + 'px';
      }
      const ball = doc.getElementById(BALL_ID);
      if (ball) {
        ball.style.left = clamp(parseFloat(ball.style.left) || 8, 8, Math.max(8, host.innerWidth - ball.offsetWidth - 8)) + 'px';
        ball.style.top = clamp(parseFloat(ball.style.top) || 8, 8, Math.max(8, host.innerHeight - ball.offsetHeight - 8)) + 'px';
      }
    });

    // 切换聊天/角色卡时重载数据
    const events = (typeof tavern_events !== 'undefined' && tavern_events)
      || (host && host.tavern_events)
      || null;
    const eventOn = GScript('eventOn');
    if (events && events.CHAT_CHANGED && eventOn) {
      try {
        eventOn(events.CHAT_CHANGED, () => {
          log('聊天/角色卡变更，重载数据');
          // 弹窗里缓存的是旧数据池的引用，切了上下文就必须关掉，否则保存会写错对象
          if (modalOpen()) {
            closeModal();
            toast('聊天或角色卡已切换，操作已取消', 'warning');
          }
          clearUndoBar();
          state.groupFilter = null;
          state.selectedId = null;
          loadAll();
          if (panelOpen()) renderAll();
        });
      } catch (e) {
        log('注册 CHAT_CHANGED 失败', e);
      }
    }
  }

  /** 启动失败时的可见兜底：往酒馆页面塞一个 ❗ 按钮（用户不会去看 F12） */
  function showFatalError(msg) {
    try {
      const id = `${ENTRY_ID}-fatal`;
      const old = doc.getElementById(id);
      if (old) old.remove();
      const btn = el('div', {
        id: `${ENTRY_ID}-fatal`,
        title: `企鹅提词板启动失败：${msg}\n（点一下复制错误信息）`,
        text: '❗',
      });
      btn.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:999990;width:36px;height:36px;'
        + 'border-radius:50%;display:flex;align-items:center;justify-content:center;'
        + 'background:#d9534f;color:#fff;font-size:18px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.4);';
      btn.addEventListener('click', () => {
        copyToClipboard(`${TAG} 启动失败：${msg}`).then((ok) => {
          if (ok) toast('错误信息已复制到剪贴板', 'info');
        });
      });
      doc.body.appendChild(btn);
    } catch (e) { /* ignore */ }
  }

  function checkVersions() {
    const fnTavern = G('getTavernVersion');
    const fnHelper = G('getTavernHelperVersion');
    let tavern = null;
    let helper = null;
    try { if (fnTavern) tavern = fnTavern(); } catch (e) { /* ignore */ }
    try { if (fnHelper) helper = fnHelper(); } catch (e) { /* ignore */ }

    const problems = [];
    if (tavern && compareVersion(tavern, MIN_TAVERN) < 0) {
      problems.push(`SillyTavern 需要 ${MIN_TAVERN} 以上，当前 ${tavern}`);
    }
    if (helper && compareVersion(helper, MIN_HELPER) < 0) {
      problems.push(`酒馆助手需要 ${MIN_HELPER} 以上，当前 ${helper}`);
    }

    if (problems.length) {
      const msg = `企鹅提词板无法启动：${problems.join('；')}`;
      logError(msg);
      toast(msg, 'error');
      return false;
    }
    log(`环境检查通过：SillyTavern ${tavern || '未知'} / 酒馆助手 ${helper || '未知'}`);
    return true;
  }

  function cleanupStaleInstance() {
    const prev = host[INSTANCE_KEY];
    if (prev && prev !== TOKEN) {
      console.warn(TAG, '检测到另一个实例（可能是新旧版本同时启用），本实例已接管；请到脚本库停用旧版本。');
    }
    host[INSTANCE_KEY] = TOKEN;
    removeOwnNodes();
    closeModal();
  }

  /** 清掉自己注入的所有 DOM（含 v1.0.0 用的 rni- 前缀节点，避免新旧版本并存留残骸） */
  function removeOwnNodes() {
    const ids = [PANEL_ID, STYLE_ID, BALL_ID, ENTRY_ID, `${ENTRY_ID}-fatal`, MODAL_ID];
    for (const id of ids) {
      const node = doc.getElementById(id);
      if (node) node.remove();
    }
    const legacy = [
      `${LEGACY_ID_PREFIX}panel`,
      `${LEGACY_ID_PREFIX}style`,
      `${LEGACY_ID_PREFIX}ball`,
      `${LEGACY_ID_PREFIX}entry`,
      `${LEGACY_ID_PREFIX}entry-fatal`,
    ];
    for (const id of legacy) {
      const node = doc.getElementById(id);
      if (node) node.remove();
    }
  }

  function uninstall() {
    // eventOn 注册的监听会随脚本关闭自动卸载，这里清理自己注入的 DOM 与页面监听
    clearTimeout(backupTimer);
    backupTimer = null;
    backupPending = false;
    clearUndoBar();
    clearBallListeners();
    clearPageListeners();
    // 实例令牌已被更新的版本接管时不要动 DOM——那已经是别人的界面了。
    // 否则用户停用旧版本时，会把新版本的界面一起抹掉。
    if (host[INSTANCE_KEY] === TOKEN) {
      removeOwnNodes();
      delete host[INSTANCE_KEY];
    }
    closeModal();
  }

  /* ==================== 启动 ==================== */

  function init() {
    if (!checkVersions()) return;

    cleanupStaleInstance();
    injectStyles();

    // 先把入口绑上，再做其余初始化——后面的初始化万一报错，用户至少还有入口
    const hasButton = registerScriptButton();
    if (!hasButton) injectFallbackEntry();

    loadAll();
    buildBall();
    registerGlobalHandlers();

    // 卸载清理
    try {
      if (typeof $ === 'function') $(window).on('pagehide', uninstall);
      else host.addEventListener('pagehide', uninstall);
    } catch (e) { /* ignore */ }

    log(`已加载 v${SCRIPT_VERSION}，点脚本按钮「${BUTTON_NAME}」或悬浮球打开面板`);
  }

  // 等酒馆页面就绪（官方要求：用 $() 而不是 DOMContentLoaded）
  try {
    if (typeof $ === 'function') {
      $(() => {
        try { init(); } catch (e) {
          logError('启动失败', e);
          const msg = e && e.message ? e.message : String(e);
          toast('企鹅提词板启动失败：' + msg, 'error');
          showFatalError(msg);
        }
      });
    } else {
      throw new Error('jQuery 不可用');
    }
  } catch (e) {
    logError('启动失败', e);
    // 兜底：直接在页面就绪后启动
    const boot = () => {
      try { init(); } catch (e2) {
        logError('启动失败', e2);
        showFatalError(e2 && e2.message ? e2.message : String(e2));
      }
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
    else boot();
  }
})();
