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
 * 版本要求：SillyTavern 1.18+ / 酒馆助手 4.0.0+
 */
(() => {
  'use strict';

  /* ==================== 常量 ==================== */

  const SCRIPT_VERSION = '1.4.7';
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
    try {
      const th = globalThis.TavernHelper;
      if (th && typeof th[name] === 'function') return th[name].bind(th);
    } catch (e) { /* ignore */ }
    return null;
  };

  /* ==================== 纯函数（可测试，见 test/test-parser.js） ==================== */
  /* __TEST_SLICE_START__ */

  /** 版本号比较：a > b 返回 1，a < b 返回 -1，相等返回 0。剥 v 前缀，预发布版小于正式版 */
  function compareVersion(a, b) {
    const parse = (v) => {
      const raw = String(v == null ? '' : v).trim().replace(/^v/i, '');
      const noBuild = raw.split('+')[0];
      const dash = noBuild.indexOf('-');
      const core = dash >= 0 ? noBuild.slice(0, dash) : noBuild;
      const pre = dash >= 0 ? noBuild.slice(dash + 1) : '';
      return {
        nums: core.split('.').map((n) => parseInt(n, 10) || 0),
        pre: pre ? pre.split('.') : null,
      };
    };
    const pa = parse(a);
    const pb = parse(b);
    const len = Math.max(pa.nums.length, pb.nums.length);
    for (let i = 0; i < len; i++) {
      const x = pa.nums[i] || 0;
      const y = pb.nums[i] || 0;
      if (x !== y) return x > y ? 1 : -1;
    }
    if (!pa.pre && !pb.pre) return 0;
    if (!pa.pre) return 1;
    if (!pb.pre) return -1;
    const plen = Math.max(pa.pre.length, pb.pre.length);
    for (let i = 0; i < plen; i++) {
      if (pa.pre[i] === undefined) return -1;
      if (pb.pre[i] === undefined) return 1;
      const x = pa.pre[i];
      const y = pb.pre[i];
      if (x === y) continue;
      const xn = /^\d+$/.test(x) ? Number(x) : null;
      const yn = /^\d+$/.test(y) ? Number(y) : null;
      if (xn != null && yn != null) return xn > yn ? 1 : -1;
      if (xn != null) return -1;
      if (yn != null) return 1;
      return x < y ? -1 : 1;
    }
    return 0;
  }

  // 控制符 / bidi 控制符 / 零宽字符：名字与标题里剥掉（保留 ZWNJ/ZWJ，波斯语与 emoji 合法）
  // 标题/名字口径剥 LRM/RLM 与阿拉伯字母标记；内容口径保留 LRM/RLM（正文方向标记合法）
  const INVISIBLE_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2060\u206a-\u206f\ufeff\u202a-\u202e\u2066-\u2069]/g;
  const INVISIBLE_CONTENT_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u2060\u206a-\u206f\ufeff\u202a-\u202e\u2066-\u2069]/g;
  function stripInvisible(str, keepNewlineTab) {
    return String(str == null ? '' : str).replace(keepNewlineTab ? INVISIBLE_CONTENT_RE : INVISIBLE_RE, '');
  }
  /** 比较键：NFKC + 剥不可见字符 + 折叠内部空白 + case-fold（与搜索键统一兼容折叠，显示名保留原文） */
  function compareKey(str) {
    return stripInvisible(String(str == null ? '' : str).normalize('NFKC'))
      .replace(/\s+/g, ' ').trim().toLowerCase();
  }
  /**
   * 搜索键：NFKC 全角折叠 + 剥组合变音（拉丁重音、希伯来/阿拉伯元音标记），
   * 土耳其 İ 小写后是 i+组合点、ı 折 i，无变音输入也能搜到。只用于搜索，不用于去重。
   */
  function searchKey(str) {
    return stripInvisible(String(str == null ? '' : str).normalize('NFKC'))
      .replace(/[\u200c\u200d]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
      .replace(/ı/g, 'i')
      .replace(/[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4-\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7-\u06e8\u06ea-\u06ed]/g, '');
  }
  let graphemeSegmenter = null;
  let graphemeSegmenterTried = false;
  /** 把下标吸附到字素簇边界（向前吸附：光标不落在代理对/ZWJ/组合符中间） */
  function snapGraphemeBoundary(text, index) {
    const str = String(text == null ? '' : text);
    let i = Math.min(Math.max(Math.floor(Number(index) || 0), 0), str.length);
    if (i <= 0 || i >= str.length) return i;
    if (!graphemeSegmenterTried) {
      graphemeSegmenterTried = true;
      try {
        if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
          graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
        }
      } catch (e) { graphemeSegmenter = null; }
    }
    if (graphemeSegmenter) {
      try {
        for (const seg of graphemeSegmenter.segment(str)) {
          const end = seg.index + seg.segment.length;
          if (i > seg.index && i < end) return end;
          if (seg.index >= i) break;
        }
        return i;
      } catch (e) { /* 落到手写规则 */ }
    }
    // 手写基本规则：代理对、组合符、变体选择符、emoji 修饰符、ZWJ 链、区域指示符对
    const cpAt = (pos) => {
      const hi = str.charCodeAt(pos);
      if (hi >= 0xd800 && hi <= 0xdbff && pos + 1 < str.length) {
        const lo = str.charCodeAt(pos + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) return { cp: 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00), len: 2 };
      }
      return { cp: hi, len: 1 };
    };
    let guard = 0;
    while (i > 0 && i < str.length && guard++ < 64) {
      const prevCode = str.charCodeAt(i - 1);
      const next = cpAt(i);
      if (prevCode >= 0xd800 && prevCode <= 0xdbff && next.cp >= 0xdc00 && next.cp <= 0xdfff) { i++; continue; }
      if (prevCode === 0x200d) { i += next.len; continue; }
      if (next.cp === 0x200d) { i += 1; continue; }
      if ((next.cp >= 0x0300 && next.cp <= 0x036f) || (next.cp >= 0xfe00 && next.cp <= 0xfe0f)
        || (next.cp >= 0x1f3fb && next.cp <= 0x1f3ff) || next.cp === 0x20e3) { i += next.len; continue; }
      if (next.cp >= 0x1f1e6 && next.cp <= 0x1f1ff) {
        // 区域指示符成对：前面已有奇数个时当前与前一个是一对
        let count = 0; let pos = i;
        while (pos >= 2) {
          const c = cpAt(pos - 2);
          if (c.cp >= 0x1f1e6 && c.cp <= 0x1f1ff && c.len === 2) { count++; pos -= 2; } else break;
        }
        if (count % 2 === 1) { i += next.len; continue; }
      }
      break;
    }
    return i;
  }
  /** 向后吸附到字素边界（选区起点用，宁可多选整个字素也不切开） */
  function snapGraphemeBoundaryBack(text, index) {
    const str = String(text == null ? '' : text);
    let i = Math.min(Math.max(Math.floor(Number(index) || 0), 0), str.length);
    if (i <= 0 || i >= str.length) return i;
    const fwd = snapGraphemeBoundary(str, i);
    if (fwd === i) return i;
    if (graphemeSegmenter) {
      try {
        for (const seg of graphemeSegmenter.segment(str)) {
          if (i > seg.index && i < seg.index + seg.segment.length) return seg.index;
        }
      } catch (e) { /* 落到手写规则 */ }
    }
    // 手写：只要簇还向左延伸（右边是组合符/ZWJ/低代理，或左边是 ZWJ/高代理）就回退
    let start = i;
    let guard = 0;
    while (start > 0 && guard++ < 128) {
      const prevCode = str.charCodeAt(start - 1);
      const nextCode = str.charCodeAt(start);
      const extendsLeft = prevCode === 0x200d
        || (prevCode >= 0xd800 && prevCode <= 0xdbff)
        || (nextCode >= 0x0300 && nextCode <= 0x036f)
        || (nextCode >= 0xfe00 && nextCode <= 0xfe0f)
        || nextCode === 0x200d || nextCode === 0x20e3
        || (nextCode >= 0xdc00 && nextCode <= 0xdfff);
      if (!extendsLeft) break;
      start--;
    }
    return start;
  }

  /**
   * 解析注入内容里的光标标记。
   * 第一个未被转义的 `|` 是光标落点，会被移除；`\|` 表示一个字面竖线。
   * 没有标记时，光标落在文本末尾。
   * @returns {{text: string, cursor: number}}
   */
  function parseContent(text) {
    const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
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
    return { text: out, cursor: snapGraphemeBoundary(out, cursor) };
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
    const old = String(oldValue == null ? '' : oldValue).replace(/\r\n?/g, '\n');
    const text = String(injectText == null ? '' : injectText).replace(/\r\n?/g, '\n');
    let next;
    let base;

    if (mode === 'replace') {
      next = text;
      base = 0;
    } else if (mode === 'cursor') {
      const rawS = Number(selStart);
      const rawE = Number(selEnd);
      const clampedS = clamp(Number.isFinite(rawS) ? Math.floor(rawS) : old.length, 0, old.length);
      const clampedE = clamp(Number.isFinite(rawE) ? Math.floor(rawE) : old.length, 0, old.length);
      // 折叠光标落在字素簇内部时只吸附到一侧（簇尾），不能把选区扩展成整个字素再替换掉
      const collapsed = clampedS === clampedE;
      const s = collapsed
        ? snapGraphemeBoundary(old, clampedS)
        : snapGraphemeBoundaryBack(old, clampedS);
      const e = collapsed ? s : snapGraphemeBoundary(old, clamp(clampedE, s, old.length));
      next = old.slice(0, s) + text + old.slice(e);
      base = s;
    } else {
      // append 不吞尾空白：none 原样接；space 仅草稿不以空白结尾时补；
      // newline 最多把尾随换行序列归一成一个，其余尾空白保留
      if (!old) {
        next = text;
        base = 0;
      } else if (separator === '') {
        next = old + text;
        base = old.length;
      } else if (separator === ' ') {
        const sep = /\s$/.test(old) ? '' : ' ';
        next = old + sep + text;
        base = old.length + sep.length;
      } else {
        const sep = typeof separator === 'string' && separator ? separator : '\n';
        if (sep === '\n') {
          // 尾随换行序列归一手写尾扫 O(n)：正则 (?:[ \t]*\n)+[ \t]*$ 在
          // 数万尾空格上二次回溯（40k 空格约 1.3s），语义等价地从尾部扫
          let tail = old.length;
          while (tail > 0 && (old[tail - 1] === ' ' || old[tail - 1] === '\t')) tail--;
          let normalized = old;
          if (tail > 0 && old[tail - 1] === '\n') {
            for (;;) {
              while (tail > 0 && old[tail - 1] === '\n') tail--;
              while (tail > 0 && (old[tail - 1] === ' ' || old[tail - 1] === '\t')) tail--;
              if (!(tail > 0 && old[tail - 1] === '\n')) break;
            }
            normalized = old.slice(0, tail) + '\n';
          }
          if (normalized.endsWith('\n')) {
            next = normalized + text;
            base = normalized.length;
          } else {
            next = old + '\n' + text;
            base = old.length + 1;
          }
        } else {
          next = old + sep + text;
          base = old.length + sep.length;
        }
      }
    }

    const rawCursor = Number(injectCursor);
    const rel = Number.isFinite(rawCursor) ? Math.floor(rawCursor) : text.length;
    const cursor = snapGraphemeBoundary(next, clamp(base + rel, base, base + text.length));
    return { value: next, cursor };
  }

  /** 新建条目时的默认注入内容（标题里的竖线要转义，否则会被当成光标标记） */
  function defaultContent(title) {
    // 反斜杠和竖线都要转义，否则标题里的这些字符会被 parseContent 当成转义序列
    const safe = String(title == null ? '' : title)
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .replace(/\{\{\s*(?:char|user)\s*\}\}/gi, '\\$&');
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

  /** 条目 source 白名单重建：未知键不保留，数组/对象深拷贝 */
  function sanitizeEntrySource(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    for (const k of ['type', 'worldbook', 'entryName', 'libraryTitle']) {
      if (typeof raw[k] === 'string' && raw[k]) out[k] = sliceSafe(stripInvisible(raw[k]), 200);
    }
    if (raw.npc === true) out.npc = true;
    if (Array.isArray(raw.npcSources)) {
      out.npcSources = raw.npcSources.filter((x) => ['worldbook', 'greeting', 'chat', 'ai', 'npc', 'library'].includes(x));
    }
    if (Number.isFinite(raw.firstMessageId) && raw.firstMessageId >= 0) {
      out.firstMessageId = Math.floor(raw.firstMessageId);
    }
    return Object.keys(out).length ? out : null;
  }

  /**
   * 把任意来源的数据规整成合法条目。
   * 时间戳夹取策略（时钟回拨时自洽、不破坏性清零）：
   *   - lastUsedAt 未来时间夹到 now（不清零，排序另有 min 夹取防未来霸占）；
   *   - createdAt/updatedAt 一年内的未来值原样保留——那多半是回拨前写下的真实时刻，
   *     改成回拨后的 now 是伪造；离谱到一年外才按脏数据回退 now；
   *   - updatedAt 不早于 createdAt。
   */
  function normalizeEntry(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const now = Date.now();
    const saneStamp = (v) => (Number.isFinite(v) && v > 0 && v <= now + 366 * 86400000 ? v : null);
    const createdAt = saneStamp(r.createdAt) == null ? now : saneStamp(r.createdAt);
    const updatedRaw = saneStamp(r.updatedAt);
    return {
      id: typeof r.id === 'string' && r.id ? sliceSafe(stripInvisible(r.id), 200) || newId() : newId(),
      title: typeof r.title === 'string' ? stripInvisible(r.title.replace(/\t/g, ' ')) : '',
      desc: typeof r.desc === 'string' ? stripInvisible(r.desc.replace(/\t/g, ' ')) : '',
      content: typeof r.content === 'string' ? stripInvisible(r.content, true) : '',
      useCount: Number.isFinite(r.useCount) ? Math.min(1000000000, Math.max(0, Math.floor(r.useCount))) : 0,
      lastUsedAt: Number.isFinite(r.lastUsedAt) && r.lastUsedAt > 0
        ? Math.min(Math.floor(r.lastUsedAt), now) : 0,
      // v1.4.0 新增字段，旧数据缺省为未置顶 / 未分组；分组名截到 30 字防 chips 撑爆面板。
      // slice 后再 trim：截断点落在空格上时不留尾空格，保证规整幂等
      pinned: r.pinned === true,
      group: typeof r.group === 'string' ? sliceSafe(stripInvisible(r.group.replace(/\t/g, ' ')).trim(), 30).trim() : '',
      createdAt,
      updatedAt: Math.max(createdAt, updatedRaw == null ? now : updatedRaw),
      source: sanitizeEntrySource(r.source),
    };
  }

  /** 池内重复 id 去重：后出现条目重新生成 id（原地改并返回同一数组） */
  function dedupeEntryIds(entries) {
    const seen = new Set();
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!e || typeof e !== 'object') continue;
      if (typeof e.id !== 'string' || !e.id || seen.has(e.id)) e.id = newId();
      seen.add(e.id);
    }
    return entries;
  }

  // 搜索键缓存：大池每键不重算全池 searchKey；字段指纹变了自动失效
  const entrySearchCache = typeof WeakMap === 'function' ? new WeakMap() : null;
  function entrySearchBlob(e) {
    if (!e || typeof e !== 'object') return '';
    const fp = `${e.title || ''}\u0000${e.desc || ''}\u0000${e.group || ''}`;
    if (entrySearchCache) {
      const hit = entrySearchCache.get(e);
      if (hit && hit.fp === fp) return hit.blob;
    }
    const blob = searchKey(`${e.title || ''} ${e.desc || ''} ${e.group || ''}`);
    if (entrySearchCache) entrySearchCache.set(e, { fp, blob });
    return blob;
  }
  /** 按关键词过滤条目（标题 + 描述 + 分组，忽略大小写） */
  function filterEntries(entries, keyword) {
    const kw = searchKey(keyword);
    const list = Array.isArray(entries) ? entries : [];
    if (!kw) return list.slice();
    return list.filter((e) => entrySearchBlob(e).includes(kw));
  }

  /**
   * 条目排序：置顶永远在前；其余按模式排。
   * mode: 'created' 添加顺序（原序）| 'recent' 最近使用 | 'frequent' 最常用。
   * 同键时保持原序（稳定排序），不打乱用户已经习惯的位置。
   */
  function sortEntries(entries, mode) {
    const now = Date.now();
    const usedAt = (e) => Math.min((e && e.lastUsedAt) || 0, now);   // 未来时间不霸占最近排序
    const list = (Array.isArray(entries) ? entries : []).map((e, i) => ({ e, i }));
    list.sort((a, b) => {
      const pa = a.e && a.e.pinned ? 0 : 1;
      const pb = b.e && b.e.pinned ? 0 : 1;
      if (pa !== pb) return pa - pb;
      if (mode === 'recent') {
        const d = usedAt(b.e) - usedAt(a.e);
        if (d) return d;
      } else if (mode === 'frequent') {
        const d = ((b.e && b.e.useCount) || 0) - ((a.e && a.e.useCount) || 0);
        if (d) return d;
        const d2 = usedAt(b.e) - usedAt(a.e);
        if (d2) return d2;
      }
      return a.i - b.i;
    });
    return list.map((x) => x.e);
  }

  /** 池子里出现过的分组名（去重、按拼音序），未分组不算一个分组 */
  function entryGroups(entries) {
    const seen = new Map();
    for (const e of Array.isArray(entries) ? entries : []) {
      const g = e && typeof e.group === 'string' ? stripInvisible(e.group).trim() : '';
      if (g && !seen.has(compareKey(g))) seen.set(compareKey(g), g);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b, 'zh', { numeric: true }));
  }

  /**
   * 按分组筛选。groupFilter: null/undefined=全部，''=未分组，其余=指定分组名。
   * 契约：undefined 与 null 等价（调用方未设筛选时不误筛成未分组）。
   */
  function filterByGroup(entries, groupFilter) {
    const list = Array.isArray(entries) ? entries : [];
    if (groupFilter == null) return list.slice();
    const want = compareKey(groupFilter);
    return list.filter((e) => {
      const g = e && typeof e.group === 'string' ? e.group.trim() : '';
      return compareKey(g) === want;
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
    const re = /\\?\{\{\s*(char|user)\s*\}\}/gi;
    let last = 0;
    let m;
    while ((m = re.exec(src))) {
      if (m.index > last) segs.push({ start: last, end: m.index, text: src.slice(last, m.index), rep: false });
      const key = m[1].toLowerCase();
      const escaped = m[0].startsWith('\\');
      const value = escaped ? m[0].slice(1)
        : (typeof map[key] === 'string' && stripInvisible(map[key]) ? stripInvisible(map[key]) : null);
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
    return { text: out, cursor: snapGraphemeBoundary(out, cur), missing };
  }

  /**
   * 截断字符串但不切坏代理对（emoji 被切一半会变成乱码发给模型）。
   * 契约：输入本身已是落单代理且未超长时原样返回（不修复既有损坏数据）。
   */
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
    const src = sliceSafe(String(text == null ? '' : text), 20000);
    // 收集所有可解析的 [...] 段再择优：解释文字里的 [2]、思考段的假名
    // 不应抢在真正的 JSON 数组前面。括号配平要尊重字符串与转义，
    // 名字里带 ] 也不会把整段截断；尝试次数有界，'[' 洪水不卡死。
    const extractNames = (items, depth) => {
      const names = [];
      if (!Array.isArray(items) || depth > 4) return names;
      for (const raw of items) {
        if (typeof raw === 'string') names.push(raw);
        else if (Array.isArray(raw)) names.push(...extractNames(raw, depth + 1));
        else if (raw && typeof raw === 'object') {
          // 对象数组只取 name/title，aliases 数组里的别名不算独立候选
          if (typeof raw.name === 'string') names.push(raw.name);
          else if (typeof raw.title === 'string') names.push(raw.title);
        }
      }
      return names;
    };
    const scoreSegment = (parsed, pos) => {
      const rawNames = extractNames(parsed, 0);
      if (!rawNames.length) return null;
      let valid = 0;
      const seen = new Set();
      for (const raw of rawNames) {
        const name = normalizeNpcName(raw);
        if (!name || seen.has(npcCompareKey(name))) continue;
        if (isLikelyPersonName(name, true)) { valid++; seen.add(npcCompareKey(name)); }
      }
      if (!valid) return null;
      const objectBonus = parsed.some((x) => x && typeof x === 'object' && !Array.isArray(x)) ? 2 : 0;
      const fenceBonus = src.slice(Math.max(0, pos - 12), pos).includes('```') ? 3 : 0;
      // 真结果通常在解释/思考之后：位置只作小权重，同分时靠后者胜
      const posBonus = src.length ? (pos / src.length) * 2 : 0;
      return {
        rawNames,
        score: valid * 10 + (valid / rawNames.length) * 5 + objectBonus + fenceBonus + posBonus,
      };
    };
    let best = null;
    let attempts = 0;
    for (let i = 0; i < src.length && attempts < 100; i++) {
      if (src[i] !== '[') continue;
      attempts++;
      let depth = 0;
      let inString = false;
      let escaped = false;
      let endPos = -1;
      for (let j = i; j < src.length; j++) {
        const ch = src[j];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '[') depth++;
        else if (ch === ']') {
          depth--;
          if (depth === 0) { endPos = j; break; }
        }
      }
      if (endPos < 0) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(src.slice(i, endPos + 1).replace(/,\s*\]/g, ']'));
      } catch (e) { continue; }
      if (!Array.isArray(parsed) || !parsed.length) continue;
      const scored = scoreSegment(parsed, i);
      if (scored && (!best || scored.score >= best.score)) best = scored;
    }
    let items = best ? best.rawNames : null;
    if (!items) {
      items = src.split(/[\n,，、;；]+/)
        .map((x) => x.replace(/^[\s\-*•\d.、)）"“”'‘’「」【】]+|[\s"“”'‘’「」【】]+$/g, '').trim())
        .filter(Boolean);
    }
    const out = [];
    const seen = new Set();
    for (const raw of items) {
      if (typeof raw !== 'string') continue;
      const name = normalizeNpcName(raw);
      const key = npcCompareKey(name);
      if (!name || seen.has(key)) continue;
      if (!isLikelyPersonName(name, true)) continue;
      seen.add(key);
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
    // macOS Alt+P 的 event.key 是 'π'，靠物理键 code 兜底；key/code 任一命中即可
    const code = String(event.code == null ? '' : event.code);
    const isP = key === 'p' || code === 'KeyP';
    const isPeriod = key === '.' || code === 'Period';
    const alt = !!event.altKey;
    const ctrl = !!event.ctrlKey;
    const shift = !!event.shiftKey;
    const meta = !!event.metaKey;
    if (meta) return false;
    if (setting === 'alt+p') return isP && alt && !ctrl && !shift;
    if (setting === 'ctrl+shift+p') return isP && ctrl && shift && !alt;
    // Ctrl+. 放宽 Shift（部分布局 '.' 需 Shift 才打出；输入法冲突见设置文案）
    if (setting === 'ctrl+.') return isPeriod && ctrl && !alt;
    return false;
  }

  /** 字符串 → UTF-8 base64（uploadTavernFile 要 base64，中文必须先按 UTF-8 编码） */
  function utf8ToBase64(str) {
    const input = String(str == null ? '' : str);
    // 快速路径：TextEncoder（落单代理同样变 U+FFFD）+ 分块 btoa
    try {
      if (typeof TextEncoder === 'function' && typeof btoa === 'function') {
        const bytes = new TextEncoder().encode(input);
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return btoa(binary);
      }
    } catch (e) { /* 落到手写兜底 */ }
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
   * importedWorldbookEntries 安全化：返回 null 原型对象，世界书名是
   * __proto__/constructor/toString 也不抛错、不污染原型；值只留字符串数组。
   * 落盘 JSON 结构不变。
   */
  function sanitizeImportedWorldbookEntries(raw) {
    const out = Object.create(null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    // 总量上限防对抗数据撑爆存储：书名/条目名截 200 字，书数与总名数封顶（正常量级远够）
    let total = 0;
    for (const k of Object.keys(raw).slice(0, 1000)) {
      const v = raw[k];
      if (!Array.isArray(v)) continue;
      const names = [];
      const seen = new Set();
      for (const n of v) {
        if (typeof n !== 'string' || !n || total >= 20000) continue;
        const name = sliceSafe(stripInvisible(n), 200);
        const key = compareKey(name);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        names.push(name);
        total++;
      }
      out[sliceSafe(stripInvisible(k), 200)] = names;
    }
    return out;
  }

  /** 给某个池记一笔世界书导入记录（危险世界书名安全） */
  function addImportedWorldbookEntry(store, worldbook, entryName) {
    if (!store || typeof worldbook !== 'string' || !worldbook || typeof entryName !== 'string' || !entryName) return;
    if (!store.importedWorldbookEntries || typeof store.importedWorldbookEntries !== 'object'
      || Object.getPrototypeOf(store.importedWorldbookEntries) !== null) {
      store.importedWorldbookEntries = sanitizeImportedWorldbookEntries(store.importedWorldbookEntries);
    }
    const imp = store.importedWorldbookEntries;
    if (!Array.isArray(imp[worldbook])) imp[worldbook] = [];
    if (!imp[worldbook].some((n) => compareKey(n) === compareKey(entryName))) imp[worldbook].push(entryName);
  }

  /** 备份文件名校验（与 sanitizeSettings 同等）：不带路径的 .json */
  function validBackupFileName(name) {
    return typeof name === 'string' && !!name && !/[/\\]/.test(name)
      && !name.includes('..') && /\.json$/i.test(name);
  }

  /** 是否本脚本自己的备份文件名（只删这类文件） */
  function isOwnBackupFileName(name) {
    return validBackupFileName(name)
      && /^penguin-cue-card-backup(?:[-_ .][A-Za-z0-9._ ()-]+)?\.json$/i.test(name);
  }

  /**
   * uploadTavernFile 的实机返回值不是裸文件名，而是带目录的路径
   * （如 /user/files/penguin-cue-card-backup.json，2026-12-19 实机确认）。
   * 只接受已知的 user(s)/files 前缀并剥成裸文件名，其余带路径的一律
   * 返回 ''（按非法处理，不放宽路径注入面）。落盘的 backupFileName
   * 始终是裸文件名，调用 get/delete 时再按各自实机口径拼路径（见下）。
   */
  function normalizeBackupFileName(name) {
    if (typeof name !== 'string') return '';
    const m = name.match(/^(?:[\\/]?users?[\\/]files[\\/])?([^\\/]+)$/i);
    if (!m) return '';
    return validBackupFileName(m[1]) ? m[1] : '';
  }

  /**
   * getTavernFile 实机口径（2026-12-19 本地酒馆 1.18.0/酒馆助手 4.13.0
   * 实测）：它就是 fetch(path)，裸文件名取不到（404），必须传
   * /user/files/<文件名>。此前按文档传裸文件名，从备份恢复一直 404。
   */
  function backupFilePath(name) {
    const bare = normalizeBackupFileName(name);
    return bare ? `/user/files/${bare}` : '';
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
        global: sanitizeImportedWorldbookEntries(o.globalImported),
        card: sanitizeImportedWorldbookEntries(o.cardImported),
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
          ? sanitizeImportedWorldbookEntries(data.importedWorldbookEntries.global) : null,
        card: isPlainObject(data.importedWorldbookEntries.card)
          ? sanitizeImportedWorldbookEntries(data.importedWorldbookEntries.card) : null,
      }
      : null;
    // 条数上限与导入同口径：超限截断并报数，不让对抗备份把恢复拖死
    const capList = (list) => (Array.isArray(list) ? list.slice(0, LIMITS.importEntries) : null);
    const globalRaw = capList(data.global);
    const cardRaw = capList(data.card);
    return {
      backedUpAt: typeof data.backedUpAt === 'string' ? data.backedUpAt : '',
      cardName: typeof data.cardName === 'string' ? data.cardName : '',
      global: globalRaw ? dedupeEntryIds(globalRaw.map(normalizeEntry)) : null,
      card: cardRaw ? dedupeEntryIds(cardRaw.map(normalizeEntry)) : null,
      truncatedCount: (Array.isArray(data.global) ? data.global.length - globalRaw.length : 0)
        + (Array.isArray(data.card) ? data.card.length - cardRaw.length : 0),
      importedWorldbookEntries: imported,
      settings: isPlainObject(data.settings) ? data.settings : null,
      // 恢复时逐条拒绝超限条目并报数用（解析本身不丢条目，无卡备份合并时不误伤）
      oversizedCount: countOversizedEntries(data.global) + countOversizedEntries(data.card),
      groupTruncatedCount: countGroupTruncatedEntries(data.global)
        + countGroupTruncatedEntries(data.card),
    };
  }

  /**
   * 标题分配器：调用方持一个分配器批量分配，内部 Set + per-base 计数，
   * 同名批量导入不再 O(n²)。比较走 compareKey（NFC/零宽/case-fold）。
   */
  function createTitleAllocator(existingTitles) {
    const used = new Set();
    for (const t of existingTitles || []) used.add(compareKey(t));
    const nextByBase = new Map();
    const allocate = (base) => {
      // 分配结果不得超过标题上限：先截基名，加序号时再给序号留位并保唯一
      const maxTitle = LIMITS.entryTitle;
      const name = sliceSafe(
        stripInvisible(String(base == null ? '' : base)).trim() || '未命名', maxTitle,
      ).trim() || '未命名';
      const key = compareKey(name);
      if (!used.has(key)) { used.add(key); return name; }
      let i = nextByBase.get(key) || 2;
      let title = '';
      for (;;) {
        const suffix = ` ${i}`;
        title = sliceSafe(name, Math.max(1, maxTitle - suffix.length)).trim() + suffix;
        if (!used.has(compareKey(title))) break;
        i++;
      }
      used.add(compareKey(title));
      nextByBase.set(key, i + 1);
      return title;
    };
    allocate.add = (title) => { used.add(compareKey(title)); };
    return allocate;
  }

  /** 在已有标题集合里生成一个不重名的标题（重名则追加 2、3、4…） */
  function uniqueTitle(base, existingTitles) {
    return createTitleAllocator(existingTitles)(base);
  }

  /**
   * 从世界书条目里筛出可导入的候选。
   * 已导入过的按名字跳过；keyword 同时匹配条目名与内容摘要。
   */
  function worldbookCandidates(wbEntries, importedNames, keyword) {
    const imported = new Set((importedNames || []).map((n) => compareKey(n)));
    const kw = searchKey(keyword);
    const out = [];
    for (const e of (Array.isArray(wbEntries) ? wbEntries : []).slice(0, 20000)) {
      if (!e) continue;
      const name = stripInvisible(String(e.name == null ? '' : e.name)).trim();
      if (!name || imported.has(compareKey(name))) continue;
      // 先截后折叠：超大 content 不整段 replace
      const preview = sliceSafe(String(e.content == null ? '' : e.content).slice(0, 2000).replace(/\s+/g, ' ').trim(), 60);
      if (kw && !searchKey(name).includes(kw) && !searchKey(preview).includes(kw)) continue;
      // 旧形 disable/disabled 与 enabled 并存时任一停用即停用
      out.push({ name, preview, enabled: e.enabled !== false && e.disable !== true && e.disabled !== true });
      if (out.length >= 2000) break;   // 收集达上限即停，调用方再截 500 并报数
    }
    out.sort((a, b) => a.name.localeCompare(b.name, 'zh', { numeric: true }));
    return out;
  }

  /* ---------- NPC 列表获取（世界书分类 / 台词扫描 / 合并去重） ---------- */

  // 说话人标签里出现、但不是人名的词：代词、泛称、叙事标记（强弱标签都拦）
  const NPC_STOPWORDS = new Set([
      '他', '她', '它', '我', '你', '您', '我们', '你们', '他们', '她们', '自己', '对方', '有人', '此人',
      '那人', '这人', '众人', '人群', '角色', '人物', '主角', '配角', '反派', '男主', '女主',
      '时间', '地点', '场景', '旁白', '叙述者', '系统', '系统提示', '系统公告', '提示', '提示音', '警告', '注意',
      '作者', '读者', '镜头', '画面', '背景', '音乐', '音效', '内心', '心声', '备注', '说明',
      '规则', '设定', '世界', '任务', '奖励', '状态', '属性', '技能', '效果',
      // 状态栏/资料卡字段标签（好感度：+5、攻击力：10 这类行不是台词）
      '好感度', '心情', '体力', '金钱', '位置', '当前', '日期', '天气', '温度', '等级',
      '经验', '生命', '魔法', '饱腹', '精力', '理智', '魅力', '智力', '力量', '敏捷',
      '防御', '攻击', '攻击力', '防御力', '血量', '蓝量', '速度', '幸运', '声望', '关系', '阶段', '进度', '目标', '评价',
      '金币', '好感', '亲密度', '忠诚度', '黑化值', '经验值', '生命值', '魔法值', '体力值', '饱食度',
      '任务进度', '任务状态', '完成进度', '当前状态', '角色状态', '所在位置', '技能等级', '关系状态',
      '年龄', '性别', '身高', '体重', '外貌', '性格', '身份', '职业', '种族', '阵营', '称号', '武器', '装备',
      '姓名', '名字', '生日', '出身', '爱好', '弱点', '动机', '容貌', '气质', '身世',
      // 英文状态/资料字段（比较时大小写不敏感）
      'NPC', 'AI', 'OS', 'PS', 'HP', 'MP', 'Narrator', 'System', 'Assistant',
      'Age', 'Name', 'Gender', 'Level', 'Status', 'Health', 'Mana', 'Experience',
      'Class', 'Race', 'Occupation', 'Personality', 'Appearance', 'Background',
      'Relationship', 'Location', 'Quest', 'Objective', 'Mood', 'Affection',
      'Favorability', 'Height', 'Weight', 'Birthday', 'Hobbies', 'Likes', 'Dislikes',
  ]);
  const NPC_STOPWORDS_LOWER = new Set([...NPC_STOPWORDS].map((w) => w.toLowerCase()));
  // 「人名+字段」后缀：徐渭好感度 / 徐渭年龄 是状态栏，不是说话人
  const NPC_FIELD_SUFFIXES = [
    '好感度', '亲密度', '忠诚度', '攻击力', '防御力', '生命值', '魔法值', '经验值',
    '任务进度', '年龄', '心情', '体力', '血量', '等级', '状态', '进度', '位置', '关系',
  ];
  // 中文常见词作名字时正文提及不计数（平安/希望满篇都是，计了全是噪声）
  const NPC_COMMON_WORD_NAMES = new Set([
      '平安', '幸福', '健康', '快乐', '希望', '自由', '光明', '未来', '胜利', '成功',
      '美丽', '勇敢', '智慧', '力量', '梦想', '青春', '阳光', '温暖', '安宁', '吉祥',
  ]);

  // 职业/身份泛称：弱标签（裸「名：“」）拦下，强标签放行
  const NPC_SOFT_STOPWORDS = new Set([
      '男人', '女人', '少年', '少女', '老者', '老妇', '青年',
      '旁人', '路人', '侍卫', '士兵', '掌柜', '小二', '店员', '服务员', '司机', '医生', '护士',
      '老板', '老板娘', '剑客', '书生', '侠客', '姑娘', '公子', '先生', '小姐',
  ]);
  const NPC_SOFT_LOWER = new Set([...NPC_SOFT_STOPWORDS].map((w) => w.toLowerCase()));
  // 开头括号段的已知分类词（NPC 前缀类）；不在表里的括号段不乱删
  const NPC_CATEGORY_WORDS = new Set([
      'NPC', '角色', '人物', '配角', '登场人物', '主角', '反派', '路人', 'npc',
  ]);

  // 世界书条目里常见的人物设定信号（按字段/分句形态匹配，不裸子串）
  const NPC_PERSON_SIGNALS = [
    '年龄', '性别', '身高', '外貌', '长相', '头发', '眼睛', '声音', '性格', '脾气',
    '身份', '职业', '穿着', '衣着', '关系', '好感', '称呼', '口头禅', '习惯', '爱好',
    '出身', '经历', '擅长', '弱点', '目标', '动机', '容貌', '气质', '身世',
    'age', 'gender', 'personality', 'appearance', 'occupation', 'height', 'hair',
    'eyes', 'voice', 'background', 'relationship', 'hobbies', 'likes', 'dislikes',
  ];

  // 更像地点 / 物品 / 组织 / 规则条目的信号
  const NPC_NEGATIVE_SIGNALS = [
    '地点', '场景', '地图', '位于', '坐落', '人口', '面积', '建筑', '街道', '城门',
    '山脉', '河流', '森林', '岛屿', '大陆', '王国', '帝国', '宗门', '门派', '势力',
    '组织', '帮派', '物品', '道具', '价格', '货币', '规则', '系统', '世界观', '节日',
    '食物', '商店', '任务奖励', '历史事件',
  ];
  // 英文组织/地点/物品信号（词边界匹配，英文条目不再因负表纯中文逃逸）
  const NPC_NEGATIVE_EN = [
    'kingdom', 'empire', 'guild', 'clan', 'sect', 'faction', 'organization',
    'city', 'town', 'village', 'castle', 'palace', 'forest', 'mountain',
    'river', 'island', 'continent', 'shop', 'market', 'academy', 'school',
    'temple', 'tavern', 'weapon', 'artifact', 'item', 'location', 'region',
  ];

  /** 比较键：NFC + 剥不可见字符 + 折叠内部空白 + case-fold；显示名保留原文 */
  function npcCompareKey(name) {
    return compareKey(name);
  }
  // 人名至少含一个字母或数字（纯标点/emoji 不是人名）；\p 不可用时退回常见范围
  let PERSON_CHAR_RE = /[A-Za-z0-9\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff\u0590-\u05ff\u0600-\u06ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
  let MULTIWORD_NAME_RE = null;
  try {
    PERSON_CHAR_RE = new RegExp('[\\p{L}\\p{N}]', 'u');
    // 多词非 ASCII 人名（阿拉伯/希伯来/带重音拉丁/西里尔/希腊等）：每词以字母开头，
    // 只含字母/组合符/撇号/连字符/点；汉字假名多词不放行（叙事句误报面太大）
    const word = "[\\p{Script=Latin}\\p{Script=Arabic}\\p{Script=Hebrew}\\p{Script=Cyrillic}\\p{Script=Greek}\\p{Script=Armenian}\\p{Script=Georgian}][\\p{L}\\p{M}'’.-]*";
    MULTIWORD_NAME_RE = new RegExp(`^${word}(?: ${word}){1,4}$`, 'u');
  } catch (e) { /* 旧内核无 \p 支持：多词只认 ASCII 拉丁 */ }
  let LOOKBEHIND_OK = false;
  try { LOOKBEHIND_OK = new RegExp('(?<![A-Za-z0-9_])x').test(' x'); } catch (e) { LOOKBEHIND_OK = false; }
  const MULTIWORD_STOPWORDS = new Set([
    'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'by', 'for', 'with',
    'he', 'she', 'they', 'it', 'this', 'that', 'was', 'is', 'are', 'were', 'be',
    'said', 'asked', 'replied', 'shouted', 'whispered', 'answered', 'looked', 'turned',
  ]);
  const codePointLength = (s) => [...String(s == null? '': s)].length;

  /** 把各种来源的名字规整成可比较的形式 */
  function normalizeNpcName(raw) {
    // 剥控制/bidi/零宽（保留 ZWNJ/ZWJ），内部空白折叠成单个空格
    let s = stripInvisible(String(raw == null? '': raw).normalize('NFC'))
      .replace(/\s+/g, ' ').trim();
    // 循环剥离：**徐渭**（剑客）、徐渭（剑客）大人 这类组合要剥到稳定为止
    for (let round = 0; round < 6; round++) {
      const before = s;
      s = s.replace(/^\*\*(.+?)\*\*(.*)$/, '$1$2').trim();
      // 开头括号段：已知分类词才删；括号外是设定/职业词而括号内像人名时取括号内
      const bracket = s.match(/^(?:\u3010([^\u3011]{1,16})\u3011|\[([^\]]{1,16})\])\s*(.*)$/);
      if (bracket) {
        const inside = (bracket[1] || bracket[2] || '').trim();
        const rest = (bracket[3] || '').trim();
        if (!rest) s = inside;
        else if (NPC_CATEGORY_WORDS.has(inside) || NPC_CATEGORY_WORDS.has(inside.toLowerCase())) s = rest;
        else if ((NPC_SOFT_STOPWORDS.has(rest) || /^(的)?(详细)?(设定|介绍|档案|资料|详情|信息)$/.test(rest))
            && inside &&!NPC_STOPWORDS_LOWER.has(inside.toLowerCase())
            &&!/[：:，,。！？；;、（）()\[\]《》“”「」『』"'\\\/]/.test(inside)) {
          s = inside;
        }
        // 未知括号段 + 正常名字：不删，留给人名判定拒绝（宁可漏不可错）
      }
      s = s.replace(/^NPC(?=[\u3400-\u9fff\s\-_：:·])/i, '');
      s = s.replace(/^(角色|人物|配角|登场人物)[\s\-_：:·]+/, '');
      s = s.replace(/^[\s\-_：:·]+/, '');
      s = s.replace(/[（(][^）)]{0,16}[）)]$/, '');
      s = s.replace(/(的)?(详细)?(设定|介绍|档案|资料|详情|信息)$/,
        (m, _a, _b, _c, off) => (off >= 2? '': m));
      s = s.replace(/(大人|先生|小姐|姑娘|公子|前辈|师父|师傅|殿下|陛下)$/,
        (m, _g, off) => (off >= 2? '': m));
      s = s.replace(/[：:，,。！？；;、]+$/, '').trim();
      if (s === before) break;
    }
    return s;
  }

  /**
  * 这个字符串像不像人名。strong=true 允许单字名与职业泛称；
  * 弱标签要求至少两字且不收泛称。长度按 code point 计。
  */
  function isLikelyPersonName(raw, strong) {
    const name = normalizeNpcName(raw);
    if (!name || NPC_STOPWORDS_LOWER.has(name.toLowerCase())) return false;
    if (!strong && NPC_SOFT_LOWER.has(name.toLowerCase())) return false;
    if (!PERSON_CHAR_RE.test(name)) return false;
    const isLatinName = /^[A-Za-z][A-Za-z .'\-]*$/.test(name);
    const isMultiwordName = /\s/.test(name)
      && (isLatinName || (MULTIWORD_NAME_RE && MULTIWORD_NAME_RE.test(name)));
    if (codePointLength(name) > (isMultiwordName? 30: 14)) return false;
    if (!strong && codePointLength(name) < 2) return false;
    if (/[：:，,。！？；;、（）()\u3010\u3011\[\]《》“”「」『』"\\\/^$*+?{}|<>]/.test(name)) return false;
    if (/^\d+$/.test(name)) return false;
    if (/^(npc|ai|os|ps|hp|mp|gm|dm)$/i.test(name)) return false;
    if (/\s/.test(name) &&!isMultiwordName) return false;
    if (isMultiwordName) {
      const words = name.split(/\s+/);
      if (words.length > 5) return false;
      // 叙事句里的功能词/说话动词出现即拒绝（van/von/de 这类贵族小词不在表里）
      if (words.some((w) => MULTIWORD_STOPWORDS.has(w.toLowerCase().replace(/\.$/, '')))) return false;
    }
    if (/(们|的|了|是|在|把|被|给|对|和|与|就|都|也|还|又|正|已|将|要|会|能)$/.test(name)) return false;
    if (/(内心|心声|独白|旁白|视角|提示|说明|状态|属性|效果|警告|任务|奖励|系统|规则|设定|时间|地点|场景|背景|音乐|音效|备注|注意|OS)$/i.test(name)) return false;
    // 人名+状态字段后缀（徐渭好感度）不是说话人
    for (const suffix of NPC_FIELD_SUFFIXES) {
      if (name.length > suffix.length && name.endsWith(suffix)) return false;
    }
    if (isMultiwordName) {
      const words = name.split(/\s+/);
      if (words.length > 1 && NPC_STOPWORDS_LOWER.has(words[words.length - 1].toLowerCase())) return false;
    }
    // 叙事动作残片不是人名
    if (/(转头|回头|抬头|低头|笑着|看着|望着|盯着|闻言|忍不住|话音|与此同时|片刻之后)/.test(name)) return false;
    if (/^第.{1,3}(章|节|回|幕|卷)$/.test(name)) return false;
    return true;
  }

  const NPC_ACTION_MARKERS = [
    '转过头', '转头', '回过头', '回头', '抬起头', '抬头', '低下头', '低头',
    '笑了起来', '笑着', '看着', '望着', '盯着', '瞥了', '皱起眉', '皱眉',
    '叹了口气', '点了点头', '摇了摇头', '闻言', '忍不住', '话音刚落', '话音未落',
    '沉默片刻', '与此同时', '片刻之后', '半晌之后',
  ];
  const NPC_NARRATIVE_PREFIXES = [
    '与此同时', '片刻之后', '半晌之后', '话音刚落', '话音未落', '沉默片刻',
    '这时', '此时', '随后', '接着', '然后', '突然', '只见', '闻言', '忍不住',
  ];

  /**
  * 叙事动作式说话人规整：徐渭转头笑着说道 → 徐渭；与此同时徐渭说道 → 徐渭；
  * 规整不出可信人名就返回 ''（放弃，宁可漏不可误报）。
  * 有词典时优先认词典名（出现位置最靠前的那个是主语）。
  */
  /** 词典预规整：名字只规整一次，按首字索引，跨分块/跨楼层复用 */
  function prepareDictionary(names) {
    const list = [];
    const seen = new Set();
    for (const n of names || []) {
      const name = normalizeNpcName(n);
      if (!name || seen.has(npcCompareKey(name))) continue;
      seen.add(npcCompareKey(name));
      list.push(name);
    }
    const byFirst = new Map();
    for (const name of list) {
      const first = name[0];
      if (!byFirst.has(first)) byFirst.set(first, []);
      byFirst.get(first).push(name);
    }
    return { names: list, byFirst };
  }

  function cleanNarrativeSpeaker(raw, dictionaryNames) {
    let s = normalizeNpcName(raw);
    if (!s) return '';
    // 剥尾部说话动词（单字动词只在前缀够长或代词时剥，保住王道/张问）
    const verb = s.match(/^(.*?)(低声道|沉声道|轻声道|冷声道|高声道|冷笑道|苦笑道|开口道|喃喃道|说道|问道|答道|喊道|叫道|笑道|叹道|开口|说|道|问|答|喊|笑|叹)$/);
    if (verb && (verb[2].length >= 2 || codePointLength(verb[1]) >= 2 || NPC_STOPWORDS.has(verb[1]))) {
      s = verb[1];
    }
    // 副词粘名：徐渭缓缓 / 徐渭轻声
    const adv = s.replace(/(缓缓|轻轻|慢慢|低低|沉沉|冷冷|淡淡|微微|静静|默默|悄悄|幽幽|悠悠|徐徐|款款|喃喃|轻声|低声|沉声|冷声|高声|柔声|厉声|颤声|哑声)$/, '');
    if (adv!== s) {
      if (codePointLength(adv) < 2) return '';
      s = adv;
    }
    const hasAction = NPC_ACTION_MARKERS.some((m) => s.includes(m))
      || NPC_NARRATIVE_PREFIXES.some((m) => s.startsWith(m))
      || /^.{2,6}?对.{1,6}?说$/.test(s);
    if (!hasAction) return s;
    // 词典佐证：动作短语里出现位置最靠前的词典名是说话人（预规整词典按首字查）
    const prepared = dictionaryNames && dictionaryNames.byFirst
      ? dictionaryNames : prepareDictionary(dictionaryNames || []);
    let best = null;
    for (let i = 0; i < s.length; i++) {
      const cands = prepared.byFirst.get(s[i]);
      if (!cands) continue;
      for (const d of cands) {
        if (s.startsWith(d, i)
          && (!best || i < best.idx || (i === best.idx && d.length > best.name.length))) {
          best = { name: d, idx: i };
        }
      }
      if (best && best.idx === i) {
        // 已找到最靠前位置，只需确认同位置最长者（上面已比），可提前结束
        // 但同位置更长名也在同一 cands 里，已遍历完
        break;
      }
    }
    if (best) return best.name;
    // 对…说 结构：徐渭对沈砚说 → 徐渭
    const toSay = s.match(/^(.{2,6}?)对.{1,6}?说$/);
    if (toSay && isLikelyPersonName(toSay[1], false)) return toSay[1];
    // 剥叙事前缀后看剩余
    let rest = s;
    let stripped = true;
    while (stripped) {
      stripped = false;
      for (const pre of NPC_NARRATIVE_PREFIXES) {
        if (rest.startsWith(pre) && rest.length > pre.length) {
          rest = rest.slice(pre.length).replace(/^[，,、\s]+/, '');
          stripped = true;
        }
      }
    }
    if (rest!== s) {
      if (!NPC_ACTION_MARKERS.some((m) => rest.includes(m)) && isLikelyPersonName(rest, false)) return rest;
      s = rest;
    }
    // 动作标记前的人名：徐渭转头笑着 → 徐渭；徐渭看着沈砚 → 徐渭
    let cut = -1;
    for (const m of NPC_ACTION_MARKERS) {
      const idx = s.indexOf(m);
      if (idx > 0 && (cut < 0 || idx < cut)) cut = idx;
    }
    if (cut > 0) {
      const prefix = s.slice(0, cut);
      if (codePointLength(prefix) >= 2 && codePointLength(prefix) <= 6
          && isLikelyPersonName(prefix, false)) return prefix;
    }
    return '';
  }

  /**
  * 从一段聊天文本里提取「说话人标签」。
  * strength: strong=/**名**，normal=名：“”/名：台词，
  * weak=动词式/无冒号引号式（单次出现不自动勾选，见 scanChatForNpcs）。
  * 按命中位置去重后正常计数：行首与行内同一命中只计一次。
  * @returns {{name: string, count: number, weakCount: number, strongCount: number, snippet: string}[]}
  */
  const SPEAKER_KNOWN_TAGS_RE = /<\/?(?:div|span|p|br|hr|b|i|u|s|strong|em|small|sub|sup|a|img|ul|ol|li|table|thead|tbody|tr|td|th|h[1-6]|blockquote|pre|code|details|summary|section|article|header|footer|main|nav|aside|figure|figcaption|font|center|ruby|rt|rp)(?:\s[^<>]{0,200})?\/?>/gi;
  const SPEAKER_NAME_CHARS = '[^\\s：:，,。！？；;、（）()\\u3010\\u3011“”「」『』]';
  // 拉丁名：每词长度有界、词内不含空格、最多 5 词，段间不重叠，
  // 长英文行不会灾难性回溯（旧模式字符类含空格且与后续分组重叠）
  const SPEAKER_LATIN_WORD = "[A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f][A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f\u0300-\u036f.'\\-]{0,24}";
  const SPEAKER_LATIN_NAME = `${SPEAKER_LATIN_WORD}(?: ${SPEAKER_LATIN_WORD}){0,4}`;
  const SPEAKER_VERB_RE = new RegExp(`^(${SPEAKER_NAME_CHARS}{1,20}?)(?:低声道|沉声道|轻声道|冷声道|高声道|冷笑道|苦笑道|笑道|叹道|说道|问道|答道|喊道|叫道|开口道|喃喃道|开口|低语|沉声|轻声|提醒|补充|解释|反驳|打断|说|道|问|答|喊|笑|叹)\\s*[:：]`);
  const SPEAKER_LATIN_SAID_RE = new RegExp(`^(${SPEAKER_LATIN_NAME})\\s+(?:said|asked|replied|shouted|whispered|answered)\\s*[:：]`, 'i');
  const SPEAKER_LATIN_QUOTE_RE = new RegExp(`^(${SPEAKER_LATIN_NAME})\\s*[:：]\\s*[“「『"]`);
  const SPEAKER_LATIN_COLON_RE = new RegExp(`^(${SPEAKER_LATIN_NAME})\\s*[:：]\\s*\\S`);
  const SPEAKER_QUOTE_RE = new RegExp(`^(${SPEAKER_NAME_CHARS}{1,20})(?:（[^）]{0,20}）)?\\s*[:：]\\s*[“「『"]`);
  const SPEAKER_BRACKET_QUOTE_RE = new RegExp(`^(${SPEAKER_NAME_CHARS}{2,12})[「『]`);
  const SPEAKER_COLON_RE = new RegExp(`^(${SPEAKER_NAME_CHARS}{2,6})(?:（[^）]{0,20}）)?\\s*[:：]\\s*\\S`);
  const SPEAKER_INLINE_PATTERNS = [
    { re: new RegExp(`(?:^|[。！？…\\n”」』；;])\\s*\u3010([^\u3011]{1,14})\u3011`, 'g'), strength: 'strong'},
    { re: new RegExp(`(?:^|[。！？…\\n”」』；;])\\s*(${SPEAKER_LATIN_NAME})\\s*[:：]\\s*[“「『"]`, 'g'), strength: 'normal'},
    { re: new RegExp(`(?:^|[。！？…\\n”」』；;])\\s*(${SPEAKER_NAME_CHARS}{1,20})(?:（[^）]{0,20}）)?\\s*[:：]\\s*[“「『"]`, 'g'), strength: 'normal'},
    { re: new RegExp(`(?:^|[。！？…\\n”」』；;])\\s*(${SPEAKER_NAME_CHARS}{1,20}?)(?:说道|问道|答道|喊道|笑道|叹道|说|道|问|答)\\s*[:：]`, 'g'), strength: 'weak', verb: true},
    { re: new RegExp(`(?:^|[。！？…\\n”」』；;])\\s*(${SPEAKER_NAME_CHARS}{2,12})[「『]`, 'g'), strength: 'weak'},
  ];

  function extractSpeakerNames(text, options) {
    const opts = options || {};
    const dictionaryNames = opts.preparedDictionary
      || prepareDictionary(opts.dictionaryNames
        || (opts.dictionary || []).map((d) => (d && d.name) || ''));
    const out = [];
    const byKey = new Map();
    const seenPositions = new Set();
    const push = (raw, snippet, strength, position) => {
      const cleaned = cleanNarrativeSpeaker(raw, dictionaryNames);
      if (!cleaned) return;
      const name = normalizeNpcName(cleaned);
      if (!isLikelyPersonName(name, strength === 'strong')) return;
      const key = npcCompareKey(name);
      if (position!= null) {
        const posKey = `${key}@${position}`;
        if (seenPositions.has(posKey)) return;
        seenPositions.add(posKey);
      }
      let item = byKey.get(key);
      if (!item) {
        item = {
          name, count: 0, weakCount: 0, strongCount: 0,
          snippet: sliceSafe(String(snippet || '').replace(/\s+/g, ' ').trim(), 60),
        };
        byKey.set(key, item);
        out.push(item);
      }
      item.count++;
      if (strength === 'weak') item.weakCount++;
      else item.strongCount++;
    };

    // 预处理：去代码块与已知 HTML 标签（限标签长度，消除 O(n²)，
    // 也不吞尖括号里的台词——未知标签原样保留）
    SPEAKER_KNOWN_TAGS_RE.lastIndex = 0;
    const cleaned = String(text == null? '': text)
      .replace(/```[\s\S]*?```/g, '\n')
      .replace(SPEAKER_KNOWN_TAGS_RE, '\n');

    const lines = cleaned.split('\n');
    let lineStart = 0;
    for (const rawLine of lines) {
      const thisStart = lineStart;
      lineStart += rawLine.length + 1;
      const line = rawLine.trim().replace(/^>\s*/, '').replace(/^[-•·]\s*/, '')
        .replace(/^\*(?!\*)\s*/, '').replace(/^\d{1,3}[.、)]\s*/, '');
      if (!line) continue;
      const lineText = line.replace(/^(与此同时|片刻之后|半晌之后|话音刚落|话音未落)[，,、\s]*/, '');
      const posOf = (captured) => {
        const idx = rawLine.indexOf(captured);
        return thisStart + (idx >= 0? idx: 0);
      };
      let m;
      if ((m = lineText.match(/^\u3010([^\u3011]{1,14})\u3011/))) { push(m[1], lineText, 'strong', posOf(m[1])); continue;}
      if ((m = lineText.match(/^\*\*([^*]{1,14})\*\*\s*(?:[:：]\s*)?[“「『"]/))) { push(m[1], lineText, 'strong', posOf(m[1])); continue;}
      if ((m = lineText.match(/^\*\*([^*]{1,14})\*\*\s*[:：]/))) { push(m[1], lineText, 'strong', posOf(m[1])); continue;}
      // 英文空格名/撇号名：Mary Jane Watson: "..." / O'Brien: "..."
      if ((m = lineText.match(SPEAKER_LATIN_SAID_RE))) {
        push(m[1], lineText, 'weak', posOf(m[1])); continue;
      }
      if ((m = lineText.match(SPEAKER_LATIN_QUOTE_RE))) { push(m[1], lineText, 'normal', posOf(m[1])); continue;}
      if ((m = lineText.match(SPEAKER_LATIN_COLON_RE))) { push(m[1], lineText, 'normal', posOf(m[1])); continue;}
      // 说话动词式（弱标签）必须排在引号式前面
      if ((m = lineText.match(SPEAKER_VERB_RE))) {
        const vn = cleanNarrativeSpeaker(m[1], dictionaryNames);
        if (vn &&!/(写|记|载|传|报|述)$/.test(vn)) push(vn, lineText, 'weak', posOf(m[1]));
        continue;
      }
      if ((m = lineText.match(SPEAKER_QUOTE_RE))) {
        push(m[1], lineText, 'normal', posOf(m[1])); continue;
      }
      // 无冒号引号式：名「…」/名『…』（弱标签）
      if ((m = lineText.match(SPEAKER_BRACKET_QUOTE_RE))) {
        push(m[1], lineText, 'weak', posOf(m[1])); continue;
      }
      if ((m = lineText.match(SPEAKER_COLON_RE))) {
        push(m[1], lineText, 'normal', posOf(m[1])); continue;
      }
    }

    // 行内后续说话人：句号/闭引号/分号之后的位置；形式也算
    for (const { re, strength, verb } of SPEAKER_INLINE_PATTERNS) {
      re.lastIndex = 0;
      let im;
      while ((im = re.exec(cleaned))) {
        const captured = im[1];
        const cleanedName = cleanNarrativeSpeaker(captured, dictionaryNames);
        // 位置按规整后名字在捕获段里的偏移算：**名** 的行内命中与行首粗体命中
        // 落在同一位置去重，不双计
        const innerOffset = cleanedName ? captured.indexOf(cleanedName) : -1;
        const namePos = im.index + im[0].indexOf(captured) + (innerOffset > 0 ? innerOffset : 0);
        if (!cleanedName) continue;
        if ((verb || cleanedName !== captured) && /(写|记|载|传|报|述)$/.test(cleanedName)) continue;
        push(cleanedName, im[0], strength, namePos);
      }
    }
    return out;
  }

  /**
  * 扫描聊天记录找 NPC 候选。词典提及用首字/二元组索引预筛；
  * 拉丁词条单词边界匹配；中文常见词名提及不计数；候选上限 500。
  */
  const scanDictCache = typeof WeakMap === 'function' ? new WeakMap() : null;
  function scanChatForNpcs(messages, options) {
    const opts = options || {};
    const exclude = new Set((opts.excludeNames || [])
        .map((n) => npcCompareKey(normalizeNpcName(n))).filter(Boolean));
    const byKey = new Map();
    const ensure = (name) => {
      const key = npcCompareKey(name);
      let c = byKey.get(key);
      if (!c) {
        c = {
          name, aliases: [], count: 0, speakerCount: 0, mentionCount: 0,
          weakSpeakerCount: 0, strongSpeakerCount: 0,
          firstMessageId: null, lastMessageId: null, snippets: [], fromMessageName: false,
        };
        byKey.set(key, c);
      }
      return c;
    };

    // 词典/自动机跨分块复用：同一 dictionary 数组 + 同排除集只建一次
    const dictCacheKey = (opts.excludeNames || []).slice().sort().join('\u0000');
    const cachedDict = (opts.dictionary && scanDictCache)
      ? scanDictCache.get(opts.dictionary) : null;
    if (cachedDict && cachedDict.key === dictCacheKey) {
      var dict = cachedDict.dict;
      var preparedDictionary = opts.preparedDictionary || cachedDict.preparedDictionary;
      var acNodes = cachedDict.acNodes;
    } else {
    const dictByKey = new Map();
    for (const d of opts.dictionary || []) {
      const n = normalizeNpcName(d && d.name);
      if (!n || exclude.has(npcCompareKey(n))) continue;
      const termTexts = [n,...((d && d.aliases) || []).map(normalizeNpcName).filter(Boolean)]
        .filter((t) => codePointLength(t) >= 2);
      const key = npcCompareKey(n);
      let entry = dictByKey.get(key);
      if (!entry) { entry = { name: n, terms: [], termKeys: new Set()}; dictByKey.set(key, entry);}
      for (const t of termTexts) {
        const tk = npcCompareKey(t);
        if (entry.termKeys.has(tk)) continue;
        entry.termKeys.add(tk);
        entry.terms.push({ text: t, key: tk, common: NPC_COMMON_WORD_NAMES.has(t)});
      }
    }
    var dict = [...dictByKey.values()].filter((d) => d.terms.length);
    var preparedDictionary = opts.preparedDictionary || prepareDictionary(dict.map((d) => d.name));
    // 拉丁词条边界正则预编译，不逐楼重建
    for (const d of dict) {
      for (const t of d.terms) {
        if (/^[A-Za-z]/.test(t.text) && LOOKBEHIND_OK) {
          const escRe = t.text.normalize('NFC').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          t.regex = new RegExp(`(?<![A-Za-z0-9_])${escRe}(?![A-Za-z0-9_])`, 'i');
        }
      }
    }
    // 词典提及用 Aho-Corasick 自动机单趟扫描正文：同前缀词条再多也不逐词 includes
    var acNodes = [{ next: new Map(), fail: 0, out: [] }];
    dict.forEach((d, di) => {
      for (const t of d.terms) {
        if (t.common) continue;
        const needle = t.text.normalize('NFC').toLowerCase();
        let node = 0;
        for (let ci = 0; ci < needle.length; ci++) {
          const ch = needle[ci];
          if (!acNodes[node].next.has(ch)) {
            acNodes[node].next.set(ch, acNodes.length);
            acNodes.push({ next: new Map(), fail: 0, out: [] });
          }
          node = acNodes[node].next.get(ch);
        }
        acNodes[node].out.push({ di, term: t, len: needle.length });
      }
    });
    {
      const queue = [];
      for (const child of acNodes[0].next.values()) queue.push(child);
      for (let qi = 0; qi < queue.length; qi++) {
        const v = queue[qi];
        for (const [ch, u] of acNodes[v].next) {
          let f = acNodes[v].fail;
          while (f && !acNodes[f].next.has(ch)) f = acNodes[f].fail;
          acNodes[u].fail = acNodes[f].next.has(ch) ? acNodes[f].next.get(ch) : 0;
          acNodes[u].out.push(...acNodes[acNodes[u].fail].out);
          queue.push(u);
        }
      }
    }
    if (opts.dictionary && scanDictCache) {
      scanDictCache.set(opts.dictionary, { key: dictCacheKey, dict, preparedDictionary, acNodes });
    }
    }
    const mentionMatches = (text) => {
      const hay = String(text).normalize('NFC');
      const lower = hay.toLowerCase();
      const matched = new Set();
      let node = 0;
      for (let i = 0; i < lower.length; i++) {
        const ch = lower[i];
        while (node && !acNodes[node].next.has(ch)) node = acNodes[node].fail;
        node = acNodes[node].next.has(ch) ? acNodes[node].next.get(ch) : 0;
        for (const hit of acNodes[node].out) {
          if (matched.has(hit.di)) continue;
          if (/^[A-Za-z]/.test(hit.term.text)) {
            const start = i - hit.len + 1;
            const before = start > 0 ? hay[start - 1] : '';
            const after = hay[i + 1] || '';
            if (/[A-Za-z0-9_]/.test(before) || /[A-Za-z0-9_]/.test(after)) continue;
          }
          matched.add(hit.di);
        }
      }
      return matched;
    };

    for (const msg of Array.isArray(messages)? messages: []) {
      if (!msg) continue;
      const id = Number.isFinite(msg.message_id)? msg.message_id: null;
      const text = String(msg.message == null? '': msg.message);
      const snippet = sliceSafe(text.replace(/\s+/g, ' ').trim(), 60);
      const touch = (c, isSpeaker) => {
        c.count++;
        if (isSpeaker) c.speakerCount++; else c.mentionCount++;
        if (id!= null) {
          if (c.firstMessageId == null || id < c.firstMessageId) c.firstMessageId = id;
          if (c.lastMessageId == null || id > c.lastMessageId) c.lastMessageId = id;
        }
        if (snippet && c.snippets.length < 2 &&!c.snippets.includes(snippet)) c.snippets.push(snippet);
      };

      const speakers = new Map();
      const speakerName = normalizeNpcName(msg.name);
      if (msg.role === 'assistant' && speakerName
          &&!exclude.has(npcCompareKey(speakerName)) && isLikelyPersonName(speakerName, true)) {
        ensure(speakerName).fromMessageName = true;
        speakers.set(npcCompareKey(speakerName), { name: speakerName, weak: 0, strong: 1});
      }
      for (const s of extractSpeakerNames(text, { preparedDictionary })) {
        const key = npcCompareKey(s.name);
        if (exclude.has(key)) continue;
        const prev = speakers.get(key) || { name: s.name, weak: 0, strong: 0};
        prev.weak += s.weakCount || 0;
        prev.strong += s.strongCount || 0;
        speakers.set(key, prev);
      }
      const speakerKeys = new Set(speakers.keys());
      for (const info of speakers.values()) {
        const c = ensure(info.name);
        c.weakSpeakerCount += info.weak;
        c.strongSpeakerCount += info.strong;
        touch(c, true);
      }

      if (dict.length && text) {
        for (const di of mentionMatches(text)) {
          const d = dict[di];
          // 别名作说话人时词典提及不重复计
          let speakerIsDict = false;
          for (const tk of d.termKeys) if (speakerKeys.has(tk)) { speakerIsDict = true; break; }
          if (!speakerIsDict) touch(ensure(d.name), false);
        }
      }
    }

    const out = [...byKey.values()];
    for (const c of out) {
      if (c.strongSpeakerCount > 0) {
        c.score = 4 + Math.min(2, c.speakerCount - 1) + (c.fromMessageName? 1: 0);
      } else if (c.weakSpeakerCount >= 2 || (c.weakSpeakerCount >= 1 && c.mentionCount > 0)) {
        c.score = 4;
      } else if (c.weakSpeakerCount === 1) {
        c.score = 3;
      } else {
        c.score = c.mentionCount > 0? 2: 0;
      }
      c.preview = c.snippets[0] || '';
    }
    out.sort((a, b) => b.speakerCount - a.speakerCount || b.count - a.count || a.name.localeCompare(b.name, 'zh'));
    return out.slice(0, 500);
  }

  /** 世界书人物信号按字段/分句形态匹配（行首 age:、年龄：、分句首性格…） */
  const NPC_PERSON_SIGNAL_RES = NPC_PERSON_SIGNALS.map((signal) => (/^[a-z]+$/i.test(signal)
    ? new RegExp(`(^|[\\n;；.。])\\s*${signal}\\s*[:=]`, 'im')
    : new RegExp(`(?:^|[\\n。；;，,、【\\[（(\\s])\\s*${signal}\\s*(?:[:：=]|为|是|[,，、]|[^\\s的测限规])|${signal}\\s*[:：=]`)));
  function countPersonSignalHits(content) {
    const text = String(content || '').slice(0, 5000);
    let hits = 0;
    for (const re of NPC_PERSON_SIGNAL_RES) if (re.test(text)) hits++;
    return hits;
  }

  /**
  * 从世界书条目里筛 NPC 候选并打分。低分候选保留为低可信（不自动勾选），
  * 由调用方设下限与上限防刷屏；双人条目拆成两个候选。
  */
  function worldbookNpcCandidates(wbEntries, worldbookName) {
    const out = [];
    const parseKeys = (rawKeys) => {
      let keys = rawKeys;
      if (typeof keys === 'string') keys = keys.split(/[,，]/);
      if (keys && typeof keys === 'object' &&!Array.isArray(keys)) keys = keys.keys;
      if (typeof keys === 'string') keys = keys.split(/[,，]/);
      return (Array.isArray(keys)? keys: [])
        .filter((k) => typeof k === 'string')
        .map((k) => k.trim()).filter(Boolean);
    };
    for (const e of (Array.isArray(wbEntries)? wbEntries: []).slice(0, 20000)) {
      if (!e) continue;
      const rawName = stripInvisible(String(e.name == null? '': e.name)).trim();
      // 顶层 keys/key 与 strategy.keys 兼容（旧形/异型宿主），strategy 优先
      let keys = parseKeys(e.strategy && e.strategy.keys);
      if (!keys.length) keys = parseKeys(e.keys != null ? e.keys : e.key);
      let secondaryKeys = parseKeys(e.strategy && e.strategy.keys_secondary);
      if (!secondaryKeys.length) secondaryKeys = parseKeys(e.keys_secondary);
      keys = keys.slice(0, 100);            // 触发词只看前 100，防对抗条目拖慢
      secondaryKeys = secondaryKeys.slice(0, 100);
      if (e.use_regex) {
        const noRegex = (k) =>!/[\^$.*+?()[\]{}|\\]/.test(k) &&!k.startsWith('/');
        keys = keys.filter(noRegex);
        secondaryKeys = secondaryKeys.filter(noRegex);
      }
      const content = String(e.content == null? '': e.content);
      // 先截后折叠空白：超大 content 不整段 replace
      const head = content.slice(0, 4000).replace(/\s+/g, ' ').trim().slice(0, 1000);

      const keyNames = keys.map(normalizeNpcName).filter((k) => isLikelyPersonName(k, false));
      const aliasOf = (list) => list.map(normalizeNpcName)
        .filter((k) => k && (isLikelyPersonName(k, false) || NPC_SOFT_STOPWORDS.has(k)
            || (codePointLength(k) === 1 && isLikelyPersonName(k, true))));
      // 别名先去重再截断、优先短称呼；单字别名留作强标签合并（不作正文提及）
      const dedupeAliases = (list) => {
        const seen = new Set();
        const uniq = [];
        list.forEach((a, i) => {
            const key = npcCompareKey(a);
            if (seen.has(key)) return;
            seen.add(key);
            uniq.push({ a, i});
        });
        uniq.sort((x, y) => codePointLength(x.a) - codePointLength(y.a)
            || x.a.localeCompare(y.a, 'zh') || x.i - y.i);
        return uniq.map((x) => x.a);
      };
      const primaryAliases = dedupeAliases(aliasOf(keys));
      const secondaryAliases = dedupeAliases(aliasOf(secondaryKeys))
        .filter((a) =>!primaryAliases.some((p) => npcCompareKey(p) === npcCompareKey(a)));

      // 双人条目：名含 / 或 与 且两部分都在触发词里 → 拆成两个候选
      let displayNames = null;
      const splitParts = rawName.split(/\s*[/／]\s*|\s*与\s*/).map(normalizeNpcName).filter(Boolean);
    if (splitParts.length === 2
        && splitParts.every((part) => keyNames.some((k) => npcCompareKey(k) === npcCompareKey(part)))) {
      displayNames = splitParts;
    } else {
      let displayName = normalizeNpcName(rawName);
      if ((!isLikelyPersonName(displayName, false) || codePointLength(displayName) > 8) && keyNames.length) {
        displayName = keyNames[0];
      }
      if (!displayName ||!isLikelyPersonName(displayName, true)) continue;
      displayNames = [displayName];
    }

    let score = 0;
    const reasons = [];
    const nameBlob = `${rawName} ${keys.join(' ')}`;
    if (/(NPC|npc|角色|人物|配角|登场)/.test(nameBlob)) { score += 3; reasons.push('条目标记为角色');}
    const personHits = countPersonSignalHits(content);
    if (personHits) { score += Math.min(3, personHits); reasons.push('含人物设定字段');}
    // 触发词多于 4 个仍给人名触发词分
    if (keyNames.length) { score += 2; reasons.push('触发词像人名');}
    const firstName = displayNames[0];
    if (head.startsWith(firstName) || head.includes(`${firstName}是`) || head.includes(`名叫${firstName}`)) {
      score += 1; reasons.push('正文以人物介绍开头');
    }
    // 负面信号（第五轮重构）：豁免只给「人物主语隶属谓语」，组织/地点谓语不豁免；
    // 首句任意位置负信号轻扣，覆盖逗号式/非主语式；人名含负词被人物信号对冲。
    const escName = firstName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const firstSentence = (head.split(/[。！？!?\n]/)[0] || '').slice(0, 160);
    const negIn = (text) => NPC_NEGATIVE_SIGNALS.filter((sig) => text.includes(sig))
      .concat(NPC_NEGATIVE_EN.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(text)));
    const negInName = negIn(rawName);
    const negInFirst = negIn(firstSentence);
    // 组织/地点谓语：弟子三千/成员遍布/学生众多、位于/坐落/人口/面积等以条目为主语的陈述
    const orgPredicate = /(弟子|成员|门人|学生)(三千|众多|遍布|遍及|云集|过万|数[百千万十]|们)/.test(firstSentence)
      || (/(城|阁|宗|府|学府|学院|王国|帝国|商店|客栈)$/.test(rawName)
        && new RegExp(`^${escName}[，,]?\\s*(?:住在|居住|城里|城中|之内)`).test(firstSentence))
      || new RegExp(`^${escName}\\s*(?:弟子|成员|门人|学生)`).test(firstSentence)
      || new RegExp(`^${escName}[，,]?\\s*(?:位于|坐落|地处|人口|面积|建筑|街道|城门|遍布|历史悠久)`).test(firstSentence)
      || /(遍布各地|成员遍布|弟子众多|学生众多)/.test(firstSentence);
    // 人物隶属：主语是人、谓语是身份/隶属（是帝国公主/是王国骑士/商店老板娘/宗门弟子/住在某地）
    const personMembership = !orgPredicate && new RegExp(
      `^${escName}(?:是|为|乃|，|,)?[^。；;]{0,28}?(?:弟子|成员|门人|学生|公主|王子|骑士|老板娘|掌柜|猎户|渔民|剑客|书生|侠客|医生|老师|出身|来自|住在|居住|任职|效力)`,
    ).test(firstSentence);
    const subjectIsPlaceOrg = orgPredicate
      || (new RegExp(`^${escName}\\s*(?:是|为|位于|坐落于|坐落在)`).test(firstSentence)
        && negInFirst.length > 0 && !personMembership);
    let negPenalty = 0;
    if (subjectIsPlaceOrg) {
      negPenalty = Math.min(4, Math.max(2, negInFirst.length) * 2);
    } else if (personMembership) {
      negPenalty = 0;   // 林晚是帝国公主这类稀疏条目不误伤
    } else if (negInFirst.length) {
      // 逗号式/非主语式（霜白剑，…商店；大陆东部有一座青云城）首句轻扣
      negPenalty = Math.min(4, negInFirst.length * 2);
      // 人物字段对冲：有明确人物设定时减半，不失去自动勾选
      if (personHits >= 2) negPenalty = Math.ceil(negPenalty / 2);
      if (personHits >= 3) negPenalty = 0;
    }
    // 人名本身含负词（王大陆/李森林/赵岛屿）：有人物信号对冲则不扣，无信号才扣
    if (!subjectIsPlaceOrg && negInName.length && !personMembership) {
      const namePenalty = personHits >= 1 ? 0 : Math.min(2, negInName.length * 2);
      negPenalty = Math.max(negPenalty, namePenalty);
    }
    if (negPenalty) { score -= negPenalty; reasons.push('更像地点/物品/规则条目'); }
    if (/(规则|系统|设定|世界观|指南|说明|协议|格式|模板|指令|须知|总览|目录)/.test(rawName)) score -= 5;
    if (codePointLength(rawName) > 14 || /[。！？]/.test(rawName)) score -= 2;
    // 双人条目分段计分：正文里各自名字附近的人物/负信号分别算，不共享总分双扣
    const perNameScore = (displayName) => {
      if (displayNames.length < 2) return score;
      const idx = head.indexOf(displayName);
      if (idx < 0) return score;
      const seg = head.slice(Math.max(0, idx - 20), idx + 220);
      let delta = 0;
      if (countPersonSignalHits(seg)) delta += 1;
      const segNeg = negIn(seg.split(/[。！？!?]/)[0] || '');
      const segMember = new RegExp(
        `${displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^。；;]{0,28}?(?:弟子|公主|骑士|老板娘|学生|成员)`,
      ).test(seg);
      if (segNeg.length && !segMember && !countPersonSignalHits(seg)) delta -= 2;
      return score + delta;
    };

    for (const displayName of displayNames) {
      const aliases = [...primaryAliases,...secondaryAliases]
        .filter((k) => npcCompareKey(k)!== npcCompareKey(displayName)
          &&!displayNames.some((d) => npcCompareKey(d) === npcCompareKey(k)))
        .slice(0, 6);
      out.push({
          name: displayName,
          aliases,
          score: perNameScore(displayName),
          reasons: reasons.slice(),
          preview: sliceSafe(head, 60),
          enabled: e.enabled!== false && e.disable !== true && e.disabled !== true,
          worldbook: String(worldbookName || ''),
          entryName: rawName || displayName,
          uid: e.uid == null? null: e.uid,
      });
    }
  }
  out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh'));
  return out.slice(0, 500);
  }

  /**
  * 合并多来源 NPC 候选：并查集按名字/别名连通分量合并与排除传播。
  * 已被其他候选作主名的触发词不作别名；被 2+ 世界书候选共享的别名
  * 不单独触发合并/排除。显示名按来源可信度选（世界书>开场白/聊天>AI）。
  * @returns {{candidates: object[], excludedCount: number, truncatedCount: number}}
  */
  function mergeNpcCandidates(candidates, options) {
    const opts = options || {};
    const stripTitleSeq = (t) => String(t == null? '': t)
      .replace(/\s+\d+$/, '').replace(/\s*[（(]\d+[）)]$/, '');
    const exclude = new Set((opts.excludeNames || [])
        .map((n) => npcCompareKey(normalizeNpcName(n))).filter(Boolean));
    const existing = new Set((opts.existingTitles || [])
        .map((t) => npcCompareKey(normalizeNpcName(stripTitleSeq(t)))).filter(Boolean));
    const bannedInitial = new Set([...exclude,...existing]);

    const list = [];
    for (const raw of Array.isArray(candidates)? candidates: []) {
      if (!raw) continue;
      const name = normalizeNpcName(raw.name);
      if (!name) continue;
      const aliases = [];
      const seenAlias = new Set();
      for (const a of (raw.aliases || []).map(normalizeNpcName).filter(Boolean)) {
        const key = npcCompareKey(a);
        if (key === npcCompareKey(name) || seenAlias.has(key)) continue;
        seenAlias.add(key);
        aliases.push(a);
      }
      const sources = Array.isArray(raw.sources)? raw.sources.slice(): [];
      const isWorldbook = sources.includes('worldbook') ||!!raw.worldbook
        || (Array.isArray(raw.worldbookEntries) && raw.worldbookEntries.length > 0);
      list.push({ raw, name, aliases, sources, isWorldbook});
    }

    // 共享别名统计：只看世界书候选
    const wbAliasOwners = new Map();
    list.forEach((c, i) => {
        if (!c.isWorldbook) return;
        for (const a of c.aliases) {
          const key = npcCompareKey(a);
          if (!wbAliasOwners.has(key)) wbAliasOwners.set(key, new Set());
          wbAliasOwners.get(key).add(i);
        }
    });
    for (const c of list) {
      // 低分（<0）世界书候选多半是地点/组织，其别名含人名时不参与合并，防污染真人
      const lowScoreWb = c.isWorldbook && Number.isFinite(c.raw.score) && c.raw.score < 0;
      c.effectiveAliases = lowScoreWb ? [] : c.aliases.filter((a) => {
          const key = npcCompareKey(a);
          const owners = wbAliasOwners.get(key);
          if (owners && owners.size >= 2) return false;
          return true;
      });
    }

    // 并查集：名字/有效别名连通的候选是同一个人
    const parent = list.map((_, i) => i);
    const find = (x) => {
      let r = x;
      while (parent[r]!== r) { parent[r] = parent[parent[r]]; r = parent[r];}
      return r;
    };
    const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra!== rb) parent[rb] = ra;};
    const termOwner = new Map();
    list.forEach((c, i) => {
        for (const term of [c.name,...c.effectiveAliases]) {
          const key = npcCompareKey(term);
          if (termOwner.has(key)) union(i, termOwner.get(key));
          else termOwner.set(key, i);
        }
    });
    const components = new Map();
    list.forEach((c, i) => {
        const root = find(i);
        if (!components.has(root)) components.set(root, []);
        components.get(root).push(i);
    });

    const sourceRank = (c) => {
      if (c.isWorldbook) return 3;
      if (c.sources.includes('greeting') || c.sources.includes('chat')) return 2;
      if (c.sources.includes('ai')) return 1;
      return 0;
    };

    const merged = [];
    let excludedCount = 0;
    for (const indices of components.values()) {
      const banned = indices.some((i) => {
          const c = list[i];
          return bannedInitial.has(npcCompareKey(c.name))
            || c.effectiveAliases.some((a) => bannedInitial.has(npcCompareKey(a)));
      });
      if (banned) { excludedCount++; continue;}

      const ranked = indices.slice().sort((a, b) => {
          const ca = list[a];
          const cb = list[b];
          return sourceRank(cb) - sourceRank(ca)
            || ((Number.isFinite(cb.raw.score)? cb.raw.score: 0) - (Number.isFinite(ca.raw.score)? ca.raw.score: 0))
            || ((Number.isFinite(cb.raw.count)? cb.raw.count: 0) - (Number.isFinite(ca.raw.count)? ca.raw.count: 0))
            || ca.name.localeCompare(cb.name, 'zh')
            || a - b;
      });
      const display = list[ranked[0]];
      const target = {
        name: display.name, aliases: [], score: 0, count: 0,
        firstMessageId: null, lastMessageId: null,
        preview: '', snippets: [], sources: [], worldbookEntries: [],
        enabled: indices.some((i) => list[i].raw.enabled!== false),
        fromMessageName: indices.some((i) =>!!list[i].raw.fromMessageName),
      };
      // 计数：开场白备选页只计出现，与聊天第 0 楼不叠加累计
      let greetingCount = 0;
      let chatCount = 0;
      let otherCount = 0;
      let chatFirst = null;
      const aliasSeen = new Set([npcCompareKey(target.name)]);
      const addAlias = (a) => {
        const key = npcCompareKey(a);
        if (!a || aliasSeen.has(key)) return;
        aliasSeen.add(key);
        target.aliases.push(a);
      };
      for (const i of ranked) {
        const c = list[i];
        const raw = c.raw;
        if (i!== ranked[0]) addAlias(c.name);
        for (const a of c.aliases) addAlias(a);
        target.score = Math.max(target.score, Number.isFinite(raw.score)? raw.score: 0);
        const rawCount = Number.isFinite(raw.count)? raw.count: 0;
        if (c.sources.includes('greeting') &&!c.sources.includes('chat')) greetingCount += Math.min(1, rawCount || 1);
        else if (c.sources.includes('chat')) {
          chatCount += rawCount;
          if (Number.isFinite(raw.firstMessageId)) {
            chatFirst = chatFirst == null? raw.firstMessageId: Math.min(chatFirst, raw.firstMessageId);
          }
        } else otherCount += rawCount;
        if (Number.isFinite(raw.firstMessageId)) {
          target.firstMessageId = target.firstMessageId == null
            ? raw.firstMessageId: Math.min(target.firstMessageId, raw.firstMessageId);
        }
        if (Number.isFinite(raw.lastMessageId)) {
          target.lastMessageId = target.lastMessageId == null
            ? raw.lastMessageId: Math.max(target.lastMessageId, raw.lastMessageId);
        }
        if (!target.preview && raw.preview) target.preview = String(raw.preview);
        for (const sn of raw.snippets || []) {
          if (sn && target.snippets.length < 2 &&!target.snippets.includes(sn)) target.snippets.push(sn);
        }
        for (const src of c.sources) if (src &&!target.sources.includes(src)) target.sources.push(src);
        // 复制 raw.worldbookEntries（AI 二次合并保留世界书出处）
        const wbList = [];
        if (Array.isArray(raw.worldbookEntries)) {
          for (const w of raw.worldbookEntries) {
            if (w && w.worldbook && w.entryName) {
              wbList.push({ worldbook: String(w.worldbook), entryName: String(w.entryName)});
            }
          }
        }
        if (raw.worldbook && raw.entryName) {
          wbList.push({ worldbook: String(raw.worldbook), entryName: String(raw.entryName)});
        }
        for (const wb of wbList) {
          if (!target.worldbookEntries.some((x) => x.worldbook === wb.worldbook && x.entryName === wb.entryName)) {
            target.worldbookEntries.push(wb);
          }
          if (!target.sources.includes('worldbook')) target.sources.push('worldbook');
        }
      }
      target.count = otherCount + (greetingCount && chatFirst === 0
          ? Math.max(chatCount, greetingCount)
          : chatCount + greetingCount);
      if (!target.preview && target.snippets.length) target.preview = target.snippets[0];
      // 别名截断定序：先按长度、再 localeCompare 排序后截 8，不依赖输入顺序
      target.aliases = target.aliases
        .sort((a, b) => codePointLength(a) - codePointLength(b) || a.localeCompare(b, 'zh'))
        .slice(0, 8);
      merged.push(target);
    }

    merged.sort((a, b) => b.score - a.score || b.count - a.count || a.name.localeCompare(b.name, 'zh'));
    const truncatedCount = Math.max(0, merged.length - 500);
    return { candidates: merged.slice(0, 500), excludedCount, truncatedCount};
  }

  /** NPC 候选导入成条目时自动填的描述（不注入；随本卡分享/导出/备份带走） */
  function npcDesc(candidate) {
    const c = candidate || {};
    const parts = ['NPC'];
    const wb = Array.isArray(c.worldbookEntries) && c.worldbookEntries[0];
    if (wb) parts.push(`世界书「${wb.worldbook}」`);
    if (c.firstMessageId!= null) parts.push(`第${c.firstMessageId}楼登场`);
    if (c.count > 1) parts.push(`出现${c.count}次`);
    if (Array.isArray(c.aliases) && c.aliases.length) parts.push(`别名：${c.aliases.join('、')}`);
    return parts.join(' · ');
  }


  /** 数值夹取。契约：max<=min 时返回 min（退化区间取下限，各调用点等价） */
  function clamp(n, min, max) {
    const v = Number(n);
    if (!Number.isFinite(v)) return min;
    if (max < min) return min;
    return Math.min(Math.max(v, min), max);
  }

  /**
   * 批量粘贴名字解析（统计与导入共用同一口径）：
   * 按行拆、行内 tab/逗号/分号分隔（中文名本身不含这些分隔符）；
   * 剥行首编号/符号（1.、2、-、•、【1】等）；
   * 重名按比较键去重并报数。返回 { names, duplicates }。
   */
  function parsePasteNames(text) {
    const src = String(text == null ? '' : text);
    const names = [];
    const seen = new Set();
    let duplicates = 0;
    for (const line of src.split(/\r\n?|\n/)) {
      for (const part of line.split(/[\t,，;；]/)) {
        let name = stripInvisible(part).trim();
        for (let round = 0; round < 2; round++) {
          const before = name;
          name = name.replace(/^(?:【\d+】|\[\d+\]|\(\d+\)|（\d+）|\d+\s*[.、)）:：]|[-•·*#]+)\s*/, '').trim();
          if (name === before) break;
        }
        name = name.replace(/\s+/g, ' ').trim();
        if (!name) continue;
        const key = compareKey(name);
        if (seen.has(key)) { duplicates++; continue; }
        seen.add(key);
        names.push(name);
      }
    }
    return { names, duplicates };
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

  // 规模上限（拒绝服务面，取值宽松不误伤正常用户；README 限制表同步）
  const LIMITS = {
    importFileBytes: 20 * 1024 * 1024,
    importEntries: 20000,
    entryTitle: 200,
    entryDesc: 2000,
    entryContent: 20000,
    pasteNames: 5000,
    poolEntries: 20000,   // 单池总量软上限：导入/粘贴超限明示拒绝，不静默膨胀
  };

  const DEFAULT_SETTINGS = {
    injectMode: 'append',
    appendSeparator: 'newline',
    autoCloseAfterInject: true,
    showFloatingBall: true,
    theme: 'auto',
    ballPosition: null,
    panelPosition: null,
    sortMode: 'created',
    hotkey: 'alt+p',
    autoBackup: true,
    aiNpcExtract: false,
    backupFileName: '',
    lastBackupAt: 0,
  };

  /**
   * 设置白名单重建：未知键不保留、布尔严格（"false" 字符串不算 true）、
   * 时间戳设合理上限、位置只留 {x,y} 深拷贝；返回对象原型正常。
   */
  function sanitizeSettings(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const s = Object.assign({}, DEFAULT_SETTINGS);
    const pickEnum = (key, values) => { if (values.includes(src[key])) s[key] = src[key]; };
    pickEnum('injectMode', ['append', 'replace', 'cursor']);
    pickEnum('appendSeparator', ['newline', 'space', 'none']);
    pickEnum('theme', ['auto', 'dark', 'light']);
    pickEnum('sortMode', ['created', 'recent', 'frequent']);
    pickEnum('hotkey', ['off', 'alt+p', 'ctrl+shift+p', 'ctrl+.']);
    for (const k of ['autoCloseAfterInject', 'showFloatingBall', 'autoBackup', 'aiNpcExtract']) {
      if (typeof src[k] === 'boolean') s[k] = src[k];
    }
    const normalizedBackupName = normalizeBackupFileName(src.backupFileName);
    if (normalizedBackupName) s.backupFileName = normalizedBackupName;
    else if (src.backupFileName === '') s.backupFileName = '';
    const now = Date.now();
    // 时钟回拨时未来备份时间夹到 now，不清零（清零会假报「还没有备份过」）
    if (Number.isFinite(src.lastBackupAt) && src.lastBackupAt > 0) {
      s.lastBackupAt = Math.min(Math.floor(src.lastBackupAt), now);
    }
    for (const k of ['ballPosition', 'panelPosition']) {
      const pos = src[k];
      if (pos && typeof pos === 'object' && !Array.isArray(pos)
        && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        s[k] = { x: clamp(pos.x, -100000, 100000), y: clamp(pos.y, -100000, 100000) };
      }
    }
    return s;
  }

  /**
   * 把导入文件解析成「每个池要导入哪些条目」。
   * 被忽略的池/字段记进 warnings，调用方必须如实提示，不能悄悄丢。
   */
  function parseImportPayload(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const out = { global: null, card: null, cardName: '', warnings: [] };
    if ('global' in data) {
      if (Array.isArray(data.global)) out.global = data.global;
      else out.warnings.push('global 字段不是数组，已忽略通用池部分');
    }
    if ('card' in data) {
      if (Array.isArray(data.card)) out.card = data.card;
      else out.warnings.push('card 字段不是数组，已忽略本卡池部分');
    }
    if ('entries' in data) {
      if (out.global === null && out.card === null && Array.isArray(data.entries)) {
        out.global = data.entries;
      } else if (Array.isArray(data.entries)) {
        out.warnings.push('entries 字段与 global/card 并存，已忽略 entries');
      } else {
        out.warnings.push('entries 字段不是数组，已忽略');
      }
    }
    if (typeof data.cardName === 'string') out.cardName = data.cardName;
    else if ('cardName' in data) out.warnings.push('cardName 字段类型不对，已忽略');
    for (const k of ['settings', 'importedWorldbookEntries']) {
      if (k in data) out.warnings.push(`${k} 字段不会随条目导入，已忽略`);
    }
    const known = new Set(['__企鹅提词板__', '__企鹅提词板备份__', 'version', 'scriptVersion',
      'source', 'backedUpAt', 'exportedAt', 'global', 'card', 'entries', 'cardName',
      'settings', 'importedWorldbookEntries']);
    const unknown = Object.keys(data).filter((k) => !known.has(k));
    if (unknown.length) out.warnings.push(`未知字段已忽略：${unknown.slice(0, 5).join('、')}`);
    if (out.global === null && out.card === null) return null;
    return out;
  }

  /** 单调时钟窗口判断：负差（时钟回拨/假时钟倒退）不算窗口内，避免长时封锁 */
  function withinWindow(startAt, nowAt, windowMs) {
    const diff = Number(nowAt) - Number(startAt);
    return Number.isFinite(diff) && diff >= 0 && diff < windowMs;
  }

  /** 条目是否超过长度上限（批量粘贴/世界书导入/恢复/JSON 导入共用同一口径） */
  function entryOversized(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return String(r.title || '').length > LIMITS.entryTitle
      || String(r.desc || '').length > LIMITS.entryDesc
      || String(r.content || '').length > LIMITS.entryContent;
  }
  function countOversizedEntries(list) {
    return (Array.isArray(list) ? list : []).filter(entryOversized).length;
  }
  /** 分组名超过 30 字会被静默截断，导入/恢复时报数用 */
  function countGroupTruncatedEntries(list) {
    return (Array.isArray(list) ? list : []).filter((e) => e && typeof e.group === 'string'
      && stripInvisible(e.group).trim().length > 30).length;
  }

  /** UTF-8 字节数（导入大小上限按字节算，不按 UTF-16 字符数） */
  function utf8ByteLength(str) {
    const s = String(str == null ? '' : str);
    try {
      if (typeof TextEncoder === 'function') return new TextEncoder().encode(s).length;
    } catch (e) { /* 落到手写计数 */ }
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
      let code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) { code = 0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00); i++; }
        else code = 0xfffd;
      } else if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
    return bytes;
  }

  /**
   * 日志参数格式化。宿主（iframe 另一 realm）抛出的 Error 过不了
   * instanceof 检查，JSON.stringify 又只剩 {}，真实 message 会丢；
   * 这里按 name/message 鸭子类型取，status/code 一并带上。
   */
  function formatLogArg(a) {
    if (typeof a === 'string') return a;
    if (a === null || a === undefined) return String(a);
    if (typeof a === 'object') {
      const message = typeof a.message === 'string' ? a.message : '';
      if (message) {
        const name = typeof a.name === 'string' && a.name ? a.name : 'Error';
        const extra = [];
        if (a.status != null) extra.push(`status=${a.status}`);
        if (a.code != null) extra.push(`code=${a.code}`);
        return `${name}: ${message}${extra.length ? `（${extra.join('，')}）` : ''}`;
      }
    }
    try {
      const s = JSON.stringify(a);
      return s === undefined ? String(a) : s;
    } catch (e) {
      return String(a);
    }
  }

  /** 池是否已空（无条目且无世界书导入记录）：清空时可跳过无谓写盘 */
  function isEmptyStore(store) {
    if (!store || !Array.isArray(store.entries) || store.entries.length) return false;
    const imp = store.importedWorldbookEntries;
    if (!imp || typeof imp !== 'object') return true;
    return Object.values(imp).every((v) => !Array.isArray(v) || v.length === 0);
  }

  /** 日志单条截断，截断时带省略标记 */
  function truncateForLog(msg, max) {
    const limit = Number.isFinite(max) && max > 10 ? Math.floor(max) : 500;
    const s = String(msg == null ? '' : msg);
    return s.length > limit ? `${sliceSafe(s, limit - 1)}…` : s;
  }

  /**
   * 备份时间显示：不可解析或未来超过 24 小时容忍一律返回空（调用方显示「未知时间」），
   * 不把脏时间原样报给用户。
   */
  function formatBackedUpAt(value, nowMs) {
    if (typeof value !== 'string' || !value.trim()) return '';
    const t = new Date(value).getTime();
    if (!Number.isFinite(t)) return '';
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (t > now + 86400000) return '';
    try {
      return new Date(t).toLocaleString('zh-CN', { hour12: false });
    } catch (e) {
      return '';
    }
  }

  /**
   * AI 提取摘录拼装：开场白最多 2000 字，近期聊天从最新楼往回装填剩余预算
   * （旧实现整段截断会把最新楼层切掉），选中的楼层恢复时间顺序。
   */
  function buildAiExcerpt(greetingText, recentLines, maxChars) {
    const budget = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 6000;
    const parts = [];
    let used = 0;
    const greeting = String(greetingText == null ? '' : greetingText).trim();
    if (greeting) {
      const part = `【开场白】\n${sliceSafe(greeting, 2000)}`;
      parts.push(part);
      used = part.length;
    }
    const lines = (Array.isArray(recentLines) ? recentLines : [])
      .map((l) => sliceSafe(String(l == null ? '' : l), 300))
      .filter((l) => l.trim());
    if (lines.length) {
      const header = '【近期聊天】\n';
      let room = budget - used - (parts.length ? 2 : 0) - header.length;
      const picked = [];
      for (let i = lines.length - 1; i >= 0 && room > 0; i--) {
        const cost = lines[i].length + (picked.length ? 1 : 0);
        if (cost > room) {
          if (!picked.length) picked.push(sliceSafe(lines[i], room));
          break;
        }
        picked.push(lines[i]);
        room -= cost;
      }
      if (picked.length) parts.push(header + picked.reverse().join('\n'));
    }
    return sliceSafe(parts.join('\n\n'), budget);
  }

  /* __TEST_SLICE_END__ */

  /* ==================== 状态 ==================== */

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
    lastClosedAt: 0,
    lastClosedAtMono: 0,    // 单调时钟版关闭时刻（墙钟回拨不长时封锁防重开）
    lastClosedSource: '',   // 关闭来源：outside=点击外部（防重开只针对它）
    panelPrevFocus: null,
    modalPrevFocus: null,
    openModalEl: null,
    openModalToken: 0,           // 当前弹窗的令牌，closeModal 靠它避免关错弹窗
    openModalOnClose: null,
    openModalConfirmClose: null, // 脏表单关闭确认：返回提示文案表示需确认
    openModalBusy: false,   // 顶层弹窗异步按钮进行中：Esc/遮罩不关闭
    modalStack: [],              // 设置子弹窗等叠层：关闭上层后恢复下层原 DOM/表单
    flushSearch: null,
    clearSearch: null,
  };

  let disposed = false;
  const pendingTimers = new Set();
  /** 登记计时器，卸载/接管时统一清理；回调入口查 disposed */
  function later(fn, ms) {
    const id = setTimeout(() => {
      pendingTimers.delete(id);
      if (!disposed) fn();
    }, ms);
    pendingTimers.add(id);
    return id;
  }
  function clearLater(id) {
    if (id != null) {
      clearTimeout(id);
      pendingTimers.delete(id);
    }
  }
  function clearAllTimers() {
    for (const id of pendingTimers) clearTimeout(id);
    pendingTimers.clear();
  }
  /** 单调时钟（performance.now）：防重/防重开/撤销过期/AI 总时限用，墙钟回拨不影响 */
  function monoNow() {
    try {
      const perf = host.performance
        || (typeof performance !== 'undefined' ? performance : null);
      if (perf && typeof perf.now === 'function') return perf.now();
    } catch (e) { /* 落到墙钟 */ }
    return Date.now();
  }
  // AI 提取全局单飞状态
  const aiExtractState = { seq: 0, generationId: '', running: false };
  let scriptButtonEvent = null;
  let scriptButtonRegistration = null;
  let chatChangedRegistration = null;
  let lastInjectGuard = { pool: '', id: '', at: 0 };

  /* ==================== 运行日志 ==================== */

  // 面板里有一个可展开的日志区，方便用户截图反馈问题。
  // 只存内存（诊断用，不落盘），环形缓冲，最多 LOG_MAX 条。
  const LOG_MAX = 200;
  const logs = [];
  let logErrorCount = 0;          // 未查看的错误数，用来在按钮上提示

  function pushLog(level, msg) {
    let time = '';
    try {
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      time = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
        + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    } catch (e) {
      time = '';
    }
    logs.push({ time, level, msg: truncateForLog(msg, 500) });
    if (logs.length > LOG_MAX) logs.splice(0, logs.length - LOG_MAX);
    const panel = doc.getElementById(PANEL_ID);
    const box = panel && panel.querySelector('.rpt-logs');
    const expanded = box && !box.classList.contains('rpt-collapsed');
    // 日志区展开但面板不可见/被弹窗遮挡时，用户其实没看见，未读错误照样累加
    const logsVisible = expanded && panel && !panel.classList.contains('rpt-hidden')
      && !state.openModalEl;
    if (level === 'error' && !logsVisible) logErrorCount++;
    if (expanded) renderLogs();
    else if (level === 'error') renderLogButton();
  }

  /** 把 console 风格的参数拼成一行可读文本 */
  function fmtLogArgs(args) {
    return args.map(formatLogArg).join(' ');
  }

  const log = (...args) => { console.info(TAG, ...args); pushLog('info', fmtLogArgs(args)); };
  const logWarn = (...args) => { console.warn(TAG, ...args); pushLog('warn', fmtLogArgs(args)); };
  const logError = (...args) => { console.error(TAG, ...args); pushLog('error', fmtLogArgs(args)); };

  /* ==================== 小工具 ==================== */

  /** 视口尺寸：异常/非有限值时给兜底，位置计算不产 NaN */
  function viewportW() {
    try { const w = Number(host.innerWidth); return Number.isFinite(w) && w > 0 ? w : 1024; }
    catch (e) { return 1024; }
  }
  function viewportH() {
    try { const h = Number(host.innerHeight); return Number.isFinite(h) && h > 0 ? h : 768; }
    catch (e) { return 768; }
  }
  /** thenable 挂 catch 防 unhandled rejection；非 thenable 原样返回 */
  function guardThenable(value, label) {
    try {
      if (value && typeof value.then === 'function') {
        Promise.resolve(value).catch((e) => logWarn(`${label || '异步接口'}失败`, e));
      }
    } catch (e) { logWarn(`${label || '异步接口'}失败`, e); }
    return value;
  }
  /** 宿主写接口假成功判定：false / {ok:false} / {success:false} 都算失败，undefined 是正常返回 */
  function isFailureResult(v) {
    return v === false || (!!v && typeof v === 'object' && (v.ok === false || v.success === false));
  }
  /** 名字归一化：只认非空字符串，Promise/对象一律当取不到（thenable 挂 catch 防未处理拒绝） */
  function safeNameValue(v, label) {
    if (v && typeof v.then === 'function') { guardThenable(v, label || 'getCurrentCharacterName'); return ''; }
    return typeof v === 'string' && v.trim() ? v : '';
  }
  /** 给可能挂死的接口调用加超时；迟到结果被丢弃且其拒绝已被处理 */
  function callWithTimeout(fn, args, ms, label) {
    let timer = null;
    const promise = Promise.resolve().then(() => callApi(fn, ...(args || [])));
    promise.catch(() => {});
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`${label || '接口调用'}超时（${Math.round(ms / 1000)} 秒）`);
        err.isTimeout = true;
        reject(err);
      }, ms);
    });
    return Promise.race([promise, timeout]).then(
      (v) => { clearTimeout(timer); return v; },
      (e) => { clearTimeout(timer); throw e; },
    );
  }
  const settingsSummary = () => `注入方式=${settings.injectMode}，分隔符=${settings.appendSeparator}，自动收起=${settings.autoCloseAfterInject}，悬浮球=${settings.showFloatingBall}，配色=${settings.theme}，排序=${settings.sortMode}，快捷键=${settings.hotkey}，自动备份=${settings.autoBackup}，AI提取=${settings.aiNpcExtract}`;

  function toast(msg, type = 'info') {
    try {
      const t = host.toastr || (typeof toastr !== 'undefined' ? toastr : null);
      if (t && typeof t[type] === 'function') { guardThenable(t[type](msg, '', { escapeHtml: true }), 'toastr'); return; }
    } catch (e) { /* ignore */ }
    // toastr 通道失效时按级别落日志，不把错误降级成 info
    if (type === 'error') logError(`[${type}] ${msg}`);
    else if (type === 'warning') logWarn(`[${type}] ${msg}`);
    else log(`[${type}] ${msg}`);
  }

  /** 调用可能是异步的酒馆助手接口。只抛不记，错误由调用方统一记录 */
  function callApi(fn, ...args) {
    return fn(...args);
  }

  /** 作废在途 AI 提取并尝试停止生成（特性检测，旧版助手没有就只作废结果） */
  function cancelAiExtract(reason) {
    if (!aiExtractState.running) return;
    aiExtractState.seq++;
    const id = aiExtractState.generationId;
    aiExtractState.running = false;
    aiExtractState.generationId = '';
    if (id) {
      try {
        const stop = G('stopGenerationById') || GScript('stopGenerationById');
        if (stop) guardThenable(stop(id), 'stopGenerationById');
      } catch (e) { logWarn('停止 AI 生成失败', e); }
    }
    log(`AI 提取已取消（${reason || '弹窗关闭'}）`);
  }

  /* __EL_SLICE_START__ */
  function el(tag, attrs, children) {
    const node = doc.createElement(tag);
    // 输入框统一属性：关自动完成/大写/拼写检查，dir=auto 让 RTL 文本方向正确
    if (tag === 'input' || tag === 'textarea') {
      node.setAttribute('autocomplete', 'off');
      node.setAttribute('autocapitalize', 'none');
      node.setAttribute('spellcheck', 'false');
      node.setAttribute('dir', 'auto');
      node.setAttribute('enterkeyhint', 'done');
    }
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
    return { version: 1, entries: [], importedWorldbookEntries: Object.create(null) };
  }

  // 读取异常标记分池：一池读坏只禁写该池，另一池照常可用
  const dataReadFailed = { global: false, card: false };
  const dataWriteBlockReason = { global: '', card: '' };
  // 每个池这次是从哪个旧键读出来的，保存成功后清掉；删失败保留待清理标记
  const legacyKeyUsed = { global: '', card: '' };
  const legacyCleanupPending = { global: false, card: false };
  const legacyCleanupAttempted = { global: '', card: '' };   // 清理失败过的旧键，下次 loadAll/保存重试
  const legacyCleanupInFlight = { global: false, card: false };
  let savePendingCount = 0;
  let mutatePendingCount = 0;
  // 已提交快照：直接 saveStore/备份在 mutate 未提交时只写已提交数据，失败回滚不被绕过
  const committedSnapshot = { global: null, card: null };
  // 写入熔断：宿主写入超时后状态未知，该池后续写快速失败明示，不静默排队；刷新后恢复
  const writeBroken = { global: '', card: '' };

  function markReadFailed(pool, reason, message, err) {
    dataReadFailed[pool] = true;
    dataWriteBlockReason[pool] = reason;
    if (err) logError(message, err);
    else logError(message);
  }

  /** 当前是否有角色卡上下文（区分「无卡」与其它读取错误） */
  function cardContextState() {
    // 群聊优先判：群聊里 getCurrentCharacterName 可能仍返回某个成员名，
    // 但没有单卡本卡池（与 README 一致），groupId 非空判无卡优雅降级
    try {
      const st = host.SillyTavern;
      if (st && typeof st.getContext === 'function') {
        const ctx = st.getContext();
        if (ctx && ctx.groupId) return { known: true, has: false };
        if (ctx && ctx.characterId != null) return { known: true, has: true };
      }
    } catch (e) { /* 继续看角色名 */ }
    try {
      const fn = G('getCurrentCharacterName');
      if (fn) {
        const name = safeNameValue(fn());
        if (name) return { known: true, has: true };
      }
    } catch (e) { /* 继续看宿主上下文 */ }
    try {
      const st = host.SillyTavern;
      if (st && typeof st.getContext === 'function') {
        const ctx = st.getContext();
        if (ctx) return { known: true, has: ctx.characterId != null };
      }
    } catch (e) { /* ignore */ }
    try {
      const fn = G('getCurrentCharacterName');
      if (fn && !safeNameValue(fn())) return { known: true, has: false };
    } catch (e) { /* ignore */ }
    return { known: false, has: false };
  }

  function legacyCandidateScore(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return -1;
    if (!Array.isArray(raw.entries)) return -1;
    return raw.entries.filter((e) => e && typeof e === 'object'
      && (typeof e.title === 'string' || typeof e.content === 'string')).length;
  }

  /**
   * 读取某个池。返回 null 表示该池当前不可用（没有打开角色卡）。
   * 局部脏数据（entries 非数组、settings/导入记录类型损坏、getVariables
   * 返回非表或缺失但 insert 存在、store version>1）同样分池禁写。
   */
  function readStore(pool) {
    // 群聊/无卡先判：群聊里 character 变量可能仍是上一张卡的数据，不能当本卡池
    if (pool === 'card') {
      const ctx0 = cardContextState();
      if (ctx0.known && !ctx0.has) {
        dataReadFailed.card = false;
        dataWriteBlockReason.card = '';
        return null;
      }
    }
    legacyKeyUsed[pool] = '';
    legacyCleanupPending[pool] = false;
    // 上次清理失败的旧键若还在且新键已落盘，标记待清理（loadAll/下次保存重试，不成孤儿）
    const fn = G('getVariables');
    if (!fn) {
      if (G('insertOrAssignVariables')) {
        markReadFailed(pool, 'no-getter',
          `getVariables 接口缺失但写入接口存在，已禁止写「${poolName(pool)}」池以防覆盖数据`);
      }
      return pool === 'card' ? null : emptyStore();
    }
    try {
      const vars = callApi(fn, poolOption(pool));
      if (vars && typeof vars.then === 'function') {
        guardThenable(vars, 'getVariables');
        markReadFailed(pool, 'promise', 'getVariables 意外返回 Promise，已放弃本次读取以保护数据');
        return pool === 'card' ? null : emptyStore();
      }
      if (!vars || typeof vars !== 'object' || Array.isArray(vars)) {
        markReadFailed(pool, 'non-table',
          `getVariables 返回的不是变量表（${Array.isArray(vars) ? 'array' : typeof vars}），已禁止写「${poolName(pool)}」池`);
        return pool === 'card' ? null : emptyStore();
      }
      const table = vars;
      const rawValue = table[STORE_KEY];
      if (rawValue !== undefined && legacyCleanupAttempted[pool]
        && table[legacyCleanupAttempted[pool]] !== undefined) {
        legacyKeyUsed[pool] = legacyCleanupAttempted[pool];
        legacyCleanupPending[pool] = true;
      }
      if (rawValue !== undefined
        && (rawValue === null || typeof rawValue !== 'object' || Array.isArray(rawValue))) {
        markReadFailed(pool, 'bad-type',
          `变量「${STORE_KEY}」的类型异常（${Array.isArray(rawValue) ? 'array' : typeof rawValue}），已禁止写「${poolName(pool)}」池以防覆盖。请在酒馆助手的变量管理器里检查`);
        return pool === 'card' ? null : emptyStore();
      }
      let raw = rawValue;
      if (!raw) {
        // 旧键迁移：比较有效条目数选候选，较新旧键为空/损坏时
        // 不遮蔽较早旧键的真实数据；同分取较新的键
        let best = null;
        for (const key of LEGACY_STORE_KEYS) {
          const legacy = table[key];
          const score = legacyCandidateScore(legacy);
          if (score < 0) continue;
          if (!best || score > best.score) best = { key, raw: legacy, score };
        }
        if (best) {
          raw = best.raw;
          legacyKeyUsed[pool] = best.key;
          log(`检测到旧版数据（键名「${best.key}」），已自动接管`);
        }
      }
      if (!raw || typeof raw !== 'object') {
        dataReadFailed[pool] = false;
        dataWriteBlockReason[pool] = '';
        return emptyStore();
      }
      const store = emptyStore();
      let dirty = '';
      store.version = Number.isFinite(raw.version) ? raw.version : 1;
      if (store.version > 1) {
        dirty = 'future-version';
        logError(`「${poolName(pool)}」池数据版本 ${store.version} 高于本脚本支持的 1，已拒绝写盘以防降级覆盖，请更新企鹅提词板`);
        toast(`「${poolName(pool)}」池数据版本过新（v${store.version}），已拒绝写盘，请更新企鹅提词板`, 'error');
      }
      if ('entries' in raw && !Array.isArray(raw.entries)) {
        dirty = dirty || 'bad-entries';
        logError(`「${poolName(pool)}」池 entries 不是数组，已禁止写该池以防覆盖`);
        store.entries = [];
      } else {
        const rawEntries = Array.isArray(raw.entries) ? raw.entries : [];
        const oversized = countOversizedEntries(rawEntries);
        if (oversized) {
          // 超限条目不静默丢弃：原样保留在池里，只明示（编辑/导出时用户可见）
          logWarn(`「${poolName(pool)}」池有 ${oversized} 条超过长度上限，已原样保留未丢弃`);
        }
        if (rawEntries.length > LIMITS.poolEntries) {
          logWarn(`「${poolName(pool)}」池条目 ${rawEntries.length} 条超过软上限 ${LIMITS.poolEntries}，已原样保留，建议精简`);
        }
        store.entries = dedupeEntryIds(rawEntries.map(normalizeEntry));
      }
      if ('importedWorldbookEntries' in raw && raw.importedWorldbookEntries !== undefined) {
        const imp = raw.importedWorldbookEntries;
        const impBad = !imp || typeof imp !== 'object' || Array.isArray(imp)
          || Object.values(imp).some((v) => !Array.isArray(v) || v.some((n) => typeof n !== 'string'));
        if (impBad) {
          dirty = dirty || 'bad-imported';
          logError(`「${poolName(pool)}」池 importedWorldbookEntries 类型损坏，已禁止写该池以防覆盖`);
        }
        store.importedWorldbookEntries = sanitizeImportedWorldbookEntries(imp);
      }
      if ('settings' in raw && raw.settings !== undefined) {
        if (!raw.settings || typeof raw.settings !== 'object' || Array.isArray(raw.settings)) {
          dirty = dirty || 'bad-settings';
          logError(`「${poolName(pool)}」池 settings 类型损坏，已禁止写该池以防覆盖`);
        } else {
          store.settings = raw.settings;
        }
      }
      if (dirty) {
        dataReadFailed[pool] = true;
        dataWriteBlockReason[pool] = dirty;
      } else {
        dataReadFailed[pool] = false;
        dataWriteBlockReason[pool] = '';
      }
      return store;
    } catch (e) {
      if (pool === 'card') {
        const ctx = cardContextState();
        if (ctx.known && !ctx.has) {
          log('没有打开角色卡，本卡池不可用');
          dataReadFailed.card = false;
          dataWriteBlockReason.card = '';
          return null;
        }
        markReadFailed('card', 'read-error', '读取本卡池变量失败（不是无卡），已禁止写本卡池以防覆盖', e);
        return null;
      }
      markReadFailed('global', 'read-error', '读取通用池变量失败，已禁止写通用池以防覆盖数据', e);
      return emptyStore();
    }
  }

  function deepCloneFreeze(value) {
    const clone = JSON.parse(JSON.stringify(value == null ? null : value));
    const freeze = (v) => {
      if (v && typeof v === 'object') {
        for (const k of Object.keys(v)) freeze(v[k]);
        Object.freeze(v);
      }
      return v;
    };
    return freeze(clone);
  }

  function buildStorePayload(pool, store, useCommitted) {
    const snap = useCommitted ? committedSnapshot[pool] : null;
    const src = snap && snap.store === store ? snap : null;
    const payload = {
      version: 1,
      entries: src ? src.entries : (store ? store.entries : []),
      importedWorldbookEntries: sanitizeImportedWorldbookEntries(
        src ? src.importedWorldbookEntries : (store && store.importedWorldbookEntries)),
    };
    if (pool === 'global') payload.settings = settings;
    return deepCloneFreeze(payload);
  }
  function noteCommitted(pool, store, payload) {
    if (!store || !payload) return;
    committedSnapshot[pool] = {
      store,
      entries: payload.entries,
      importedWorldbookEntries: payload.importedWorldbookEntries,
    };
  }

  /**
   * 真正写盘（内部实现，外部请用 saveStore）。
   * payload 在入队时已深拷贝冻结，队列等待期间的内存改动不会串进本次写入。
   */
  async function writeStore(pool, capturedStore, payload, opts) {
    const quiet = !!(opts && opts.quiet);   // 业务层统一报一次时，存储层不重复 toast
    if (disposed) { logWarn('实例已卸载/被接管，本次写入已作废'); return false; }
    if (dataReadFailed[pool]) {
      if (!quiet) toast(`保存已阻止：「${poolName(pool)}」池之前的数据读取异常，刷新页面后再试`, 'error');
      else logWarn(`保存已阻止：「${poolName(pool)}」池之前的数据读取异常`);
      return false;
    }
    const fn = G('insertOrAssignVariables');
    if (!fn) { if (!quiet) toast('保存失败：酒馆助手接口不可用', 'error'); else logWarn('保存失败：酒馆助手接口不可用'); return false; }
    const store = pool === 'card' ? cardStore : globalStore;
    if (!store) { if (!quiet) toast('保存失败：数据池不可用（可能没有打开角色卡）', 'error'); else logWarn('保存失败：数据池不可用'); return false; }
    if (capturedStore && capturedStore !== store) {
      logWarn('数据池已重载（聊天或角色卡切换），本次写入已作废');
      return false;
    }
    if (store.version > 1) {
      if (!quiet) toast(`保存已阻止：「${poolName(pool)}」池数据版本过新，请更新企鹅提词板`, 'error');
      else logWarn(`保存已阻止：「${poolName(pool)}」池数据版本过新`);
      return false;
    }
    if (writeBroken[pool]) {
      const msg = `保存已阻止：「${poolName(pool)}」池上次写入超时、状态未知，请刷新页面确认后再操作`;
      if (!quiet) toast(msg, 'error'); else logWarn(msg);
      return false;
    }
    let finalPayload;
    try {
      finalPayload = payload || buildStorePayload(pool, store);
    } catch (e) {
      logError('拼装保存数据失败', e);
      if (!quiet) toast('保存失败：数据拼装出错', 'error');
      return false;
    }
    try {
      // 写入任务超时熔断：永不 settle 的宿主写入不堵死 saveChain/备份/恢复；
      // 熔断后拒后续写，迟到旧写即使落盘也不会被更新的写覆盖（因为没有更新的写）
      const writeResult = await callWithTimeout(
        fn, [{ [STORE_KEY]: finalPayload }, poolOption(pool)], 12000, 'insertOrAssignVariables');
      if (isFailureResult(writeResult)) throw new Error('insertOrAssignVariables 返回失败');
      noteCommitted(pool, store, finalPayload);
      const legacyKey = legacyKeyUsed[pool];
      if (legacyKey) {
        const liveNow = pool === 'card' ? cardStore : globalStore;
        if (liveNow !== store) {
          legacyCleanupPending[pool] = true;
          legacyCleanupAttempted[pool] = legacyKey;
          logWarn(`数据池已切换，旧键「${legacyKey}」暂未清理（保留待清理标记）`);
        } else {
          const del = G('deleteVariable');
          if (!del) {
            legacyCleanupPending[pool] = true;
            legacyCleanupAttempted[pool] = legacyKey;
            logWarn(`deleteVariable 接口缺失，旧键「${legacyKey}」未清理（保留待清理标记）`);
          } else {
            try {
              const delResult = await callApi(del, legacyKey, poolOption(pool));
              if (isFailureResult(delResult)) throw new Error('deleteVariable 返回失败');
              legacyKeyUsed[pool] = '';
              legacyCleanupPending[pool] = false;
              legacyCleanupAttempted[pool] = '';
              log('已清理旧版数据键');
            } catch (e) {
              legacyCleanupPending[pool] = true;
              legacyCleanupAttempted[pool] = legacyKey;
              logWarn(`清理旧键「${legacyKey}」失败，保留待清理标记，下次 loadAll/保存再试`, e);
            }
          }
        }
      }
      return true;
    } catch (e) {
      if (e && e.isTimeout) {
        writeBroken[pool] = 'write-timeout';
        logError(`「${poolName(pool)}」池写入超时，已熔断后续写入（状态未知，请刷新确认）`, e);
        if (!quiet) toast(`保存超时：「${poolName(pool)}」池写入状态未知，已暂停后续保存，请刷新页面确认`, 'error');
        return false;
      }
      logError(`保存失败（${poolName(pool)}池）`, e);
      if (!quiet) toast(`保存失败（${poolName(pool)}池）：${e && e.message ? e.message : e}`, 'error');
      return false;
    }
  }

  // 写盘串行队列 + payload 入队时深拷贝冻结
  let saveChain = Promise.resolve();
  function saveStore(pool, capturedStore, opts) {
    savePendingCount++;
    const exec = () => {
      try {
        const source = capturedStore || (pool === 'card' ? cardStore : globalStore);
        // payload 执行时生成；非 mutate 的直接保存若有未提交 mutate，只写已提交快照
        const useCommitted = !(opts && opts.allowLive) && mutatePendingCount > 0;
        const payload = buildStorePayload(pool, source, useCommitted);
        return writeStore(pool, capturedStore, payload, opts);
      } catch (e) {
        logError('保存失败（拼装数据出错）', e);
        if (!(opts && opts.quiet)) toast('保存失败：数据拼装出错', 'error');
        return false;
      }
    };
    const run = saveChain.then(exec, exec);
    saveChain = run.then(() => {}, () => {});
    return run.then(
      (v) => { savePendingCount--; return v; },
      (e) => { savePendingCount--; throw e; },
    );
  }

  /**
   * 等保存落盘，超时只提示不回滚：写入已经发出，迟到落盘与回滚打架更危险。
   * 超时后弹窗可关；迟到结果如实刷新（成功补备份，失败明确报错）。
   */
  const SAVE_TIMEOUT_MS = 10000;
  function awaitSave(pool, capturedStore, opts) {
    const promise = saveStore(pool, capturedStore, opts);
    let timer = null;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve('timeout'), SAVE_TIMEOUT_MS);
    });
    return Promise.race([
      promise.then((ok) => (ok ? 'ok' : 'fail'), () => 'fail'),
      timeout,
    ]).then((r) => {
      clearTimeout(timer);
      if (r === 'timeout') {
        logWarn('保存超时（10 秒），写入可能仍在进行，未回滚；迟到落盘后会如实刷新');
        if (!(opts && opts.quiet)) toast('保存超时，写入可能仍在进行（未回滚），请稍候再操作', 'warning');
        promise.then((ok) => {
          if (disposed) return;
          if (ok) { log('迟到保存已落盘'); scheduleAutoBackup(); renderAll(); }
          else {
            logError('迟到保存最终失败，内存数据与存档可能不一致，请刷新确认');
            if (!(opts && opts.quiet)) toast('迟到保存最终失败，请刷新页面确认数据', 'error');
          }
        }, () => {});
        return { ok: false, timedOut: true };
      }
      return { ok: r === 'ok', timedOut: false };
    });
  }

  /** 弹窗保存前的检查：数据池是否还是打开弹窗时那一个 */
  function storeStillValid(pool, captured, quiet) {
    const live = pool === 'card' ? cardStore : globalStore;
    if (!live || live !== captured) {
      if (!quiet) toast('聊天或角色卡已切换，请关掉弹窗重新操作', 'warning');
      else logWarn('聊天或角色卡已切换，本次操作已作废');
      return false;
    }
    return true;
  }

  // mutateStore 事务串行化：快照→mutator→保存→回滚整段进同一 mutex，
  // 并发两次操作时第一次失败回滚不会抹掉第二次的改动
  let mutateChain = Promise.resolve();
  function mutateStore(pool, mutator, opts = {}) {
    // 入队默认捕获当前池身份：排队中切卡时不写新卡（调用方未传 expectedStore 也一样）
    if (!opts.expectedStore) {
      opts = Object.assign({}, opts, {
        expectedStore: pool === 'card' ? cardStore : globalStore,
      });
    }
    mutatePendingCount++;
    const run = mutateChain.then(
      () => mutateStoreInner(pool, mutator, opts),
      () => mutateStoreInner(pool, mutator, opts),
    );
    mutateChain = run.then(() => {}, () => {});
    return run.then(
      (v) => { mutatePendingCount--; return v; },
      (e) => { mutatePendingCount--; throw e; },
    );
  }

  async function mutateStoreInner(pool, mutator, opts) {
    if (disposed) return { ok: false, reason: 'disposed' };
    const live = pool === 'card' ? cardStore : globalStore;
    if (!live) {
      if (!opts.quiet) toast('保存失败：数据池不可用', 'error');
      return { ok: false, reason: 'no-store' };
    }
    if (opts.expectedStore && opts.expectedStore !== live) {
      logWarn('数据池已切换，本次改动已作废');
      return { ok: false, reason: 'store-changed' };
    }
    const snapshotEntries = live.entries.map((e) => JSON.parse(JSON.stringify(e)));
    // 导入记录浅拷贝（数组逐个 slice）：全量快照克隆瘦身，条目仍深拷贝保回滚语义
    const snapshotImported = Object.create(null);
    for (const k of Object.keys(live.importedWorldbookEntries || {})) {
      const v = live.importedWorldbookEntries[k];
      snapshotImported[k] = Array.isArray(v) ? v.slice() : v;
    }
    const rollback = () => {
      live.entries = snapshotEntries;
      live.importedWorldbookEntries = snapshotImported;
    };
    try {
      mutator(live);
    } catch (e) {
      logError('改动数据出错', e);
      rollback();
      if (!opts.quiet) toast('操作失败：' + (e && e.message ? e.message : e), 'error');
      return { ok: false, reason: 'mutator-error' };
    }
    let saveRes;
    try {
      saveRes = await awaitSave(pool, live, { quiet: !!opts.quiet, allowLive: true });
    } catch (e) {
      logError('保存出错，已回滚本次改动', e);
      rollback();
      if (!opts.quiet) toast('保存失败：' + (e && e.message ? e.message : e), 'error');
      return { ok: false, reason: 'save-error' };
    }
    if (!saveRes.ok) {
      if (saveRes.timedOut) return { ok: false, reason: 'save-timeout' };   // 不回滚，见 awaitSave
      rollback();
      return { ok: false, reason: 'save-failed' };
    }
    if (!opts.skipBackup) {
      // 删除条目延迟到撤销窗口后才备份，避免备份先于撤销落盘造成不一致
      if (opts.backupDelayMs) later(scheduleAutoBackup, opts.backupDelayMs);
      else scheduleAutoBackup();
    }
    if (!undoGuard && !opts.keepUndo) clearUndoBar();
    return { ok: true };
  }

  function retryLegacyCleanup(pool) {
    const key = legacyCleanupAttempted[pool];
    if (!key || !legacyCleanupPending[pool] || legacyCleanupInFlight[pool]) return;
    const del = G('deleteVariable');
    if (!del) return;
    legacyCleanupInFlight[pool] = true;
    callWithTimeout(del, [key, poolOption(pool)], 30000, 'deleteVariable').then((r) => {
      if (isFailureResult(r)) throw new Error('deleteVariable 返回失败');
      if (legacyCleanupAttempted[pool] === key) {
        legacyCleanupAttempted[pool] = '';
        legacyCleanupPending[pool] = false;
        if (legacyKeyUsed[pool] === key) legacyKeyUsed[pool] = '';
        log('已重试清理旧版数据键');
      }
    }, (e) => logWarn(`重试清理旧键「${key}」仍失败，下次再试`, e))
      .then(() => { legacyCleanupInFlight[pool] = false; });
  }

  function loadAll() {
    const prevCard = cardStore;
    globalStore = readStore('global') || emptyStore();
    cardStore = readStore('card');
    if (cardStore !== prevCard) writeBroken.card = '';
    noteCommitted('global', globalStore, buildStorePayload('global', globalStore));
    if (cardStore) noteCommitted('card', cardStore, buildStorePayload('card', cardStore));
    else committedSnapshot.card = null;
    retryLegacyCleanup('global');
    retryLegacyCleanup('card');
    settings = sanitizeSettings(globalStore.settings);
    if (!state.poolPinned) state.pool = cardStore ? 'card' : 'global';
    else if (!cardStore && state.pool === 'card') state.pool = 'global';
  }

  /** 设置小改动事务：捕获旧值与 store 身份，写盘失败/身份变化回滚 */
  async function persistSettingsChange(apply, rollback) {
    const captured = globalStore;
    const oldSettings = settings;
    apply(settings);
    const saveRes = await awaitSave('global', captured);
    if (saveRes.timedOut) return false;   // 不回滚，迟到落盘如实刷新
    const ok = saveRes.ok;
    if (!ok || globalStore !== captured) {
      if (settings === oldSettings) rollback(settings);
      logWarn('设置改动保存失败，已回滚内存设置');
      return false;
    }
    scheduleAutoBackup();   // 拖动位置/隐藏悬浮球/resize 与条目变更一致地备份
    return true;
  }

  const currentStore = () => (state.pool === 'card' ? cardStore : globalStore);
  const currentEntries = () => {
    const s = currentStore();
    return s ? s.entries : [];
  };

  /* ==================== 输入框注入 ==================== */
  /* __INJECT_SLICE_START__ */

  let sendTextareaEverFocused = false;
  let clipboardFallbackSeq = 0;
  let clipboardSeq = 0;
  let clipboardChain = Promise.resolve();
  let clipboardBusy = false;
  function noteSendTextareaFocus() { sendTextareaEverFocused = true; }

  function isUsableTextarea(node) {
    if (!node || node.tagName !== 'TEXTAREA') return false;
    if (node.disabled || node.readOnly) return false;
    if (node.isConnected === false) return false;
    // 可见性：offsetParent 或 getClientRects 任一表明可见；
    // 两个属性都不存在的测试替身按可用处理（真实浏览器都有）
    const hasRects = typeof node.getClientRects === 'function';
    if (hasRects || 'offsetParent' in node) {
      let visible = !!node.offsetParent;
      if (!visible && hasRects) {
        try {
          const rects = node.getClientRects();
          visible = !!rects && rects.length > 0;
        } catch (e) { visible = false; }
      }
      if (!visible) return false;
    }
    return true;
  }

  /** 逐级查找输入框，不合格（禁用/只读/脱离/隐藏）继续下一级 */
  function findSendTextarea() {
    const tries = [
      '#send_textarea',
      '#nonQRFormItems textarea',
      '#send_form textarea',
      '#form_sheld textarea',
    ];
    for (const sel of tries) {
      try {
        const nodes = typeof doc.querySelectorAll === 'function'
          ? doc.querySelectorAll(sel)
          : [doc.querySelector(sel)];
        for (const node of nodes || []) {
          if (isUsableTextarea(node)) return node;
        }
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  /**
   * 复制文本到剪贴板。返回 Promise<boolean>，只有确认成功才 resolve(true)。
   * legacy execCommand 路径 finally 移除临时 textarea 并恢复原焦点/选区。
   */
  function copyToClipboard(text, onFail) {
    // 串行队列：旧复制的异步/legacy 兜底不覆盖新复制（最后一次为准）
    const mySeq = ++clipboardSeq;
    const run = () => copyToClipboardInner(text, onFail, mySeq);
    // 闲时同步执行（保 legacy 同步语义），忙时排队串行
    const result = clipboardBusy ? clipboardChain.then(run, run) : run();
    clipboardBusy = true;
    clipboardChain = Promise.resolve(result).then(
      () => { clipboardBusy = false; }, () => { clipboardBusy = false; });
    return result;
  }
  function copyToClipboardInner(text, onFail, mySeq) {
    const fail = typeof onFail === 'function' ? onFail : () => toast('复制到剪贴板失败，请手动复制', 'error');
    const legacy = () => {
      if ((typeof disposed !== 'undefined' && disposed) || mySeq !== clipboardSeq) return false;   // 已被新复制取代/实例卸载
      let ta = null;
      const prevFocus = doc.activeElement || null;
      let prevSel = null;
      try {
        if (prevFocus && typeof prevFocus.selectionStart === 'number') {
          prevSel = [prevFocus.selectionStart, prevFocus.selectionEnd];
        }
      } catch (e) { prevSel = null; }
      try {
        ta = doc.createElement('textarea');
        ta.value = text;
        ta.readOnly = true;   // iOS legacy 复制需要 readOnly + 显式选区
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
        doc.body.appendChild(ta);
        ta.select();
        if (typeof ta.setSelectionRange === 'function') ta.setSelectionRange(0, text.length);
        return !!doc.execCommand('copy');
      } catch (e) {
        return false;
      } finally {
        try { if (ta) ta.remove(); } catch (e) { /* ignore */ }
        try {
          if (prevFocus && typeof prevFocus.focus === 'function') {
            try { prevFocus.focus({ preventScroll: true }); } catch (e) { prevFocus.focus(); }
            if (prevSel && typeof prevFocus.setSelectionRange === 'function') {
              prevFocus.setSelectionRange(prevSel[0], prevSel[1]);
            }
          }
        } catch (e) { /* ignore */ }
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
        // 返回非 Promise/假值不当成功，走 execCommand 兜底；3 秒超时同样兜底
        if (p && typeof p.then === 'function') {
          let timer = null;
          const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), 3000); });
          return Promise.race([
            Promise.resolve(p).then((v) => (v === false ? 'fail' : 'ok'), () => 'fail'),
            timeout,
          ]).then((r) => {
            clearTimeout(timer);
            return r === 'ok' ? true : finish(legacy());
          });
        }
      }
    } catch (e) { /* 落到 legacy */ }
    return Promise.resolve(finish(legacy()));
  }

  const normalizeNewlines = (v) => String(v == null ? '' : v).replace(/\r\n?/g, '\n');

  /**
   * 把文本注入酒馆输入框。优先 focus+选区+execCommand('insertText') 保 undo，
   * 该路径不手动派发 input（浏览器自带）；失败回退 value 赋值并派发 input。
   * focus/setSelectionRange 失败只记 warn，不改变注入成功判定。
   */
  function injectToInputBox(text, cursor, mode, separator, isRetry) {
    const rawText = String(text == null ? '' : text);
    const normText = normalizeNewlines(rawText);
    let normCursor = Number.isFinite(cursor) ? cursor : normText.length;
    if (rawText !== normText) {
      normCursor = normalizeNewlines(rawText.slice(0, Math.max(0, normCursor))).length;
    }
    const clipboardFallback = () => {
      const seq = ++clipboardFallbackSeq;
      copyToClipboard(normText, () => {}).then((ok) => {
        if (seq !== clipboardFallbackSeq) return;
        logError(`未找到可用酒馆输入框（试过 #send_textarea / #nonQRFormItems / #send_form / #form_sheld），${ok ? '已复制到剪贴板' : '复制也失败'}`);
        toast(ok ? '未找到输入框，已复制到剪贴板' : '未找到输入框，注入失败', ok ? 'warning' : 'error');
      });
      return false;
    };

    const ta = findSendTextarea();
    if (!ta) return clipboardFallback();

    const oldValue = normalizeNewlines(ta.value);
    let selStart = typeof ta.selectionStart === 'number' ? ta.selectionStart : oldValue.length;
    let selEnd = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : selStart;
    // cursor 模式从未聚焦过输入框时退化为插入到末尾（选区是默认值，不可信）
    const everFocused = sendTextareaEverFocused || ta.focused === true
      || (doc.activeElement && doc.activeElement === ta);
    if (mode === 'cursor' && !everFocused) {
      selStart = oldValue.length;
      selEnd = oldValue.length;
    }
    const built = buildInjectedValue(oldValue, selStart, selEnd, normText, normCursor, mode, separator);

    const tryFocus = () => {
      try { ta.focus(); sendTextareaEverFocused = true; }
      catch (e) { logWarn('注入时聚焦输入框失败', e); }
    };
    const trySelect = (start, end) => {
      try {
        if (typeof ta.setSelectionRange === 'function') ta.setSelectionRange(start, end);
      } catch (e) { logWarn('注入时设置光标失败', e); }
    };
    const valueMatches = () => normalizeNewlines(ta.value) === built.value;

    // 纯光标移动：值不变，只聚焦并放光标
    if (built.value === oldValue) {
      tryFocus();
      trySelect(built.cursor, built.cursor);
      return true;
    }

    // 计算最小替换区间（公共前后缀），insertText 只替换这一段，保 undo
    let prefix = 0;
    while (prefix < oldValue.length && prefix < built.value.length
      && oldValue[prefix] === built.value[prefix]) prefix++;
    let suffix = 0;
    while (suffix < oldValue.length - prefix && suffix < built.value.length - prefix
      && oldValue[oldValue.length - 1 - suffix] === built.value[built.value.length - 1 - suffix]) suffix++;
    const rangeStart = prefix;
    const rangeEnd = oldValue.length - suffix;
    const replacement = built.value.slice(prefix, built.value.length - suffix);

    let inserted = false;
    try {
      tryFocus();
      trySelect(rangeStart, rangeEnd);
      if (typeof doc.execCommand === 'function'
        && doc.execCommand('insertText', false, replacement)
        && valueMatches()) {
        inserted = true;
      }
    } catch (e) {
      logWarn('insertText 注入失败，回退 value 赋值', e);
    }
    if (inserted) {
      trySelect(built.cursor, built.cursor);
      return true;
    }

    // 回退路径顺序：value → focus → setSelectionRange → input
    try {
      ta.value = built.value;
    } catch (e) {
      logError('注入失败', e);
      toast('注入失败：' + (e && e.message ? e.message : e), 'error');
      return false;
    }
    if (!valueMatches()) {
      logWarn('注入后校验 value 不一致，降级剪贴板');
      return clipboardFallback();
    }
    tryFocus();
    trySelect(built.cursor, built.cursor);
    try {
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    } catch (e) {
      logWarn('派发 input 事件失败', e);
    }
    // input 派发后复核：节点脱离则重新找输入框重试一次或降级剪贴板；
    // value 被改写时光标夹紧记 warn
    if (ta.isConnected === false) {
      if (!isRetry) {
        const next = findSendTextarea();
        if (next && next !== ta) {
          return injectToInputBox(normText, normCursor, mode, separator, true);
        }
      }
      logWarn('注入后输入框已脱离文档，降级剪贴板');
      return clipboardFallback();
    }
    if (!valueMatches()) {
      const clamped = Math.min(built.cursor, normalizeNewlines(ta.value).length);
      logWarn('input 事件后输入框内容被改写，光标已夹紧');
      trySelect(clamped, clamped);
    }
    return true;
  }
  /* __INJECT_SLICE_END__ */

  /** 当前人设名（取不到返回空字符串，绝不抛错） */
  function getCurrentPersonaNameSafe() {
    try {
      const fn = G('getCurrentPersonaName');
      if (fn) return safeNameValue(fn(), 'getCurrentPersonaName');
    } catch (e) { /* ignore */ }
    return '';
  }

  /** 点击条目 → 注入 */
  function injectEntry(entry) {
    if (!entry || disposed) return;
    // 同条目 300ms 防重：防双击穿透/重复注入（单调时钟，墙钟回拨不长时封锁）
    const nowMs = monoNow();
    if (lastInjectGuard.pool === state.pool && lastInjectGuard.id === entry.id
      && withinWindow(lastInjectGuard.at, nowMs, 300)) return;
    const parsed = parseContent(entry.content);
    // 纯光标标记条目（内容只有 |）放行：只移动光标/加分隔符
    const pureCursor = !parsed.text && /(^|[^\\])\|/.test(String(entry.content || ''));
    if (!parsed.text && !pureCursor) {
      logWarn(`条目「${entry.title}」没有注入内容，已跳过`);
      toast('这个条目还没有注入内容', 'warning');
      return;
    }
    lastInjectGuard = { pool: state.pool, id: entry.id, at: nowMs };

    const expanded = expandPlaceholders(parsed.text, parsed.cursor, {
      char: getCurrentCardName(),
      user: getCurrentPersonaNameSafe(),
    });
    if (expanded.missing.length) {
      const names = expanded.missing.map((k) => `{{${k}}}`).join('、');
      logWarn(`占位符 ${names} 取不到对应名字，已原样注入`);
      toast(`占位符 ${names} 取不到对应名字，已原样注入`, 'warning');
    }

    const mode = settings.injectMode;
    const pool = state.pool;
    const capturedStore = currentStore();
    const ok = injectToInputBox(
      expanded.text,
      expanded.cursor,
      mode,
      SEPARATOR_MAP[settings.appendSeparator],
    );
    if (!ok) return;

    // 注入计数走 mutateStore 同一事务队列，失败自动回滚；计数类改动不清撤销条，
    // 备份独立节流 60 秒合并，连点注入不逐次全量上传
    const entryId = entry.id;
    void mutateStore(pool, (live) => {
      const target = live.entries.find((x) => x.id === entryId);
      if (!target) return;
      target.useCount = (target.useCount || 0) + 1;
      target.lastUsedAt = Math.max(Date.now(), target.lastUsedAt || 0);
    }, { expectedStore: capturedStore, quiet: true, skipBackup: true, keepUndo: true })
      .then((res) => { if (res && res.ok) scheduleCountBackup(); });

    // 日志只记标题截断与内容长度，不记注入内容预览（日志可能被粘贴反馈）
    log(`注入「${sliceSafe(entry.title || '（无标题）', 80)}」：模式=${mode}，光标=${expanded.cursor}，长度=${expanded.text.length}`);
    setStatus(`已注入：${entry.title || '（无标题）'}`);
    if (settings.autoCloseAfterInject) closePanel('inject');
    // 注入不改变 created 顺序，其余排序也不立即重排：跳过全量重渲，避免列表跳动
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
  --rpt-accent: #6440e0;
  --rpt-danger: #c23b37;
  /* kbd 用独立配色：深色主题下 muted 灰在深底上对比度不够 */
  --rpt-key: #333a47;
  --rpt-key-fg: #f0eee8;
  position: fixed;
  z-index: 99991;
  width: 420px;
  max-width: calc(100vw - 16px);
  max-height: 560px;
  max-height: calc(100vh - 60px);
  max-height: min(560px, calc(100vh - 60px));
  max-height: min(560px, calc(100dvh - 60px));
  max-height: min(560px, calc(var(--rpt-vvh, 100dvh) - 60px));
  display: flex;
  flex-direction: column;
  background: var(--rpt-bg);
  color: var(--rpt-fg);
  border: 1px solid var(--rpt-border);
  border-radius: 12px;
  box-shadow: 0 12px 40px rgba(0,0,0,.45);
  font: 13px/1.5 "Noto Sans SC","Segoe UI","Microsoft YaHei",sans-serif;
  overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain;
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
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 9px 10px; border-bottom: 1px solid var(--rpt-border);
  cursor: grab; user-select: none; flex: 0 0 auto; touch-action: none;
}
#${PANEL_ID} .rpt-head.rpt-dragging { cursor: grabbing; }
#${PANEL_ID} .rpt-brand { font-weight: 600; white-space: nowrap; flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
#${PANEL_ID} .rpt-tabs { display: flex; gap: 4px; flex: 1 1 auto; min-width: 0; }
#${PANEL_ID} .rpt-tab {
  padding: 3px 9px; border-radius: 999px; cursor: pointer;
  border: 1px solid transparent; background: transparent;
  color: var(--rpt-muted); font: inherit; font-size: 12px; white-space: nowrap;
  min-width: 0; overflow: hidden; text-overflow: ellipsis;
}
#${PANEL_ID} .rpt-tab:hover:not(:disabled) { background: var(--rpt-hover); }
#${PANEL_ID} .rpt-tab.rpt-active { background: var(--rpt-accent); color: #fff; }
#${PANEL_ID} .rpt-tab:disabled { opacity: .4; cursor: not-allowed; }
#${PANEL_ID} .rpt-head-actions { display: flex; gap: 2px; flex: 0 0 auto; }
#${PANEL_ID} .rpt-icon {
  width: 36px; height: 36px; display: flex; align-items: center; justify-content: center;
  border: none; background: transparent; color: var(--rpt-muted);
  border-radius: 6px; cursor: pointer; font-size: 14px; line-height: 1; padding: 0;
}
#${PANEL_ID} .rpt-icon:hover { background: var(--rpt-hover); color: var(--rpt-fg); }

#${PANEL_ID} .rpt-notice {
  flex: 0 1 auto; min-height: 0; overflow-y: auto; padding: 6px 10px; font-size: 12px;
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
  flex: 0 1 auto; min-height: 0; display: flex; gap: 4px; flex-wrap: wrap;
  padding: 6px 10px; border-bottom: 1px solid var(--rpt-border);
  max-height: 76px; overflow-y: auto; overscroll-behavior: contain;
}
#${PANEL_ID} .rpt-chip {
  max-width: 180px; overflow: hidden; text-overflow: ellipsis; unicode-bidi: isolate;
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
  -webkit-touch-callout: none;
  display: flex; align-items: center; gap: 8px;
  padding: 8px 10px; border-radius: 8px; cursor: pointer;
  border: 1px solid transparent;
}
#${PANEL_ID} .rpt-item:hover { background: var(--rpt-hover); border-color: var(--rpt-border); }
/* 键盘导航选中态：左边一条强调色 + 底色，和单纯 hover 区分开 */
#${PANEL_ID} .rpt-item.rpt-selected {
  background: var(--rpt-hover); border-color: var(--rpt-accent);
  box-shadow: inset 3px 0 0 var(--rpt-accent);
}
#${PANEL_ID} .rpt-group-tag {
  unicode-bidi: isolate;
  margin-left: 6px; padding: 0 5px; border-radius: 4px; font-size: 10.5px;
  font-weight: 400; background: var(--rpt-key); color: var(--rpt-key-fg);
  vertical-align: 1px;
}
#${PANEL_ID} .rpt-item-main { flex: 1 1 auto; min-width: 0; }
#${PANEL_ID} .rpt-item-title { unicode-bidi: isolate; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${PANEL_ID} .rpt-item-desc {
  unicode-bidi: plaintext;
  font-size: 12px; color: var(--rpt-muted); margin-top: 1px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
#${PANEL_ID} .rpt-item-actions { display: flex; gap: 2px; flex: 0 0 auto; opacity: 0; pointer-events: none; transition: opacity .12s; }
#${PANEL_ID} .rpt-item:hover .rpt-item-actions,
#${PANEL_ID} .rpt-item:focus-within .rpt-item-actions,
#${PANEL_ID} .rpt-item.rpt-selected .rpt-item-actions { opacity: 1; pointer-events: auto; }
@media (hover: none), (pointer: coarse) {
  #${PANEL_ID} .rpt-item-actions { opacity: 1; pointer-events: auto; }
}
/* 置顶按钮：已置顶的常显（当状态标记用），未置顶的跟其他操作一起 hover 才显 */
#${PANEL_ID} .rpt-item-actions .rpt-pin { opacity: .45; filter: grayscale(1); }
#${PANEL_ID} .rpt-item.rpt-pinned .rpt-item-actions { opacity: 1; pointer-events: auto; }
#${PANEL_ID} .rpt-item.rpt-pinned .rpt-pin { opacity: 1; filter: none; }

#${PANEL_ID} .rpt-undo {
  flex: 0 0 auto; display: flex; align-items: center; gap: 8px;
  padding: 7px 10px; font-size: 12px;
  background: var(--rpt-card); border-top: 1px solid var(--rpt-border);
}
#${PANEL_ID} .rpt-undo-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#${PANEL_ID} .rpt-item-actions .rpt-icon { width: 36px; height: 36px; font-size: 14px; }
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
  flex: 0 1 auto; min-height: 0; overscroll-behavior: contain; border-top: 1px solid var(--rpt-border);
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
  position: fixed; z-index: 99990;
  width: 46px; height: 46px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  font-size: 21px; line-height: 1;
  background: rgba(15,23,42,.92); color: #fff;
  border: 1px solid rgba(255,255,255,.2);
  box-shadow: 0 4px 14px rgba(0,0,0,.4);
  cursor: grab; user-select: none; touch-action: none; -webkit-touch-callout: none;
}
#${BALL_ID}.rpt-dragging { cursor: grabbing; }
#${BALL_ID}.rpt-light, #${ENTRY_ID}.rpt-light {
  background: rgba(255,255,255,.94); color: #2c2c2e;
  border-color: rgba(0,0,0,.16);
}
#${BALL_ID}:focus-visible, #${ENTRY_ID}:focus-visible {
  outline: 2px solid #6440e0; outline-offset: 2px;
}

.rpt-modal-mask {
  overscroll-behavior: contain; touch-action: none;
  position: fixed; top: 0; left: 0; right: 0; bottom: 0; inset: 0; z-index: 99999;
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
  --rpt-accent: #6440e0;
  --rpt-danger: #c23b37;
  --rpt-key: #333a47;
  --rpt-key-fg: #f0eee8;
  width: 94vw; max-width: 560px; width: min(560px, 94vw); max-height: 88vh; max-height: 88dvh; max-height: calc(var(--rpt-vvh, 100dvh) * 0.88); overflow: auto; overscroll-behavior: contain;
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
  unicode-bidi: plaintext;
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
  flex-wrap: wrap; position: sticky; bottom: -16px; padding: 10px 0 2px;
  background: var(--rpt-bg);
}
.rpt-modal .rpt-btn {
  padding: 6px 14px; border-radius: 7px; cursor: pointer; font: inherit;
  background: var(--rpt-card); color: var(--rpt-fg); border: 1px solid var(--rpt-border);
}
.rpt-modal .rpt-btn:hover { background: var(--rpt-hover); }
.rpt-modal .rpt-btn:disabled { opacity: .5; cursor: default; }
.rpt-modal .rpt-btn.rpt-primary { background: var(--rpt-accent); border-color: transparent; color: #fff; }
.rpt-modal .rpt-btn.rpt-danger { background: var(--rpt-danger); border-color: transparent; color: #fff; }
.rpt-modal .rpt-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
.rpt-modal .rpt-row label { flex: 1 1 auto; }
.rpt-modal select.rpt-input { cursor: pointer; }
.rpt-modal .rpt-check-list {
  max-height: 320px; max-height: min(320px, 40dvh); overflow-y: auto; overscroll-behavior: contain; margin-top: 8px;
  border: 1px solid var(--rpt-border); border-radius: 8px; padding: 4px;
}
.rpt-modal .rpt-check-item {
  -webkit-touch-callout: none;
  display: flex; align-items: flex-start; gap: 8px;
  padding: 6px 8px; border-radius: 6px; cursor: pointer;
}
.rpt-modal .rpt-check-item:hover { background: var(--rpt-hover); }
.rpt-modal .rpt-check-item.rpt-exists { opacity: .5; cursor: not-allowed; }
.rpt-modal .rpt-check-item input { margin-top: 3px; flex: 0 0 auto; }
.rpt-modal .rpt-check-main { min-width: 0; flex: 1 1 auto; }
.rpt-modal .rpt-check-name { unicode-bidi: isolate; font-weight: 600; }
.rpt-modal .rpt-check-preview {
  unicode-bidi: plaintext;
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
  font-weight: 400; background: var(--rpt-key); color: var(--rpt-key-fg);
}
.rpt-modal .rpt-danger-zone {
  border: 1px solid var(--rpt-danger); border-radius: 8px;
  padding: 10px 12px; margin-top: 4px;
}
.rpt-modal .rpt-danger-zone .rpt-hint { margin-top: 8px; }
.rpt-modal .rpt-tabs { display: flex; gap: 6px; margin-bottom: 12px; flex-wrap: wrap; }
.rpt-modal .rpt-tab {
  padding: 4px 12px; border-radius: 999px; cursor: pointer; font: inherit; font-size: 12.5px;
  background: var(--rpt-card); color: var(--rpt-muted); border: 1px solid var(--rpt-border);
}
.rpt-modal .rpt-tab.rpt-active { background: var(--rpt-accent); color: #fff; border-color: transparent; }
@media (max-width: 430px) {
  #${PANEL_ID} .rpt-brand { display: none; }
  #${PANEL_ID} .rpt-search, .rpt-modal .rpt-input, .rpt-modal .rpt-textarea { font-size: 16px; }
}
@media (pointer: coarse) {
  #${PANEL_ID} .rpt-search, .rpt-modal .rpt-input, .rpt-modal .rpt-textarea { font-size: 16px; }
}
@media (max-width: 340px) {
  #${PANEL_ID} .rpt-tab { padding: 3px 6px; font-size: 11px; }
  #${PANEL_ID} .rpt-head { gap: 4px; padding: 8px 6px; }
  #${PANEL_ID} .rpt-icon { width: 30px; height: 30px; }
}
`;

  function parseCssColor(value) {
    const v = String(value || '').trim();
    let m = v.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
    if (m) {
      let alpha = m[4] === undefined ? 1 : parseFloat(m[4]);
      if (String(m[4] || '').endsWith('%')) alpha /= 100;
      return { r: +m[1], g: +m[2], b: +m[3], alpha };
    }
    m = v.match(/^#([0-9a-f]{3,8})$/i);
    if (!m) return null;
    let hex = m[1];
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join('');
    if (hex.length !== 6 && hex.length !== 8) return null;
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      alpha: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
    };
  }
  const colorLuminance = (c) => (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;

  function detectDark() {
    try {
      const body = doc.body;
      if (body && (body.classList.contains('dark') || doc.documentElement.classList.contains('dark'))) return true;
      if (body && (body.classList.contains('light') || doc.documentElement.classList.contains('light'))) return false;
      // 优先读酒馆主题 CSS 变量：正文色偏亮通常意味着深色背景，模糊底色可直接判明暗
      for (const node of [doc.documentElement, body]) {
        if (!node || typeof host.getComputedStyle !== 'function') continue;
        const cs = host.getComputedStyle(node);
        if (!cs || typeof cs.getPropertyValue !== 'function') continue;
        const scheme = String(cs.getPropertyValue('color-scheme') || '').trim();
        if (scheme === 'dark') return true;
        if (scheme === 'light') return false;
        const tint = parseCssColor(cs.getPropertyValue('--SmartThemeBlurTintColor'));
        if (tint && tint.alpha > 0.35) return colorLuminance(tint) < 0.55;
        const text = parseCssColor(cs.getPropertyValue('--SmartThemeBodyColor'));
        if (text && text.alpha > 0.35) return colorLuminance(text) > 0.55;
      }
      let node = body;
      for (let i = 0; i < 4 && node; i++) {
        const bg = host.getComputedStyle(node).backgroundColor;
        const c = parseCssColor(bg);
        if (c && c.alpha > 0.5) return colorLuminance(c) < 0.55;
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

  function applyThemeAll() {
    applyTheme(doc.getElementById(PANEL_ID));
    const mask = doc.getElementById(MODAL_ID);
    if (mask) applyTheme(mask.querySelector('.rpt-modal'));
    for (const entry of state.modalStack) {
      if (entry.el) applyTheme(entry.el.querySelector('.rpt-modal'));
    }
    applyTheme(doc.getElementById(BALL_ID));
    applyTheme(doc.getElementById(ENTRY_ID));
  }

  let themeObserver = null;
  let themeTimer = null;
  function startThemeObserver() {
    if (themeObserver) return;
    const MO = host.MutationObserver
      || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
    if (!MO) return;
    try {
      themeObserver = new MO(() => {
        clearLater(themeTimer);
        themeTimer = later(applyThemeAll, 100);
      });
      const opts = { attributes: true, attributeFilter: ['class', 'style'] };
      if (doc.documentElement) themeObserver.observe(doc.documentElement, opts);
      if (doc.body) themeObserver.observe(doc.body, opts);
    } catch (e) {
      if (themeObserver) { try { themeObserver.disconnect(); } catch (e2) { /* ignore */ } }
      themeObserver = null;
      logWarn('主题变化监听启动失败', e);
    }
  }

  /* ==================== 弹窗 ==================== */
  /* __MODAL_SLICE_START__ */

  let modalSeq = 0;              // 弹窗令牌自增源

  function focusNode(node) {
    if (!node || typeof node.focus !== 'function') return false;
    try { node.focus({ preventScroll: true }); } catch (e) {
      try { node.focus(); } catch (e2) { return false; }
    }
    return true;
  }
  function nodeVisible(node) {
    let n = node;
    while (n && n.nodeType === 1) {
      if (n.style && n.style.display === 'none') return false;
      if (n.classList && (n.classList.contains('rpt-collapsed') || n.classList.contains('rpt-hidden'))) return false;
      n = n.parentElement || n.parent;
    }
    return true;
  }
  function focusableNodes(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    return [...root.querySelectorAll('button,input,textarea,select,a')]
      .filter((n) => !n.disabled && !(n.attrs && n.attrs.type === 'hidden')
        && !(typeof n.getAttribute === 'function' && n.getAttribute('type') === 'hidden')
        && nodeVisible(n));
  }
  function restoreFocus(node) {
    if (!node || node.isConnected === false || !nodeVisible(node)) return;
    focusNode(node);
  }

  /**
   * 弹出弹窗。stack=true 时把当前弹窗原样压栈（设置→子弹窗、导入→确认），
   * 关闭上层后恢复下层 DOM，表单/勾选/滚动位置都不丢。
   * 令牌仍唯一：异步回调后关弹窗只关自己那一个，串联确认不会误关新弹窗。
   */
  // busy 按令牌计数：并发两个异步动作时先完成者不提前解除
  const modalBusyCounts = new Map();
  function setModalBusy(token, busy) {
    const next = Math.max(0, (modalBusyCounts.get(token) || 0) + (busy ? 1 : -1));
    if (next) modalBusyCounts.set(token, next); else modalBusyCounts.delete(token);
    if (token === state.openModalToken) { state.openModalBusy = next > 0; return; }
    const entry = state.modalStack.find((x) => x.token === token);
    if (entry) entry.busy = next > 0;
  }
  /** 内容区异步按钮（导入/清空/恢复等）统一走 busy 标记 */
  async function runModalBusy(token, fn) {
    setModalBusy(token, true);
    try {
      return await fn();
    } finally {
      setModalBusy(token, false);
    }
  }

  function showModal({ title, contentEl, buttons, wide, onClose, stack, confirmClose, initialFocus }) {
    const prevFocus = doc.activeElement || null;
    if (state.openModalEl && stack) {
      state.openModalEl.style.display = 'none';
      state.openModalEl.id = '';   // 只有顶层弹窗保留 MODAL_ID，避免重复 id
      state.modalStack.push({
        el: state.openModalEl,
        token: state.openModalToken,
        onClose: state.openModalOnClose,
        confirmClose: state.openModalConfirmClose,
        busy: state.openModalBusy,
        prevFocus: state.modalPrevFocus,
      });
    } else if (state.openModalEl) {
      while (state.openModalEl) closeModal();
    }
    const token = ++modalSeq;
    const titleId = `rpt-modal-title-${token}`;
    const box = el('div', {
      class: 'rpt-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId,
    }, [
      el('h3', { id: titleId, text: title }),
      contentEl || null,
    ]);
    if (wide) { box.style.width = '96vw'; box.style.maxWidth = '720px'; box.style.width = 'min(720px, 96vw)'; }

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
        if (btn.disabled) return;
        if (!b.onClick) { requestCloseModal(token); return; }
        for (const s of btnEls) s.disabled = true;
        setModalBusy(token, true);
        let ok = true;
        try {
          ok = (await b.onClick()) !== false;
        } catch (e) {
          logError('弹窗按钮回调出错', e);
          toast('操作失败：' + (e && e.message ? e.message : e), 'error');
          ok = false;
        } finally {
          setModalBusy(token, false);
          for (const s of btnEls) s.disabled = false;
        }
        if (ok !== false) closeModal(token);
      });
      btnEls.push(btn);
      actions.appendChild(btn);
    }
    if (buttonList.length) box.appendChild(actions);

    const mask = el('div', { id: MODAL_ID, class: 'rpt-modal-mask' }, box);
    // 遮罩关闭：按下与松手都在遮罩上才关（拖选/双击第二下误触不关）
    let maskDownOnMask = false;
    mask.addEventListener('mousedown', (e) => { maskDownOnMask = e.target === mask; });
    mask.addEventListener('click', (e) => {
      if (maskDownOnMask && e.target === mask) requestCloseModal(token);
      maskDownOnMask = false;
    });
    // 拖文件/链接到弹窗不整页导航；文本拖入输入框不拦
    const guardDrop = (e) => {
      const types = e.dataTransfer && e.dataTransfer.types;
      const isFile = types && [...types].includes('Files');
      const editable = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');
      if (isFile || !editable) e.preventDefault();
    };
    mask.addEventListener('dragover', guardDrop);
    mask.addEventListener('drop', guardDrop);
    doc.body.appendChild(mask);
    applyTheme(box);
    state.openModalEl = mask;
    state.openModalToken = token;
    state.openModalBusy = false;
    state.openModalOnClose = typeof onClose === 'function' ? onClose : null;
    state.openModalConfirmClose = typeof confirmClose === 'function' ? confirmClose : null;
    state.modalPrevFocus = prevFocus && !mask.contains(prevFocus) ? prevFocus : null;
    const target = typeof initialFocus === 'string'
      ? box.querySelector(initialFocus)
      : initialFocus;
    if (!focusNode(target)) {
      const first = focusableNodes(box)[0];
      if (first) focusNode(first);
      else { box.setAttribute('tabindex', '-1'); focusNode(box); }
    }
    return mask;
  }

  function closeModal(token) {
    if (typeof token !== 'number') token = undefined;
    // 串联确认的旧弹窗可能已被新弹窗压栈：按令牌摘掉它，不动当前弹窗
    if (token !== undefined && token !== state.openModalToken) {
      const idx = state.modalStack.findIndex((x) => x.token === token);
      if (idx < 0) return;
      const [entry] = state.modalStack.splice(idx, 1);
      if (entry.el) entry.el.remove();
      if (entry.onClose) { try { entry.onClose(); } catch (e) { logWarn('弹窗 onClose 回调出错', e); } }
      return;
    }
    if (!state.openModalEl) return;
    modalBusyCounts.delete(state.openModalToken);
    const cb = state.openModalOnClose;
    const prevFocus = state.modalPrevFocus;
    state.openModalEl.remove();
    state.openModalEl = null;
    state.openModalToken = 0;
    state.openModalBusy = false;
    state.openModalOnClose = null;
    state.openModalConfirmClose = null;
    state.modalPrevFocus = null;
    const under = state.modalStack.pop();
    if (under) {
      under.el.style.display = '';
      under.el.id = MODAL_ID;
      state.openModalEl = under.el;
      state.openModalToken = under.token;
      state.openModalBusy = !!under.busy;
      state.openModalOnClose = under.onClose;
      state.openModalConfirmClose = under.confirmClose;
      state.modalPrevFocus = under.prevFocus;
      applyTheme(under.el.querySelector('.rpt-modal'));
    }
    if (cb) {
      try { cb(); } catch (e) { logWarn('弹窗 onClose 回调出错', e); }
    }
    // onClose 可能又打开/关闭弹窗；只有当前状态稳定时才恢复焦点
    if (under && state.openModalEl === under.el) restoreFocus(prevFocus);
    else if (!state.openModalEl) restoreFocus(prevFocus);
  }

  /** 用户主动关闭（Esc/点遮罩/取消）：脏表单先确认，内部替换/保存成功走 closeModal 强关 */
  function requestCloseModal(token) {
    if (typeof token !== 'number') token = state.openModalToken;
    if (!state.openModalEl || token !== state.openModalToken) return;
    if (state.openModalBusy) return;   // 保存/导入进行中：Esc/遮罩不关，免得孤儿确认框/重复导入
    let message = '';
    try {
      message = state.openModalConfirmClose ? state.openModalConfirmClose() : '';
    } catch (e) {
      logWarn('弹窗关闭确认检查出错，按需确认处理', e);
      message = '内容可能已经修改但还没有保存，关闭会丢弃这些修改。';
    }
    if (!message) { closeModal(token); return; }
    void askConfirm('放弃未保存的修改？', String(message), {
      danger: true, okText: '放弃修改', cancelText: '继续编辑', stack: true,
    }).then(async (ok) => {
      // 确认框按钮的 closeModal 在 Promise 续体之后才跑，先让一拍等它恢复下层弹窗
      await Promise.resolve();
      if (ok && state.openModalToken === token) closeModal(token);
    });
  }

  const modalOpen = () => !!state.openModalEl;
  function closeAllModals() {
    while (state.openModalEl) closeModal();
  }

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
        stack: !!opts.stack,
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

    const panel = el('div', {
      id: PANEL_ID, class: 'rpt-hidden', role: 'dialog',
      'aria-label': '企鹅提词板', tabindex: '-1',
    });

    const head = el('div', { class: 'rpt-head' }, [
      el('span', { class: 'rpt-brand', text: '🐧 企鹅提词板' }),
      el('div', { class: 'rpt-tabs', role: 'tablist', 'aria-label': '条目池' }, [
        el('button', { class: 'rpt-tab', dataset: { pool: 'card' }, type: 'button', role: 'tab', 'aria-selected': 'false' }),
        el('button', { class: 'rpt-tab', dataset: { pool: 'global' }, type: 'button', role: 'tab', 'aria-selected': 'false' }),
      ]),
      el('div', { class: 'rpt-head-actions' }, [
        el('button', { class: 'rpt-icon', title: '新建条目', 'aria-label': '新建条目', text: '＋', dataset: { act: 'add' }, type: 'button' }),
        el('button', { class: 'rpt-icon', title: '设置', 'aria-label': '设置', text: '⚙', dataset: { act: 'settings' }, type: 'button' }),
        el('button', { class: 'rpt-icon', title: '关闭', 'aria-label': '关闭面板', text: '✕', dataset: { act: 'close' }, type: 'button' }),
      ]),
    ]);

    const searchRow = el('div', { class: 'rpt-search-row' }, [
      el('input', {
        class: 'rpt-search', placeholder: '🔍 搜索标题、描述或分组…', type: 'text',
        'aria-label': '搜索条目',
      }),
    ]);

    // 分组筛选 chips（没有分组时整行隐藏，见 renderGroupChips）
    const chipsRow = el('div', { class: 'rpt-chips rpt-collapsed' });

    const list = el('div', { class: 'rpt-list', role: 'listbox', 'aria-label': '条目列表' });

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
      el('span', { class: 'rpt-status', text: '就绪', 'aria-live': 'polite' }),
      logBtn,
      el('button', { class: 'rpt-btn', text: '预设库', dataset: { act: 'library' }, type: 'button' }),
      el('button', { class: 'rpt-btn', text: '批量导入', dataset: { act: 'import' }, type: 'button' }),
    ]);

    // 拖文件/链接到面板不整页导航；文本拖入搜索框不拦
    const guardPanelDrop = (e) => {
      const types = e.dataTransfer && e.dataTransfer.types;
      const isFile = types && [...types].includes('Files');
      const editable = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');
      if (isFile || !editable) e.preventDefault();
    };
    panel.addEventListener('dragover', guardPanelDrop);
    panel.addEventListener('drop', guardPanelDrop);
    panel.appendChild(head);
    panel.appendChild(searchRow);
    panel.appendChild(chipsRow);
    panel.appendChild(list);
    panel.appendChild(undoBar);
    panel.appendChild(logBox);
    panel.appendChild(foot);
    doc.body.appendChild(panel);

    // 拖动（面板被外部移除后重建时，先清上一轮的拖动监听）
    clearPanelDragListeners();
    makeDraggable(panel, head, (pos, startPos) => {
      const oldPos = settings.panelPosition;
      void persistSettingsChange(
        (st) => { st.panelPosition = pos; },
        (st) => { if (st.panelPosition === pos) st.panelPosition = oldPos; },
      ).then((ok) => {
        if (!ok && startPos) {   // 保存失败：DOM 位置恢复到拖动前，与存储一致
          panel.style.left = startPos.x + 'px';
          panel.style.top = startPos.y + 'px';
        }
      });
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
      if (state.clearSearch) state.clearSearch();
      renderAll();
    });

    const handleAct = (act) => {
      if (act === 'add') openEntryEditor(null);
      else if (act === 'import') openImportDialog();
      else if (act === 'library') openLibraryDialog();
      else if (act === 'settings') openSettings();
      else if (act === 'close') closePanel('button');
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

    // 搜索（防抖；Enter/方向键前 flush，页签/切卡时 clear）
    const searchInput = searchRow.querySelector('.rpt-search');
    state.flushSearch = () => {
      if (!searchTimer) return false;
      clearLater(searchTimer);
      searchTimer = null;
      state.keyword = searchInput.value;
      renderList();
      return true;
    };
    state.clearSearch = () => {
      clearLater(searchTimer);
      searchTimer = null;
      searchInput.value = '';
      state.keyword = '';
    };
    searchInput.setAttribute('enterkeyhint', 'search');
    searchInput.addEventListener('input', (e) => {
      if (e.isComposing) return;   // 组字期间只记值，compositionend 后再渲染
      const v = e.target.value;
      clearLater(searchTimer);
      searchTimer = later(() => {
        searchTimer = null;
        state.keyword = v;
        renderList();
      }, 120);
    });
    searchInput.addEventListener('compositionend', (e) => {
      const v = e.target.value;
      clearLater(searchTimer);
      searchTimer = later(() => {
        searchTimer = null;
        state.keyword = v;
        renderList();
      }, 120);
    });

    // 列表点击（事件委托）
    list.addEventListener('scroll', () => {
      try {
        if (list.scrollTop + list.clientHeight >= list.scrollHeight - 200) appendListChunk();
      } catch (e) { /* 假 DOM/异常尺寸不影响 */ }
    });
    list.addEventListener('click', (e) => {
      const item = e.target.closest('.rpt-item');
      if (!item) return;
      // 拖选标题文本松手不误注入（选区非折叠且锚点在列表内）
      try {
        const sel = host.getSelection && host.getSelection();
        if (sel && !sel.isCollapsed && sel.anchorNode && list.contains(sel.anchorNode)
          && !e.target.closest('[data-act]')) return;
      } catch (err) { /* ignore */ }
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
      setSelectedItem(item.dataset.id);
    });

    applyTheme(panel);
    renderLogButton();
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
    cardBtn.title = cardStore ? '当前角色卡的条目（随角色卡导出）'
      : (dataReadFailed.card ? '本卡池读取失败（不是没有打开角色卡），已禁止写入' : '没有打开角色卡');
    globalBtn.title = '跨角色卡通用的条目（随用户存档）';

    cardBtn.classList.toggle('rpt-active', state.pool === 'card');
    globalBtn.classList.toggle('rpt-active', state.pool === 'global');
    cardBtn.setAttribute('aria-selected', state.pool === 'card' ? 'true' : 'false');
    globalBtn.setAttribute('aria-selected', state.pool === 'global' ? 'true' : 'false');

    // 常驻提示：读失败与没打开角色卡要分清，不能假报「没有打开角色卡」
    const notices = [];
    if (dataReadFailed.global) notices.push('通用池读取失败，已禁止写入与备份以防覆盖数据，请刷新页面后再试');
    if (dataReadFailed.card) notices.push('本卡池读取失败（不是没有打开角色卡），已禁止写入以防覆盖数据，请刷新页面后再试');
    else if (!cardStore) notices.push('没有打开角色卡，只能看到「通用」条目');
    let notice = panel.querySelector('.rpt-notice');
    if (notices.length) {
      if (!notice) {
        notice = el('div', { class: 'rpt-notice' });
        panel.insertBefore(notice, panel.querySelector('.rpt-search-row'));
      }
      notice.textContent = notices.join('；');
    } else if (notice) {
      notice.remove();
    }
    renderLogButton();
  }

  /** 分组筛选 chips：池里有分组（或正筛着分组）时才显示整行 */
  function renderGroupChips() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const row = panel.querySelector('.rpt-chips');
    if (!row) return;
    const entries = currentEntries();
    const groups = entryGroups(entries);
    // 计数与筛选同口径：按 compareKey 建键（NPC/npc 算同一组），未分组键为 ''
    const counts = new Map();
    for (const e of entries) {
      const g = typeof e.group === 'string' ? e.group.trim() : '';
      const key = g ? compareKey(g) : '';
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    // 当前筛选已被删光（包括「未分组」被清零）时回到「全部」
    if (state.groupFilter != null
      && !counts.get(state.groupFilter ? compareKey(state.groupFilter) : '')) {
      state.groupFilter = null;
    }
    const wasCollapsed = row.classList.contains('rpt-collapsed');
    if (!groups.length && state.groupFilter == null) {
      row.classList.add('rpt-collapsed');
      row.textContent = '';
      if (!wasCollapsed) clampPanelToViewport();
      return;
    }
    const active = doc.activeElement;
    const focusGroup = active && row.contains(active) && active.classList.contains('rpt-chip')
      ? (active.dataset.group === undefined ? null : active.dataset.group)
      : undefined;
    row.classList.remove('rpt-collapsed');
    row.textContent = '';
    const chipActive = (value) => (value == null
      ? state.groupFilter == null
      : state.groupFilter != null && compareKey(state.groupFilter) === compareKey(value));
    const mkChip = (label, value) => {
      const chip = el('button', {
        class: `rpt-chip${chipActive(value) ? ' rpt-active' : ''}`,
        text: label,
        type: 'button',
        'aria-pressed': chipActive(value) ? 'true' : 'false',
      });
      if (value != null) chip.dataset.group = value;
      return chip;
    };
    const frag = doc.createDocumentFragment();
    frag.appendChild(mkChip(`全部 ${entries.length}`, null));
    for (const g of groups.slice(0, 100)) frag.appendChild(mkChip(`${g} ${counts.get(compareKey(g)) || 0}`, g));
    if (counts.get('')) frag.appendChild(mkChip(`未分组 ${counts.get('')}`, ''));
    row.appendChild(frag);
    if (focusGroup !== undefined) {
      const next = [...row.querySelectorAll('.rpt-chip')]
        .find((c) => {
          const v = c.dataset.group === undefined ? null : c.dataset.group;
          if (v == null || focusGroup == null) return v === focusGroup;
          return compareKey(v) === compareKey(focusGroup);
        });
      if (next) focusNode(next);
    }
    if (wasCollapsed) clampPanelToViewport();
  }

  // 增量渲染状态：首渲上限 + 分片追加，取消令牌防旧分片写新列表
  const LIST_RENDER_CHUNK = 300;
  const listRender = { entries: [], rendered: 0, token: 0, rowById: new Map() };
  function buildEntryRow(entry) {
    const item = el('div', {
      class: `rpt-item${entry.pinned ? ' rpt-pinned' : ''}${entry.id === state.selectedId ? ' rpt-selected' : ''}`,
      dataset: { id: entry.id },
      role: 'option',
      'aria-selected': entry.id === state.selectedId ? 'true' : 'false',
      'aria-label': entry.title || '（无标题）',
    }, [
      el('div', { class: 'rpt-item-main' }, [
        el('div', { class: 'rpt-item-title', dir: 'auto' }, [
          entry.title || '（无标题）',
          entry.group ? el('span', { class: 'rpt-group-tag', text: entry.group }) : null,
        ]),
        entry.desc ? el('div', { class: 'rpt-item-desc', dir: 'auto', title: entry.desc, text: entry.desc }) : null,
      ]),
      el('div', { class: 'rpt-item-actions' }, [
        el('button', {
          class: 'rpt-icon rpt-pin',
          title: entry.pinned ? '取消置顶' : '置顶',
          'aria-label': `${entry.pinned ? '取消置顶' : '置顶'}：${entry.title || '（无标题）'}`,
          'aria-pressed': entry.pinned ? 'true' : 'false',
          text: '📌',
          dataset: { act: 'pin' },
          type: 'button',
        }),
        el('button', {
          class: 'rpt-icon', title: '编辑', 'aria-label': `编辑：${entry.title || '（无标题）'}`,
          text: '✎', dataset: { act: 'edit' }, type: 'button',
        }),
        el('button', {
          class: 'rpt-icon rpt-del', title: '删除', 'aria-label': `删除：${entry.title || '（无标题）'}`,
          text: '×', dataset: { act: 'del' }, type: 'button',
        }),
      ]),
    ]);
    listRender.rowById.set(entry.id, item);
    return item;
  }
  function appendListChunk(upTo) {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const list = panel.querySelector('.rpt-list');
    if (!list) return;
    const target = Math.min(
      listRender.entries.length,
      upTo == null ? listRender.rendered + LIST_RENDER_CHUNK : upTo,
    );
    if (target <= listRender.rendered) return;
    const frag = doc.createDocumentFragment();
    for (let i = listRender.rendered; i < target; i++) {
      frag.appendChild(buildEntryRow(listRender.entries[i]));
    }
    list.appendChild(frag);
    listRender.rendered = target;
  }
  function scheduleListChunks(token) {
    if (listRender.rendered >= listRender.entries.length) return;
    let done = false;
    const step = () => {
      if (done) return;
      done = true;
      if (token !== listRender.token || !isActiveInstance() || !panelOpen()) return;
      appendListChunk();
      scheduleListChunks(token);
    };
    // idle 与兜底 timer 竞速：requestIdleCallback 不回调时列表也能续渲
    try {
      if (typeof host.requestIdleCallback === 'function') {
        host.requestIdleCallback(step, { timeout: 500 });
      }
    } catch (e) { /* 落到定时器 */ }
    later(step, 50);
  }
  function renderList() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    renderGroupChips();
    const list = panel.querySelector('.rpt-list');
    const active = doc.activeElement;
    let focusAct = null;
    let focusId = null;
    if (active && list.contains(active) && active.dataset && active.dataset.act) {
      const item = active.closest && active.closest('.rpt-item');
      if (item) { focusAct = active.dataset.act; focusId = item.dataset.id; }
    }
    list.textContent = '';
    state.visibleIds = [];
    listRender.entries = [];
    listRender.rendered = 0;
    listRender.rowById = new Map();
    listRender.token++;

    if (!currentStore()) {
      list.appendChild(el('div', { class: 'rpt-empty' }, dataReadFailed.card ? [
        '本卡池读取失败（不是没有打开角色卡），已禁止写入以防覆盖数据。',
        el('br'),
        '请刷新页面后再试，或先切到「通用」页签。',
      ] : [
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

    listRender.entries = entries;
    const token = listRender.token;
    appendListChunk(LIST_RENDER_CHUNK);
    scheduleListChunks(token);
    if (focusAct && focusId) {
      const focusIdx = state.visibleIds.indexOf(focusId);
      if (focusIdx >= listRender.rendered) appendListChunk(focusIdx + 1);
      const item = listRender.rowById.get(focusId);
      const btn = item && [...item.querySelectorAll('[data-act]')]
        .find((n) => n.dataset.act === focusAct);
      if (btn) focusNode(btn);
    }
  }

  /** 只更新旧/新选中两行，避免大量条目时全表 toggle */
  function setSelectedItem(id, scroll) {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) { state.selectedId = id; return; }
    const list = panel.querySelector('.rpt-list');
    const prev = listRender.rowById.get(state.selectedId)
      || (list && list.querySelector('.rpt-item.rpt-selected'));
    state.selectedId = id;
    if (prev && prev.dataset.id !== id) {
      prev.classList.remove('rpt-selected');
      prev.setAttribute('aria-selected', 'false');
    }
    // 键盘选中超出已渲范围：先补渲到该行
    const idx = state.visibleIds.indexOf(id);
    if (idx >= listRender.rendered) appendListChunk(idx + 1);
    const next = listRender.rowById.get(id)
      || (list && [...list.querySelectorAll('.rpt-item')].find((n) => n.dataset.id === id));
    if (next) {
      next.classList.add('rpt-selected');
      next.setAttribute('aria-selected', 'true');
      if (scroll && typeof next.scrollIntoView === 'function') {
        next.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  /** 置顶/取消置顶 */
  async function togglePin(id) {
    const store = currentStore();
    if (!store) return;
    const entry = store.entries.find((x) => x.id === id);
    if (!entry) return;
    let next = !entry.pinned;
    const res = await mutateStore(state.pool, (live) => {
      const target = live.entries.find((x) => x.id === id);
      if (!target) throw new Error('条目已不存在，可能已被删除');
      target.pinned = !target.pinned;   // 以事务内实时值为准，连点不互相覆盖
      next = target.pinned;
    });
    if (res.ok) {
      renderList();
      setStatus(next ? `已置顶：${entry.title}` : `已取消置顶：${entry.title}`);
    }
  }

  /* ---------- 删除撤销 ---------- */
  // undoGuard: 删除/撤销自身走 mutateStore 时挡住「新操作清撤销条」的逻辑
  let undoGuard = false;
  let undoState = null;   // { pool, store, entry, index, timer }（带池身份，切卡后撤销不写新卡）

  function clearUndoBar() {
    if (undoState && undoState.timer) clearLater(undoState.timer);
    undoState = null;
    const panel = doc.getElementById(PANEL_ID);
    const bar = panel && panel.querySelector('.rpt-undo');
    if (bar && !bar.classList.contains('rpt-collapsed')) {
      bar.classList.add('rpt-collapsed');
      clampPanelToViewport();
    }
  }

  function showUndoBar(pool, entry, index) {
    clearUndoBar();
    const panel = doc.getElementById(PANEL_ID);
    const bar = panel && panel.querySelector('.rpt-undo');
    if (!bar) return;
    const text = bar.querySelector('.rpt-undo-text');
    if (text) text.textContent = `已删除「${entry.title || '（无标题）'}」`;
    bar.classList.remove('rpt-collapsed');
    clampPanelToViewport();
    undoState = {
      pool,
      store: pool === 'card' ? cardStore : globalStore,
      entry: JSON.parse(JSON.stringify(entry)),
      index,
      startedMono: monoNow(),
      timer: later(clearUndoBar, 6000),
    };
  }

  async function undoDelete() {
    if (!undoState) return;
    // 定时器在后台可能被节流，过期校验以单调时钟为准
    if (!withinWindow(undoState.startedMono, monoNow(), 6000)) {
      clearUndoBar();
      setStatus('撤销已过期（超过 6 秒）');
      toast('撤销已过期（超过 6 秒）', 'warning');
      return;
    }
    const { pool, store: undoStore, entry, index } = undoState;
    clearUndoBar();
    undoGuard = true;
    try {
      let restored = false;
      const res = await mutateStore(pool, (live) => {
        if (live.entries.some((x) => x.id === entry.id)) return;
        const at = clamp(index, 0, live.entries.length);
        live.entries.splice(at, 0, normalizeEntry(entry));
        restored = true;
      }, undoStore ? { expectedStore: undoStore } : {});
      if (res.ok && restored) {
        renderAll();
        setStatus(`已恢复：${entry.title || '（无标题）'}`);
      } else if (res.ok) {
        renderAll();
        setStatus(`条目已存在，未重复恢复：${entry.title || '（无标题）'}`);
        toast('条目已存在，未重复恢复', 'warning');
      }
    } finally {
      undoGuard = false;
    }
  }

  function renderAll() {
    renderTabs();
    renderList();
    if (panelOpen()) clampPanelToViewport();   // 内容变高后底栏不出屏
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
    const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    body.textContent = '';
    if (!shown.length) {
      body.appendChild(el('div', { class: 'rpt-log rpt-log-empty', text: '（还没有日志）' }));
    } else {
      body.appendChild(frag);
      if (nearBottom) body.scrollTop = body.scrollHeight;
    }
    renderLogButton();
  }

  function renderLogButton() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const btn = panel.querySelector('[data-act="toggleLogs"]');
    if (btn) {
      const hasErr = logErrorCount > 0;
      btn.classList.toggle('rpt-btn-danger', hasErr);
      btn.textContent = hasErr ? `日志 (${logErrorCount})` : '日志';
    }
  }

  /** 把日志拼成可粘贴的纯文本 */
  function logsToText() {
    const nowDate = new Date();
    const offsetMin = -nowDate.getTimezoneOffset();
    const offsetSign = offsetMin < 0 ? '-' : '+';
    const offsetText = `UTC${offsetSign}${String(Math.floor(Math.abs(offsetMin) / 60)).padStart(2, '0')}`
      + `:${String(Math.abs(offsetMin) % 60).padStart(2, '0')}`;
    const header = [
      `企鹅提词板 v${SCRIPT_VERSION}`,
      `导出时间：${nowDate.toLocaleString('zh-CN', { hour12: false })}（${offsetText}）`,
      `环境：SillyTavern ${safeVersion('getTavernVersion')} / 酒馆助手 ${safeVersion('getTavernHelperVersion')}`,
      `条目：本卡 ${cardStore ? cardStore.entries.length : '不可用'} 条，通用 ${globalStore ? globalStore.entries.length : '?'} 条`,
      `设置：${settingsSummary()}`,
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
    clampPanelToViewport();
  }

  function clampPanelToViewport() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel || panel.classList.contains('rpt-hidden')) return;
    if (!panel.style.left && !panel.style.top) return;
    panel.style.left = clamp(parseFloat(panel.style.left) || 8, 8,
      Math.max(8, viewportW() - (panel.offsetWidth || 420) - 8)) + 'px';
    panel.style.top = clamp(parseFloat(panel.style.top) || 8, 8,
      Math.max(8, viewportH() - (panel.offsetHeight || 480) - 8)) + 'px';
  }

  function applyPanelPosition() {
    const panel = doc.getElementById(PANEL_ID);
    if (!panel) return;
    const w = panel.offsetWidth || 420;
    const h = panel.offsetHeight || 480;

    const saved = settings.panelPosition;
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      panel.style.left = clamp(saved.x, 8, Math.max(8, viewportW() - w - 8)) + 'px';
      panel.style.top = clamp(saved.y, 8, Math.max(8, viewportH() - h - 8)) + 'px';
      return;
    }

    let left = clamp(Math.round((viewportW() - w) / 2), 8, Math.max(8, viewportW() - w - 8));
    let top = clamp(Math.round((viewportH() - h) / 2), 8, Math.max(8, viewportH() - h - 8));

    const ta = findSendTextarea();
    if (ta) {
      try {
        const r = ta.getBoundingClientRect();
        left = clamp(Math.round(r.left + r.width / 2 - w / 2), 8, Math.max(8, viewportW() - w - 8));
        const above = Math.round(r.top - h - 10);
        top = above >= 8 ? above : clamp(Math.round(r.bottom + 10), 8, Math.max(8, viewportH() - h - 8));
      } catch (e) { /* ignore */ }
    }
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
  }

  function instanceToken() {
    const v = host[INSTANCE_KEY];
    if (typeof v === 'string') return v;
    return v && typeof v === 'object' ? v.token : null;
  }
  const isActiveInstance = () => !disposed && instanceToken() === TOKEN;

  function openPanel(force) {
    if (!isActiveInstance()) {
      toast('检测到另一个企鹅提词板实例在运行，请到脚本库只保留一个', 'error');
      return;
    }
    if (mutatePendingCount === 0 && savePendingCount === 0
      && !modalOpen() && !restoreInFlight && !backupInFlight) {
      const keepPool = state.pool;
      const keepPinned = state.poolPinned;
      const keepKeyword = state.keyword;
      loadAll();
      state.poolPinned = keepPinned;
      state.keyword = keepKeyword;
      state.pool = keepPool === 'card' && !cardStore ? 'global' : keepPool;
    }
    // 400ms 防重开只针对「点击外部关闭后同一次点击又触发入口」；
    // 主动关闭/快捷键/悬浮球重开不受影响
    if (!force && state.lastClosedSource === 'outside'
      && withinWindow(state.lastClosedAtMono, monoNow(), 400)) return;

    const wasOpen = panelOpen();
    if (!wasOpen) {
      const active = doc.activeElement;
      const panel0 = doc.getElementById(PANEL_ID);
      state.panelPrevFocus = active && !(panel0 && panel0.contains(active)) ? active : null;
    }
    buildPanel();
    const panel = doc.getElementById(PANEL_ID);
    panel.style.visibility = 'hidden';
    panel.classList.remove('rpt-hidden');
    applyTheme(panel);
    renderAll();                 // 先渲染再定位，高度以真实内容为准
    applyPanelPosition();
    panel.style.visibility = '';
    const search = panel.querySelector('.rpt-search');
    if (search && search.value !== state.keyword) search.value = state.keyword;
    const logBox = panel.querySelector('.rpt-logs');
    if (logBox && !logBox.classList.contains('rpt-collapsed') && !modalOpen()) {
      logErrorCount = 0;   // 面板打开且日志区可见：算看过了
      renderLogButton();
    }
    // 触摸设备不自动聚焦搜索框，避免弹软键盘遮挡
    let coarse = false;
    try { coarse = !!(host.matchMedia && host.matchMedia('(pointer: coarse)').matches); } catch (e) { /* ignore */ }
    if (!coarse) focusNode(search || panel);
  }

  function closePanel(source) {
    listRender.token++;   // 关面板即停分片渲染
    const panel = doc.getElementById(PANEL_ID);
    const active = doc.activeElement;
    const focusInside = !!(panel && active && panel.contains(active));
    if (panel) panel.classList.add('rpt-hidden');
    state.lastClosedAt = Date.now();
    state.lastClosedAtMono = monoNow();
    state.lastClosedSource = source || '';
    const prevFocus = state.panelPrevFocus;
    state.panelPrevFocus = null;
    if (focusInside) restoreFocus(prevFocus);
  }

  const panelOpen = () => {
    const panel = doc.getElementById(PANEL_ID);
    return !!(panel && !panel.classList.contains('rpt-hidden'));
  };

  function togglePanel(force) {
    if (!isActiveInstance()) return;
    if (panelOpen()) closePanel('toggle');
    else openPanel(force === true);
  }

  /* ==================== 拖动 ==================== */

  // 面板拖动监听登记：面板被外部移除重建时先清旧的，dispose 时一并摘（含 swallow-click）
  let panelDragListeners = [];
  function clearPanelDragListeners() {
    for (const [target, type, fn, opts] of panelDragListeners) {
      try { target.removeEventListener(type, fn, opts); } catch (e) { /* ignore */ }
    }
    panelDragListeners = [];
  }
  function makeDraggable(target, handle, onEnd) {
    const onDrag = (t, type, fn, opts) => {
      t.addEventListener(type, fn, opts);
      panelDragListeners.push([t, type, fn, opts]);
    };
    let dragging = false;
    let moved = false;
    let sx = 0; let sy = 0; let ox = 0; let oy = 0;

    const begin = (x, y) => {
      const r = target.getBoundingClientRect();
      sx = x; sy = y; ox = r.left; oy = r.top;
      dragging = true; moved = false;
      target.classList.add('rpt-dragging');
    };
    const move = (x, y, threshold) => {
      if (!dragging) return;
      const dx = x - sx;
      const dy = y - sy;
      if (!moved && Math.hypot(dx, dy) < (threshold || 4)) return;
      moved = true;
      const w = target.offsetWidth;
      const h = target.offsetHeight;
      target.style.left = clamp(ox + dx, 8, Math.max(8, viewportW() - w - 8)) + 'px';
      target.style.top = clamp(oy + dy, 8, Math.max(8, viewportH() - h - 8)) + 'px';
    };
    const end = () => {
      if (!dragging) return;
      dragging = false;
      target.classList.remove('rpt-dragging');
      if (moved && typeof onEnd === 'function') {
        onEnd({
          x: parseFloat(target.style.left) || 0,
          y: parseFloat(target.style.top) || 0,
        }, { x: ox, y: oy });
      }
      // 拖动结束后紧跟的 click 要拦掉，否则会误触发点击
      if (moved) {
        const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
        onDrag(doc, 'click', swallow, { capture: true, once: true });
        later(() => {
          doc.removeEventListener('click', swallow, { capture: true });
          // 登记回收：swallow 用完即从登记表摘掉，不累积
          panelDragListeners = panelDragListeners.filter((x) => x[2] !== swallow);
        }, 0);
      }
    };

    handle.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest && e.target.closest('button,input,textarea,select')) return;
      e.preventDefault();
      begin(e.clientX, e.clientY);
    });
    onDrag(doc, 'mousemove', (e) => {
      if (dragging && e.buttons === 0) { end(); return; }   // 窗外松手 mouseup 丢失
      move(e.clientX, e.clientY, 4);
    });
    onDrag(doc, 'mouseup', end);
    onDrag(doc, 'touchcancel', end);
    onDrag(host, 'blur', end);

    handle.addEventListener('touchstart', (e) => {
      if (e.target.closest && e.target.closest('button,input,textarea,select')) return;
      const t = e.touches[0];
      if (t) begin(t.clientX, t.clientY);
    }, { passive: true });
    onDrag(doc, 'touchmove', (e) => {
      const t = e.touches[0];
      if (t) move(t.clientX, t.clientY, 8);   // 触摸阈值 8px，鼠标 4px
    }, { passive: true });
    onDrag(doc, 'touchend', end);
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
      : { x: viewportW() - size - 18, y: Math.round(viewportH() * 0.72) };

    const ball = el('div', {
      id: BALL_ID,
      title: '企鹅提词板（点击打开，右键隐藏）',
      'aria-label': '打开企鹅提词板',
      role: 'button',
      tabindex: '0',
      text: '🐧',
    });
    applyTheme(ball);
    ball.style.left = clamp(pos.x, 8, Math.max(8, viewportW() - size - 8)) + 'px';
    ball.style.top = clamp(pos.y, 8, Math.max(8, viewportH() - size - 8)) + 'px';

    let sx = 0; let sy = 0; let ox = 0; let oy = 0;
    let dragging = false;
    let moved = false;
    let touchEndAt = 0;
    let lastMovedAt = 0;

    const move = (x, y, threshold) => {
      if (!dragging) return;
      const dx = x - sx;
      const dy = y - sy;
      if (!moved && Math.hypot(dx, dy) < (threshold || 4)) return;
      moved = true;
      ball.style.left = clamp(ox + dx, 8, Math.max(8, viewportW() - size - 8)) + 'px';
      ball.style.top = clamp(oy + dy, 8, Math.max(8, viewportH() - size - 8)) + 'px';
    };
    const end = () => {
      if (!dragging) return;
      dragging = false;
      ball.classList.remove('rpt-dragging');
      if (moved) {
        lastMovedAt = monoNow();
        const oldPos = settings.ballPosition;
        const startPos = { x: ox, y: oy };
        const newPos = {
          x: parseFloat(ball.style.left) || 0,
          y: parseFloat(ball.style.top) || 0,
        };
        void persistSettingsChange(
          (st) => { st.ballPosition = newPos; },
          (st) => { if (st.ballPosition === newPos) st.ballPosition = oldPos; },
        ).then((ok) => {
          if (!ok) {
            ball.style.left = startPos.x + 'px';
            ball.style.top = startPos.y + 'px';
          }
        });
        later(() => { moved = false; }, 120);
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
      if (monoNow() - touchEndAt < 300) return;   // 触摸后的兼容鼠标事件不重置 moved
      e.preventDefault();
      begin(e.clientX, e.clientY);
    });
    onBall(doc, 'mousemove', (e) => {
      if (dragging && e.buttons === 0) { end(); return; }
      move(e.clientX, e.clientY, 4);
    });
    onBall(doc, 'mouseup', end);
    onBall(doc, 'touchcancel', end);
    onBall(host, 'blur', end);

    ball.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      if (t) begin(t.clientX, t.clientY);
    }, { passive: true });
    onBall(doc, 'touchmove', (e) => {
      const t = e.touches[0];
      if (t) move(t.clientX, t.clientY, 8);
    }, { passive: true });
    onBall(doc, 'touchend', () => { touchEndAt = monoNow(); end(); });

    ball.addEventListener('click', (e) => {
      if (moved) return;
      if (lastMovedAt && monoNow() - lastMovedAt < 350) return;
      e.stopPropagation();
      togglePanel(true);   // 入口主动点击不受 400ms 防重开影响
    });
    ball.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      togglePanel(true);
    });

    ball.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (moved || dragging) return;   // 拖动中长按停顿不弹隐藏确认
      // 右键是唯一的"破坏性"入口，加一次确认，避免误触后找不到入口
      let yes = true;
      try {
        yes = typeof host.confirm === 'function' ? host.confirm('隐藏悬浮球？可在设置里重新开启。') : true;
      } catch (err) { yes = false; }
      if (!yes) return;
      clearBallListeners();
      ball.remove();
      void persistSettingsChange(
        (st) => { st.showFloatingBall = false; },
        (st) => { st.showFloatingBall = true; },
      ).then((ok) => {
        if (!ok) { buildBall(); return; }
        toast('悬浮球已隐藏，可在设置里重新开启');   // 确认落盘后才报成功
      });
    });

    doc.body.appendChild(ball);
  }

  /* ==================== 条目编辑 ==================== */

  function openEntryEditor(id) {
    const store = currentStore();
    if (!store) { toast('当前没有可用条目池', 'warning'); return; }

    const editing = id ? store.entries.find((x) => x.id === id) : null;

    const titleInput = el('input', {
      id: 'rpt-editor-title',
      class: 'rpt-input', type: 'text', placeholder: '例如：徐渭',
      value: editing ? editing.title : '',
    });
    const descInput = el('input', {
      id: 'rpt-editor-desc',
      class: 'rpt-input', type: 'text', placeholder: '例如：{{user}}，冷漠剑客（不注入；随本卡分享/导出/备份带走）',
      value: editing ? editing.desc : '',
    });
    const contentArea = el('textarea', {
      id: 'rpt-editor-content',
      class: 'rpt-textarea',
      placeholder: '例如：徐渭：“|”',
    });
    contentArea.value = editing ? editing.content : '';

    // 分组：自由填，datalist 给已有分组做建议；新建时默认跟当前筛选的分组走
    const groupInput = el('input', {
      id: 'rpt-editor-group',
      class: 'rpt-input', type: 'text', placeholder: '例如：NPC、常用格式（留空 = 未分组）',
      value: editing ? (editing.group || '') : (state.groupFilter || ''),
      list: 'rpt-group-suggestions',
    });
    const groupList = el('datalist', { id: 'rpt-group-suggestions' },
      entryGroups(store.entries).slice(0, 100).map((g) => el('option', { value: g })));

    const preview = el('div', { class: 'rpt-preview', dir: 'auto' });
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
        el('label', { class: 'rpt-label', for: 'rpt-editor-title', text: '标题' }),
        titleInput,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-editor-desc', text: '描述（不注入；随本卡分享/导出/备份带走）' }),
        descInput,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-editor-group', text: '分组（可留空）' }),
        groupInput,
        groupList,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-editor-content', text: '注入内容' }),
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
          el('br'),
          `注入内容留空保存时自动填「标题：“|”」。长度上限：标题 ${LIMITS.entryTitle} 字、描述 ${LIMITS.entryDesc} 字、注入内容 ${LIMITS.entryContent} 字、分组 30 字，超限保存时会明示拒绝（不会静默截断）。字面反斜杠写 `,
          el('kbd', { text: '\\\\' }),
          '，字面占位符写 ',
          el('kbd', { text: '\\{{char}}' }),
          '（注入时去掉反斜杠、不展开）。',
        ]),
        preview,
      ]),
    ]);

    const save = async () => {
      // 入口一次性捕获全部字段：保存进行中改表单不会一半快照一半现读
      const captured = {
        title: stripInvisible(titleInput.value).trim(),
        desc: descInput.value,
        content: contentArea.value,
        group: groupInput.value,
      };
      const title = captured.title;
      if (!title) {
        logWarn('条目保存被拒绝：标题为空或纯不可见字符');
        toast('标题不能为空（纯零宽/不可见字符不算标题）', 'warning');
        return false;
      }
      if (title.length > LIMITS.entryTitle || captured.desc.length > LIMITS.entryDesc
        || captured.content.length > LIMITS.entryContent) {
        logWarn('条目保存被拒绝：超过长度上限');
        toast(`条目太长：标题最多 ${LIMITS.entryTitle} 字、描述 ${LIMITS.entryDesc} 字、注入内容 ${LIMITS.entryContent} 字`, 'warning');
        return false;
      }
      // 注入内容留空时按设计自动填默认模板，而不是拦着不让存
      const content = captured.content.trim() ? captured.content : defaultContent(title);

      if (!storeStillValid(state.pool, store)) return false;

      const editingId = editing ? editing.id : null;
      const originalTitle = editing ? editing.title : '';
      let finalTitle = title;
      const controls = [titleInput, descInput, groupInput, contentArea];
      for (const c of controls) c.disabled = true;
      let res;
      try {
        res = await mutateStore(state.pool, (live) => {
          if (editingId) {
            const target = live.entries.find((x) => x.id === editingId);
            if (!target) throw new Error('条目已不存在，可能已被删除');
            // 改名与新建同口径：同池重名自动改名并明示；标题没改时不因既有重名被迫改名
            if (compareKey(title) !== compareKey(originalTitle)) {
              finalTitle = createTitleAllocator(
                live.entries.filter((x) => x.id !== editingId).map((x) => x.title),
              )(title);
            }
            target.title = finalTitle;
            target.desc = stripInvisible(captured.desc);
            target.content = stripInvisible(content, true);
            target.group = sliceSafe(stripInvisible(captured.group).trim(), 30).trim();
            target.updatedAt = Date.now();
          } else {
            finalTitle = uniqueTitle(title, live.entries.map((x) => x.title));
            live.entries.push(normalizeEntry({
              id: newId(),
              title: finalTitle,
              desc: captured.desc,
              content,
              group: captured.group.trim(),
              createdAt: Date.now(),
              updatedAt: Date.now(),
            }));
          }
        });
      } finally {
        for (const c of controls) c.disabled = false;
      }

      if (res.ok) {
        renderAll();
        if (finalTitle !== title) {
          setStatus(editingId
            ? `已保存修改，标题重名已改名为「${finalTitle}」`
            : `已新建条目「${finalTitle}」（标题重名已自动改名）`);
          toast(`标题「${title}」已存在，已改名为「${finalTitle}」`, 'warning');
        } else {
          setStatus(editingId ? '已保存修改' : '已新建条目');
        }
      }
      return res.ok;
    };

    const initialEditor = JSON.stringify([
      titleInput.value, descInput.value, groupInput.value, contentArea.value,
    ]);
    showModal({
      title: editing ? '编辑条目' : '新建条目',
      contentEl: body,
      initialFocus: titleInput,
      confirmClose: () => (JSON.stringify([
        titleInput.value, descInput.value, groupInput.value, contentArea.value,
      ]) !== initialEditor ? '条目内容已经修改但还没有保存，关闭会丢弃这些修改。' : ''),
      buttons: [
        { text: '取消' },
        { text: '保存', primary: true, onClick: save },
      ],
    });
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
        '」吗？删除后 6 秒内且未做其他改动时，可以在面板里撤销。',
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
              }, { backupDelayMs: 6000 });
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

  /**
   * 收集要扫描的世界书名（角色卡绑定 + 可选聊天/群成员/全局）。
   * 每路读取带 30 秒超时；失败写进 notes 汇总到界面，不假报已扫描数。
   */
  async function collectWorldbookNames(opts, notes) {
    const o = opts || {};
    const names = [];
    const pushBinds = (binds) => {
      // 异型返回（字符串/数组）不静默当空：字符串当单书名、数组当书名列表，其余记 notes
      if (typeof binds === 'string' && binds) { names.push(binds); return; }
      if (Array.isArray(binds)) { names.push(...binds.filter((x) => typeof x === 'string')); return; }
      if (!binds || typeof binds !== 'object') {
        if (binds != null) notes.push('世界书绑定返回形态异常，已跳过');
        return;
      }
      if (typeof binds.primary === 'string' && binds.primary) names.push(binds.primary);
      if (Array.isArray(binds.additional)) names.push(...binds.additional);
      else if (typeof binds.additional === 'string' && binds.additional) names.push(binds.additional);
    };
    const fnChar = G('getCharWorldbookNames');
    if (!fnChar) {
      logWarn('getCharWorldbookNames 接口缺失，无法读取角色卡/群成员世界书绑定');
      notes.push('角色卡世界书绑定接口不可用（getCharWorldbookNames 缺失）');
      if (Array.isArray(o.groupMembers) && o.groupMembers.length) {
        notes.push('群成员世界书绑定未扫描（接口缺失）');
      }
    } else {
      try {
        pushBinds(await callWithTimeout(fnChar, ['current'], 30000, 'getCharWorldbookNames'));
      } catch (e) {
        logWarn('读取角色卡世界书绑定失败', e);
        notes.push('角色卡世界书绑定读取失败');
      }
    }
    if (o.includeChat) {
      const fnChatWb = G('getChatWorldbookName');
      if (!fnChatWb) {
        logWarn('getChatWorldbookName 接口缺失，聊天世界书未扫描');
        notes.push('聊天世界书接口不可用（getChatWorldbookName 缺失）');
      } else {
        try {
          const chatWb = await callWithTimeout(fnChatWb, ['current'], 30000, 'getChatWorldbookName');
          if (typeof chatWb === 'string' && chatWb) names.push(chatWb);
          else if (chatWb != null && chatWb !== '') notes.push('聊天世界书返回形态异常，已跳过');
        } catch (e) {
          logWarn('读取聊天世界书失败', e);
          notes.push('聊天世界书读取失败');
        }
      }
    }
    if (fnChar && Array.isArray(o.groupMembers)) {
      for (const member of o.groupMembers) {
        if (o.stale && o.stale()) break;
        try {
          pushBinds(await callWithTimeout(fnChar, [member], 30000, 'getCharWorldbookNames'));
        } catch (e) {
          logWarn(`读取群成员「${member}」的世界书绑定失败`, e);
          notes.push(`群成员「${member}」世界书绑定读取失败`);
        }
      }
    }
    if (o.includeGlobal) {
      const fnGlobal = G('getGlobalWorldbookNames');
      if (!fnGlobal) {
        logWarn('getGlobalWorldbookNames 接口缺失，全局世界书未扫描');
        notes.push('全局世界书接口不可用（getGlobalWorldbookNames 缺失）');
      } else {
        try {
          const g = await callWithTimeout(fnGlobal, [], 30000, 'getGlobalWorldbookNames');
          if (Array.isArray(g)) names.push(...g);
          else if (typeof g === 'string' && g) names.push(g);
          else if (g != null) notes.push('全局世界书列表返回形态异常，已跳过');
        } catch (e) {
          logWarn('读取全局世界书列表失败', e);
          notes.push('全局世界书列表读取失败');
        }
      }
    }
    return [...new Set(names.filter((n) => typeof n === 'string' && n))];
  }

  /** 世界书条目异型返回归一化：数组 / {entries:[...]} / 单对象；其余返回 null 表示形态异常 */
  function normalizeWorldbookEntries(raw) {
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object' && Array.isArray(raw.entries)) return raw.entries;
    if (raw && typeof raw === 'object' && (raw.name != null || raw.content != null)) return [raw];
    return null;
  }
  /** 聊天消息异型返回归一化：数组 / 单对象；其余 null */
  function normalizeChatMessages(raw) {
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object' && (raw.message != null || raw.name != null)) return [raw];
    return null;
  }
  /** 楼层号归一化：数字 / 数字字符串显式转换，其余 NaN */
  function normalizeMessageId(raw) {
    if (typeof raw === 'number') return raw;
    if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return Number(raw.trim());
    return NaN;
  }

  function openImportDialog() {
    const store = currentStore();
    if (!store) { toast('当前没有可用条目池', 'warning'); return; }

    let mode = 'npc';
    let dialogSeq = 0;
    let modalToken = 0;
    let pasteArea = null;

    const body = el('div', {});
    const tabs = el('div', { class: 'rpt-tabs', role: 'tablist', 'aria-label': '批量导入方式' }, [
      el('button', { class: 'rpt-tab rpt-active', text: 'NPC列表', dataset: { mode: 'npc' }, type: 'button', role: 'tab', 'aria-selected': 'true' }),
      el('button', { class: 'rpt-tab', text: '从世界书导入', dataset: { mode: 'worldbook' }, type: 'button', role: 'tab', 'aria-selected': 'false' }),
      el('button', { class: 'rpt-tab', text: '批量粘贴', dataset: { mode: 'paste' }, type: 'button', role: 'tab', 'aria-selected': 'false' }),
    ]);
    // 三个 pane 各建一次并保留 DOM：切页签只隐藏，不丢勾选/过滤/粘贴文本，也不重扫
    const panes = {
      npc: el('div', { dataset: { pane: 'npc' } }),
      worldbook: el('div', { dataset: { pane: 'worldbook' } }),
      paste: el('div', { dataset: { pane: 'paste' } }),
    };
    let pane = panes.npc;
    body.appendChild(tabs);
    body.appendChild(panes.npc);
    body.appendChild(panes.worldbook);
    body.appendChild(panes.paste);

    let buildNpcPane = () => {};
    let buildWorldbookPane = () => {};
    let buildPastePane = () => {};
    const builtPanes = new Set();

    const switchMode = (next) => {
      mode = next;
      tabs.querySelectorAll('.rpt-tab').forEach((b) => {
        const on = b.dataset.mode === mode;
        b.classList.toggle('rpt-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      for (const [name, node] of Object.entries(panes)) {
        node.style.display = name === mode ? '' : 'none';
      }
      if (!builtPanes.has(mode)) {
        builtPanes.add(mode);
        pane = panes[mode];
        if (mode === 'npc') buildNpcPane();
        else if (mode === 'worldbook') buildWorldbookPane();
        else buildPastePane();
      }
    };
    tabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.rpt-tab');
      if (btn) switchMode(btn.dataset.mode);
    });

    /* ---- NPC列表 ---- */
    buildNpcPane = () => {
      const paneSeq = dialogSeq;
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
      const filterInput = el('input', { class: 'rpt-input', type: 'text', placeholder: '🔍 过滤 NPC 名、别名或出处…', 'aria-label': '过滤 NPC' });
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

      const matchesFilter = (c, kwKey) => {
        if (!kwKey) return true;
        const blob = searchKey(`${c.name} ${(c.aliases || []).join(' ')} ${c.preview || ''} ${sourceTags(c).join(' ')}`);
        return blob.includes(kwKey);
      };

      const renderCandidates = () => {
        listBox.textContent = '';
        const kw = searchKey(String(filterInput.value || '').trim());
        const shown = candidates.filter((c) => matchesFilter(c, kw));

        if (!shown.length) {
          listBox.appendChild(el('div', {
            class: 'rpt-hint',
            text: candidates.length ? '没有匹配的 NPC。' : '没有找到 NPC 候选。可以勾上更多来源重新扫描，或切到「批量粘贴」手动输入。',
          }));
        }

        const frag = doc.createDocumentFragment();
        for (const c of shown) {
          const cb = el('input', { type: 'checkbox', 'aria-label': `选择 NPC：${c.name}` });
          cb.checked = checked.has(c.name);
          cb.addEventListener('change', () => {
            if (cb.checked) checked.add(c.name);
            else checked.delete(c.name);
            updateStatus();
          });
          const nameLine = el('div', { class: 'rpt-check-name', dir: 'auto' }, [
            c.name,
            ...sourceTags(c).map((t) => el('span', { class: 'rpt-tag', text: t })),
          ]);
          const item = el('label', { class: 'rpt-check-item' }, [
            cb,
            el('div', { class: 'rpt-check-main' }, [
              nameLine,
              c.preview ? el('div', { class: 'rpt-check-preview', dir: 'auto', title: c.preview, text: c.preview }) : null,
            ]),
          ]);
          frag.appendChild(item);
        }
        listBox.appendChild(frag);
        updateStatus();
      };

      const updateStatus = () => {
        status.textContent = `候选 ${candidates.length} 个 NPC，已选 ${checked.size} 个（高可信的已自动勾选）`;
      };

      let filterTimer = null;
      filterInput.addEventListener('input', (e) => {
        if (e.isComposing) return;
        clearLater(filterTimer);
        filterTimer = later(renderCandidates, 120);
      });
      filterInput.addEventListener('compositionend', () => {
        clearLater(filterTimer);
        filterTimer = later(renderCandidates, 120);
      });

      toolbar.addEventListener('click', (e) => {
        const btn = e.target.closest('.rpt-btn');
        if (!btn) return;
        const kw = searchKey(String(filterInput.value || '').trim());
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
        const stale = () => mySeq !== loadSeq || paneSeq !== dialogSeq || disposed;
        setLoading(true);
        hint.textContent = '正在获取 NPC 列表…';
        const notes = [];   // 只记失败/缺失；「没找到」类信息走 infos，不误报部分失败
        const infos = [];
        const rawCandidates = [];
        const dictionary = [];
        let wbCount = 0;
        let chatCount = 0;

        // 主角色、用户人设与群成员不是 NPC，扫描前先排除
        const excludeNames = [];
        try {
          const fn = G('getCurrentCharacterName');
          if (fn) { const n = safeNameValue(await callWithTimeout(fn, [], 30000, 'getCurrentCharacterName')); if (n) excludeNames.push(n); }
        } catch (e) { logWarn('读取当前角色名失败，NPC 扫描未排除主角色', e); notes.push('主角色名读取失败，未排除'); }
        try {
          const fn = G('getCurrentPersonaName');
          if (fn) { const n = safeNameValue(await callWithTimeout(fn, [], 30000, 'getCurrentPersonaName')); if (n) excludeNames.push(n); }
        } catch (e) { logWarn('读取当前人设名失败，NPC 扫描未排除人设', e); notes.push('人设名读取失败，未排除'); }
        // 群聊时当前角色名为空，群成员本就是可发言角色，单独排除
        const groupMembers = getGroupMemberNames(notes);
        for (const n of groupMembers) excludeNames.push(n);
        lastExcludeNames = excludeNames.slice();

        /* 来源一：世界书（角色卡绑定 + 聊天世界书，可选全局） */
        if (tgWorldbook.input.checked) {
          const fnGet = G('getWorldbook');
          if (!fnGet) {
            logWarn('getWorldbook 接口缺失，世界书未扫描');
            notes.push('世界书接口不可用（getWorldbook 缺失）');
          } else {
            const uniq = await collectWorldbookNames({
              includeChat: true,
              includeGlobal: tgGlobal.input.checked,
              groupMembers,
              stale,
            }, notes);
            if (stale()) return;
            if (!uniq.length && !notes.length) infos.push('未找到绑定的世界书');
            for (const wbName of uniq) {
              if (stale()) return;
              try {
                const entriesRaw = await callWithTimeout(fnGet, [wbName], 30000, 'getWorldbook');
                const entries = normalizeWorldbookEntries(entriesRaw);
                if (!entries) { notes.push(`世界书「${wbName}」返回形态异常，已跳过`); continue; }
                wbCount++;
                const cands = worldbookNpcCandidates(entries, wbName)
                  .filter((c) => c.score >= -2);
                for (const c of cands) {
                  rawCandidates.push({ ...c, sources: ['worldbook'] });
                  dictionary.push({ name: c.name, aliases: c.aliases });
                }
              } catch (e) {
                logWarn(`读取世界书「${wbName}」失败`, e);
                notes.push(`世界书「${wbName}」读取失败`);
              }
            }
          }
        }

        /* 来源二：开场白说话人（聊天第 0 楼当前页 + 角色卡备选页，备选页只计出现不累计） */
        if (tgGreeting.input.checked) {
          try {
            const texts = [];
            try {
              const fnMsgs = G('getChatMessages');
              if (!fnMsgs) {
                logWarn('getChatMessages 接口缺失，开场白改用角色卡 first_messages');
                notes.push('聊天第 0 楼接口不可用（getChatMessages 缺失）');
              } else {
                const floor0 = normalizeChatMessages(await callWithTimeout(fnMsgs, [0, { hide_state: 'all', include_swipes: false }], 30000, 'getChatMessages'));
                if (!floor0) notes.push('聊天第 0 楼返回形态异常');
                const first = floor0 ? floor0[0] : null;
                if (first && first.message) texts.push(String(first.message));
              }
            } catch (e) { logWarn('读取聊天第 0 楼失败，开场白改用角色卡 first_messages', e); notes.push('聊天第 0 楼读取失败'); }
            const fnChar = G('getCharacter');
            if (fnChar) {
              const ch = await callWithTimeout(fnChar, ['current'], 30000, 'getCharacter');
              const greetings = ch && Array.isArray(ch.first_messages) ? ch.first_messages : [];
              for (const g of greetings) if (g) texts.push(String(g));
            } else {
              logWarn('getCharacter 接口缺失，开场白备选页未扫描');
              notes.push('开场白备选页接口不可用（getCharacter 缺失）');
            }
            const seenGreeting = new Map();
            const preparedDict = prepareDictionary(dictionary.map((d) => d.name));
            for (const text of texts) {
              for (const sp of extractSpeakerNames(text, { dictionary, preparedDictionary: preparedDict })) {
                const key = npcCompareKey(sp.name);
                if (!seenGreeting.has(key)) seenGreeting.set(key, sp);
              }
            }
            for (const sp of seenGreeting.values()) {
              rawCandidates.push({
                name: sp.name, aliases: [],
                score: sp.strongCount > 0 || sp.count >= 2 ? 3 : 2,
                count: 1, firstMessageId: 0,
                preview: sp.snippet, snippets: [sp.snippet], sources: ['greeting'],
              });
            }
            if (!texts.length && !notes.length) infos.push('开场白里没有可扫描的文本');
          } catch (e) {
            logWarn('读取开场白失败（可能没打开角色卡）', e);
            notes.push('开场白读取失败');
          }
        }

        /* 来源三：聊天记录（游玩过程中登场的 NPC） */
        if (tgChat.input.checked) {
          try {
            const fnLast = G('getLastMessageId');
            const fnMsgs = G('getChatMessages');
            if (!fnLast || !fnMsgs) {
              const missing = [!fnLast && 'getLastMessageId', !fnMsgs && 'getChatMessages']
                .filter(Boolean).join('、');
              logWarn(`聊天记录接口缺失（${missing}），聊天记录未扫描`);
              notes.push(`聊天记录接口不可用（${missing} 缺失）`);
            } else {
              const last = normalizeMessageId(await callWithTimeout(fnLast, [], 30000, 'getLastMessageId'));
              if (Number.isFinite(last) && last >= 0) {
                const msgsRaw = await callWithTimeout(fnMsgs, [`0-${last}`, { hide_state: 'all', include_swipes: false }], 30000, 'getChatMessages');
                const list = normalizeChatMessages(msgsRaw);
                if (!list) { notes.push('聊天记录返回形态异常，未扫描'); }
                else {
                  chatCount = list.length;
                  // 按累计字节分块（约 256KB/块）并让出主线程；词典在 scan 内建自动机，
                  // 分块间靠合并去重汇总，rawCandidates 总量封顶明示
                  let i = 0;
                  while (i < list.length) {
                    if (stale()) return;
                    let bytes = 0;
                    let j = i;
                    while (j < list.length && (j === i || bytes < 262144)) {
                      bytes += String(list[j] && list[j].message || '').length;
                      j++;
                    }
                    if (list.length > 400) hint.textContent = `正在扫描聊天记录 ${j}/${list.length}…`;
                    for (const c of scanChatForNpcs(list.slice(i, j), { dictionary, preparedDictionary: prepareDictionary(dictionary.map((d) => d.name)) })) {
                      if (rawCandidates.length < 5000) rawCandidates.push({ ...c, sources: ['chat'] });
                    }
                    i = j;
                    if (i < list.length) await new Promise((r) => setTimeout(r, 0));
                  }
                  if (rawCandidates.length >= 5000) infos.push('候选过多，已截断到 5000 个原始候选');
                }
              } else {
                infos.push('当前聊天还没有楼层');
              }
            }
          } catch (e) {
            logWarn('扫描聊天记录失败', e);
            notes.push('聊天记录扫描失败');
          }
        }

        if (stale()) return;
        const otherStore = state.pool === 'card' ? globalStore : cardStore;
        const merged = mergeNpcCandidates(rawCandidates, {
          excludeNames,
          existingTitles: [
            ...store.entries.map((x) => x.title),
            ...(otherStore ? otherStore.entries.map((x) => x.title) : []),
          ],
        });
        candidates = merged.candidates;
        checked.clear();
        // 世界书里已停用的条目不自动勾选（仍可手动勾）
        for (const c of candidates) if (c.score >= 4 && c.enabled !== false) checked.add(c.name);

        hint.textContent = (notes.length
          ? `扫描完成（部分来源失败）：已扫描 ${wbCount} 本世界书、${chatCount} 条聊天记录，找到 ${candidates.length} 个 NPC 候选`
          : `已成功扫描 ${wbCount} 本世界书、${chatCount} 条聊天记录，找到 ${candidates.length} 个 NPC 候选`)
          + (merged.excludedCount ? `（另有 ${merged.excludedCount} 个已在池里或为主角色/人设，已跳过）` : '')
          + (merged.truncatedCount ? `（候选过多，已截断 ${merged.truncatedCount} 个）` : '')
          + (infos.length ? `；${infos.join('；')}` : '')
          + (notes.length ? `；${notes.join('；')}` : '');
        log(`NPC 列表扫描完成：候选 ${candidates.length} 个，跳过 ${merged.excludedCount} 个`);
        setLoading(false);
        renderCandidates();
      };

      const runLoad = () => {
        load().catch((e) => {
          logWarn('NPC 列表扫描失败', e);
          if (paneSeq !== dialogSeq || disposed) return;
          setLoading(false);
          hint.textContent = 'NPC 列表扫描失败，详情见日志，可点「重新扫描」再试。';
        });
      };
      for (const tg of [tgWorldbook, tgGreeting, tgChat, tgGlobal]) {
        tg.input.addEventListener('change', () => { candidates = []; checked.clear(); listBox.textContent = ''; runLoad(); });
      }
      rescanBtn.addEventListener('click', () => runLoad());

      /* ---- AI 辅助提取（全局单飞、generation_id 可停、120 秒超时、结果代际校验） ---- */
      const runAiExtract = async () => {
        if (aiExtractState.running) {
          toast('AI 提取正在进行中，请稍候', 'warning');
          return;
        }
        const fnRaw = G('generateRaw');
        const fnGen = G('generate');
        if (!fnRaw && !fnGen) {
          toast('当前酒馆助手没有生成接口，无法 AI 提取', 'warning');
          return;
        }
        const mySeq = ++aiExtractState.seq;
        const generationId = `rpt-${TOKEN}-${mySeq}`;
        aiExtractState.running = true;
        aiExtractState.generationId = generationId;
        const stale = () => mySeq !== aiExtractState.seq || paneSeq !== dialogSeq || disposed;
        setLoading(true);
        hint.textContent = '正在用当前模型提取 NPC（静默生成，不占发送按钮；总时限 120 秒，含读取文本与降级重试）…';
        const aiNotes = [];   // 部分来源缺失，完成后如实附在 hint 上
        let fallbackUsed = false;
        // 总预算封顶：数据读取 + 生成 + 降级重试共用 120 秒，不叠加第二个完整超时。
        // 单调时钟计时，墙钟回拨不延长/缩短总时限
        const deadline = monoNow() + 120000;
        const remaining = () => Math.max(0, deadline - monoNow());
        const readWithBudget = (fn, args, label) => {
          if (remaining() <= 0) {
            const err = new Error('AI 提取超时（总时限 120 秒，含读取阶段）');
            err.isTimeout = true;
            return Promise.reject(err);
          }
          return callWithTimeout(fn, args, remaining(), label);
        };
        try {
          // 开场白优先聊天第 0 楼当前页，取不到再用 first_messages[0]。
          // hide_state 与近期聊天统一为 unhidden：隐藏楼层不发给模型
          let greetingText = '';
          let floor0HiddenOrMissing = false;
          try {
            const fnMsgs = G('getChatMessages');
            if (!fnMsgs) {
              logWarn('AI 提取：getChatMessages 接口缺失，开场白改用角色卡');
              aiNotes.push('聊天第 0 楼接口不可用');
            } else {
              const floor0 = normalizeChatMessages(await readWithBudget(fnMsgs, [0, { hide_state: 'unhidden', include_swipes: false }], 'getChatMessages'));
              const first = floor0 ? floor0[0] : null;
              if (first && first.message) greetingText = String(first.message);
              else floor0HiddenOrMissing = true;   // 第 0 楼隐藏/不存在：不回退 first_messages 发送
            }
          } catch (e) {
            if (e && e.isTimeout) throw e;
            logWarn('AI 提取读取聊天第 0 楼失败', e);
            aiNotes.push('聊天第 0 楼读取失败');
          }
          if (!greetingText && !floor0HiddenOrMissing) {
            try {
              const fnChar = G('getCharacter');
              if (!fnChar) {
                logWarn('AI 提取：getCharacter 接口缺失，开场白跳过');
                aiNotes.push('开场白接口不可用');
              } else {
                const ch = await readWithBudget(fnChar, ['current'], 'getCharacter');
                const greetings = ch && Array.isArray(ch.first_messages) ? ch.first_messages : [];
                if (greetings.length) greetingText = String(greetings[0] || '');
              }
            } catch (e) {
              if (e && e.isTimeout) throw e;
              logWarn('AI 提取读取开场白失败，跳过这部分', e);
              aiNotes.push('开场白读取失败');
            }
          }
          if (stale()) return;
          let recentLines = [];
          try {
            const fnLast = G('getLastMessageId');
            const fnMsgs = G('getChatMessages');
            if (!fnLast || !fnMsgs) {
              const missing = [!fnLast && 'getLastMessageId', !fnMsgs && 'getChatMessages']
                .filter(Boolean).join('、');
              logWarn(`AI 提取：聊天记录接口缺失（${missing}），跳过这部分`);
              aiNotes.push(`聊天记录接口不可用（${missing} 缺失）`);
            } else {
              const last = normalizeMessageId(await readWithBudget(fnLast, [], 'getLastMessageId'));
              if (Number.isFinite(last) && last >= 0) {
                const from = Math.max(0, last - 29);
                const msgs = normalizeChatMessages(await readWithBudget(fnMsgs,
                  [`${from}-${last}`, { hide_state: 'unhidden', include_swipes: false }], 'getChatMessages'));
                if (!msgs) aiNotes.push('近期聊天返回形态异常');
                recentLines = (msgs || [])
                  .map((m) => `${m && m.name ? m.name : ''}：${sliceSafe(m && m.message ? m.message : '', 300)}`);
              }
            }
          } catch (e) {
            if (e && e.isTimeout) throw e;
            logWarn('AI 提取读取聊天记录失败，跳过这部分', e);
            aiNotes.push('聊天记录读取失败');
          }
          if (stale()) return;

          // 近期聊天从最新楼往回装填 6000 字预算，最新楼层不被整段截断切掉
          const excerpt = buildAiExcerpt(greetingText, recentLines, 6000);
          if (!excerpt.trim()) {
            toast('没有可提取的文本（开场白与聊天记录都读不到）', 'warning');
            hint.textContent = 'AI 提取没有可用文本。'
              + (aiNotes.length ? `（部分来源缺失：${aiNotes.join('；')}）` : '');
            return;
          }
          const excludeText = lastExcludeNames.filter(Boolean).join('、');
          const systemPrompt = '你是一个人名提取工具。从用户给出的角色扮演文本里，提取所有登场人物的名字（NPC 与配角）。'
            + '只返回一个 JSON 字符串数组，例如 ["徐渭","沈砚"]，不要解释、不要代码围栏。'
            + '不要地点、组织、物品名；不要代词与泛称；同一个人只出现一次。'
            + (excludeText ? `以下名字不要返回：${excludeText}。` : '');

          const withTimeout = (promise) => {
            let timer = null;
            const budget = remaining();
            if (budget <= 0) {
              guardThenable(promise, 'AI 生成');
              const err = new Error('AI 提取超时（总时限 120 秒，含读取阶段）');
              err.isTimeout = true;
              return Promise.reject(err);
            }
            const timeout = new Promise((_, reject) => {
              timer = setTimeout(() => {
                try {
                  const stop = G('stopGenerationById') || GScript('stopGenerationById');
                  if (stop && aiExtractState.generationId) {
                    guardThenable(stop(aiExtractState.generationId), 'stopGenerationById');
                  }
                } catch (e) { /* ignore */ }
                const err = new Error('AI 提取超时（总时限 120 秒，含读取阶段）');
                err.isTimeout = true;
                reject(err);
              }, budget);
            });
            return Promise.race([promise, timeout]).then(
              (v) => { clearTimeout(timer); return v; },
              (e) => { clearTimeout(timer); throw e; },
            );
          };
          const callGenerate = (genId) => callApi(fnGen, {
            generation_id: genId,
            user_input: `${systemPrompt}\n\n${excerpt}`,
            should_stream: false,
            should_silence: true,
            max_chat_history: 0,
          });

          let result;
          if (fnRaw) {
            try {
              result = await withTimeout(callApi(fnRaw, {
                generation_id: generationId,
                ordered_prompts: [
                  { role: 'system', content: systemPrompt },
                  { role: 'user', content: excerpt },
                ],
                should_stream: false,
                should_silence: true,
                max_chat_history: 0,
              }));
            } catch (e) {
              if (stale() || !fnGen || (e && e.isTimeout) || remaining() <= 0) throw e;
              fallbackUsed = true;
              logWarn('generateRaw 失败，降级 generate 重试（共用总时限，可能产生第二份费用）', e);
              const fallbackId = `${generationId}-fallback`;
              aiExtractState.generationId = fallbackId;
              result = await withTimeout(callGenerate(fallbackId));
            }
          } else {
            result = await withTimeout(callGenerate(generationId));
          }
          if (stale()) return;
          const text = typeof result === 'string' ? result
            : (result && typeof result.content === 'string' ? result.content : '');
          const names = parseAiNpcNames(text);
          const aiSuffix = (aiNotes.length ? `（部分来源缺失：${aiNotes.join('；')}）` : '')
            + (fallbackUsed ? '（generateRaw 失败后已降级 generate 重试）' : '');
          if (!names.length) {
            toast('AI 没有提取到可用的人名', 'warning');
            hint.textContent = `AI 提取完成，但没有可用人名（返回内容无法解析或为空）。${aiSuffix}`;
            logWarn(`AI 提取返回无法解析（返回长度 ${String(text).length} 字，原文不记日志）`);
            return;
          }
          const aiRaw = names.map((name) => ({
            name, aliases: [], score: 2, count: 0,
            preview: 'AI 辅助提取', snippets: [], sources: ['ai'],
          }));
          const otherStore = state.pool === 'card' ? globalStore : cardStore;
          const merged = mergeNpcCandidates([...candidates, ...aiRaw], {
            excludeNames: lastExcludeNames,
            existingTitles: [
              ...store.entries.map((x) => x.title),
              ...(otherStore ? otherStore.entries.map((x) => x.title) : []),
            ],
          });
          if (stale()) return;
          const before = new Set(candidates.map((c) => c.name));
          candidates = merged.candidates;
          const added = candidates.filter((c) => !before.has(c.name)).length;
          hint.textContent = `AI 提取到 ${names.length} 个名字，新并入候选 ${added} 个（带 AI 标签，默认不勾选，请自行确认）。`
            + (merged.truncatedCount ? `（候选过多，已截断 ${merged.truncatedCount} 个）` : '')
            + aiSuffix;
          log(`AI 辅助 NPC 提取完成：返回 ${names.length} 个名字，新并入 ${added} 个`);
          renderCandidates();
        } catch (e) {
          if (stale()) return;
          logError('AI 辅助提取失败', e);
          toast('AI 提取失败：' + (e && e.message ? e.message : e), 'error');
          hint.textContent = 'AI 提取失败（可能是没有可用模型或接口报错），详情见日志。本地扫描结果不受影响。';
        } finally {
          if (mySeq === aiExtractState.seq) {
            aiExtractState.running = false;
            aiExtractState.generationId = '';
          }
          if (!stale()) setLoading(false);
        }
      };

      if (settings.aiNpcExtract) {
        aiBtn = el('button', { class: 'rpt-btn', text: '🤖 AI 辅助提取', type: 'button' });
        aiBtn.addEventListener('click', () => { void runAiExtract(); });
        const aiRow = el('div', { class: 'rpt-row' }, [
          aiBtn,
          el('span', {
            class: 'rpt-hint',
            text: '会把开场白与近期聊天摘录（只取未隐藏楼层）发给当前酒馆模型提取人名，可能产生 API 费用；generateRaw 缺失时直接用 generate（带当前预设），generateRaw 失败时会自动降级 generate 重试，可能产生第二份费用。结果默认不勾选。',
          }),
        ]);
        aiRow.style.flexWrap = 'wrap';
        pane.appendChild(aiRow);
      }

      importBtn = el('button', {
          class: 'rpt-btn rpt-primary', text: '导入所选NPC', type: 'button',
          onclick: (e) => { void runModalBusy(modalToken, async () => {
            if (!checked.size) { toast('还没有选中任何 NPC', 'warning'); return; }
            if (!storeStillValid(state.pool, store)) return;
            e.target.disabled = true;

            const picked = candidates.filter((c) => checked.has(c.name));
            if (store.entries.length + picked.length > LIMITS.poolEntries) {
              toast(`条目池将超过上限 ${LIMITS.poolEntries} 条，请先精简`, 'warning');
              e.target.disabled = false;
              return;
            }
            const res = await mutateStore(state.pool, (live) => {
              const allocateTitle = createTitleAllocator(live.entries.map((x) => x.title));
              for (const c of picked) {
                const title = allocateTitle(c.name);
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
                  addImportedWorldbookEntry(live, w.worldbook, w.entryName);
                }
              }
            });

            if (res.ok) {
              renderAll();
              setStatus(`已导入 ${picked.length} 个 NPC`);
              toast(`已导入 ${picked.length} 个 NPC`, 'success');
            }
            e.target.disabled = false;
            if (res.ok) closeModal(modalToken);
          }); },
        });
      const actions = el('div', { class: 'rpt-actions' }, [
        el('button', { class: 'rpt-btn', text: '取消', type: 'button', onclick: () => requestCloseModal(modalToken) }),
        importBtn,
      ]);

      pane.appendChild(el('div', { class: 'rpt-field' }, [filterInput]));
      const filterRow = el('div', { class: 'rpt-row' }, [
        el('div', { class: 'rpt-hint', text: '世界书自带的与游玩中登场的 NPC 都会列出（识别行首及句号/闭引号/分号后的台词标签，开场白含备选页），勾选后生成条目，注入内容自动填成「名字：“|”」。' }),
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
        id: 'rpt-paste-names',
        class: 'rpt-textarea',
        placeholder: '一行一个名字，例如：\n徐渭\n沈砚\n柳娘',
      });
      pasteArea = area;
      area.style.minHeight = '180px';

      pane.appendChild(el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-paste-names', text: '名字列表' }),
        area,
        el('div', { class: 'rpt-hint', text: '每行生成一个条目（也支持 tab/逗号/分号分隔，行首编号会自动剥掉，重名自动去重），注入内容自动填成「名字：“|”」，生成后可以逐个改。' }),
      ]));

      const stats = el('div', { class: 'rpt-hint' });
      let refreshTimer = null;
      const refresh = () => {
        // 先查长度再解析：超大粘贴不逐字编码/拆分
        if (area.value.length > 2000000) {
          stats.textContent = '粘贴内容太长，请分批粘贴';
          return;
        }
        const parsed = parsePasteNames(area.value);
        const n = parsed.names.length;
        stats.textContent = n > LIMITS.pasteNames
          ? `名字太多：${n} 个，单次最多 ${LIMITS.pasteNames} 个，请分批粘贴`
          : (n ? `将生成 ${n} 个条目${parsed.duplicates ? `（重名去重 ${parsed.duplicates} 个）` : ''}` : '');
      };
      area.addEventListener('input', () => {
        clearLater(refreshTimer);
        refreshTimer = later(refresh, 150);   // 防抖：只在停顿后数名字
      });
      pane.appendChild(stats);

      const doImport = async () => {
        if (area.value.length > 2000000) { toast('粘贴内容太长，请分批粘贴', 'warning'); return false; }
        const parsedPaste = parsePasteNames(area.value);
        const allNames = parsedPaste.names;
        if (!allNames.length) { toast('请先粘贴名字', 'warning'); return false; }
        if (allNames.length > LIMITS.pasteNames) {
          logWarn(`批量粘贴被拒绝：${allNames.length} 个名字超过单次上限`);
          toast(`名字太多：${allNames.length} 个，单次最多 ${LIMITS.pasteNames} 个，请分批粘贴`, 'warning');
          return false;
        }
        // 超长名字逐条拒绝并报数，其余继续导入（与 JSON 导入同一口径）
        const names = allNames.filter((name) => !entryOversized({ title: name, content: defaultContent(name) }));
        const dropped = allNames.length - names.length;
        if (dropped) logWarn(`批量粘贴拒绝 ${dropped} 个超长名字（标题上限 ${LIMITS.entryTitle} 字）`);
        if (!names.length) {
          toast(`名字都太长：标题最多 ${LIMITS.entryTitle} 字，已拒绝 ${dropped} 个`, 'warning');
          return false;
        }
        if (!storeStillValid(state.pool, store)) return false;
        if (store.entries.length + names.length > LIMITS.poolEntries) {
          toast(`条目池将超过上限 ${LIMITS.poolEntries} 条，请先精简或分批`, 'warning');
          return false;
        }

        let added = 0;
        const res = await mutateStore(state.pool, (live) => {
          const allocateTitle = createTitleAllocator(live.entries.map((x) => x.title));
          for (const name of names) {
            const title = allocateTitle(name);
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
          const dropText = (dropped ? `，拒绝超长 ${dropped} 个` : '')
            + (parsedPaste.duplicates ? `，重名去重 ${parsedPaste.duplicates} 个` : '');
          setStatus(`已导入 ${added} 个条目${dropText}`);
          toast(`已导入 ${added} 个条目${dropText}`, 'success');
        }
        return res.ok;
      };

      const actions = el('div', { class: 'rpt-actions' }, [
        el('button', { class: 'rpt-btn', text: '取消', type: 'button', onclick: () => requestCloseModal(modalToken) }),
        el('button', {
          class: 'rpt-btn rpt-primary', text: '导入', type: 'button',
          onclick: (e) => {
            void runModalBusy(modalToken, async () => {
              e.target.disabled = true;
              const ok = await doImport();
              e.target.disabled = false;
              if (ok) closeModal(modalToken);
            });
          },
        }),
      ]);
      pane.appendChild(actions);
    };

    /* ---- 世界书扫描 ---- */
    buildWorldbookPane = () => {
      const paneSeq = dialogSeq;
      let wbLoadSeq = 0;
      const hint = el('div', { class: 'rpt-hint', text: '正在读取世界书…' });
      pane.appendChild(hint);

      const status = el('div', { class: 'rpt-hint' });
      const filterInput = el('input', { class: 'rpt-input', type: 'text', placeholder: '🔍 过滤条目名或内容…', 'aria-label': '过滤世界书条目' });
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
      // 勾选按 worldbook+name 复合键记：不同世界书同名条目各记各的，重载不串
      const checked = new Set();
      const checkKey = (c) => `${c.worldbook}\u0000${c.name}`;

      const renderCandidates = () => {
        listBox.textContent = '';
        const k = searchKey(String(filterInput.value || '').trim());
        const shown = candidates.filter((c) => {
          if (!k) return true;
          return searchKey(c.name).includes(k) || searchKey(c.preview).includes(k);
        });

        if (!shown.length) {
          listBox.appendChild(el('div', { class: 'rpt-hint', text: candidates.length ? '没有匹配的条目。' : '没有可导入的新条目。' }));
        }

        const frag = doc.createDocumentFragment();
        for (const c of shown) {
          const cb = el('input', { type: 'checkbox', 'aria-label': `选择世界书条目：${c.name}` });
          cb.checked = checked.has(checkKey(c));
          cb.addEventListener('change', () => {
            if (cb.checked) checked.add(checkKey(c));
            else checked.delete(checkKey(c));
            updateStatus();
          });
          const item = el('label', { class: 'rpt-check-item' }, [
            cb,
            el('div', { class: 'rpt-check-main' }, [
              el('div', { class: 'rpt-check-name', dir: 'auto', text: c.name }),
              c.preview ? el('div', { class: 'rpt-check-preview', dir: 'auto', title: c.preview, text: c.preview }) : null,
            ]),
          ]);
          frag.appendChild(item);
        }
        listBox.appendChild(frag);
        updateStatus();
      };

      const updateStatus = () => {
        status.textContent = `候选 ${candidates.length} 条，已选 ${checked.size} 条`;
      };

      let filterTimer = null;
      filterInput.addEventListener('input', (e) => {
        if (e.isComposing) return;
        clearLater(filterTimer);
        filterTimer = later(renderCandidates, 120);
      });
      filterInput.addEventListener('compositionend', () => {
        clearLater(filterTimer);
        filterTimer = later(renderCandidates, 120);
      });

      toolbar.addEventListener('click', (e) => {
        const btn = e.target.closest('.rpt-btn');
        if (!btn) return;
        const kw = searchKey(String(filterInput.value || '').trim());
        const visible = candidates.filter((c) => !kw || searchKey(c.name).includes(kw) || searchKey(c.preview).includes(kw));
        if (btn.textContent === '全选') visible.forEach((c) => checked.add(checkKey(c)));
        else if (btn.textContent === '全不选') visible.forEach((c) => checked.delete(checkKey(c)));
        else visible.forEach((c) => {
          if (checked.has(checkKey(c))) checked.delete(checkKey(c));
          else checked.add(checkKey(c));
        });
        renderCandidates();
      });

      const load = async () => {
        const mySeq = ++wbLoadSeq;
        const stale = () => mySeq !== wbLoadSeq || paneSeq !== dialogSeq || disposed;
        const fnGet = G('getWorldbook');
        if (!fnGet) {
          logWarn('getWorldbook 接口缺失，无法读取世界书');
          hint.textContent = '世界书接口不可用（getWorldbook 缺失），无法读取世界书。';
          return;
        }

        const notes = [];
        const uniq = await collectWorldbookNames({
          includeGlobal: includeGlobalLabel.querySelector('input').checked,
          stale,
        }, notes);
        if (stale()) return;
        if (!uniq.length) {
          hint.textContent = (notes.length
            ? '扫描完成（部分来源失败）：没有读到世界书。可以切到「批量粘贴」手动输入名字。'
            : '没有找到绑定的世界书。可以切到「批量粘贴」手动输入名字。')
            + (notes.length ? `（${notes.join('；')}）` : '');
          return;
        }

        // "已导入过"以池里真实存在的条目为准，而不是只看 importedWorldbookEntries 那份记录：
        // 池里已有对应条目时不再列出，删掉该条目后会重新出现。
        const imported = Object.create(null);
        for (const e of store.entries) {
          const src = e.source;
          if (src && src.type === 'worldbook' && src.worldbook && src.entryName) {
            if (!Array.isArray(imported[src.worldbook])) imported[src.worldbook] = [];
            imported[src.worldbook].push(src.entryName);
          }
        }

        const collected = [];
        let okBooks = 0;
        for (const wbName of uniq) {
          if (stale()) return;
          try {
            const entriesRaw = await callWithTimeout(fnGet, [wbName], 30000, 'getWorldbook');
            const list = normalizeWorldbookEntries(entriesRaw);
            if (!list) { notes.push(`世界书「${wbName}」返回形态异常，已跳过`); continue; }
            okBooks++;
            const cands = worldbookCandidates(list, imported[wbName] || [], '');
            for (const c of cands) {
              collected.push({ ...c, worldbook: wbName });
              if (collected.length >= 2000) break;   // 收集达上限即停
            }
            if (collected.length >= 2000) { notes.push('候选过多，已截断收集'); break; }
          } catch (e) {
            logWarn(`读取世界书「${wbName}」失败`, e);
            notes.push(`世界书「${wbName}」读取失败`);
          }
        }

        if (stale()) return;
        const truncated = Math.max(0, collected.length - 500);
        candidates = collected.slice(0, 500);
        hint.textContent = (notes.length
          ? `扫描完成（部分来源失败）：已扫描 ${okBooks}/${uniq.length} 本世界书：${uniq.join('、')}`
          : `已成功扫描 ${okBooks}/${uniq.length} 本世界书：${uniq.join('、')}`)
          + (truncated ? `；候选太多，只列前 500 个（截断 ${truncated} 个）` : '')
          + (notes.length ? `；${notes.join('；')}` : '');
        renderCandidates();
      };

      includeGlobalLabel.querySelector('input').addEventListener('change', () => {
        candidates = [];
        checked.clear();
        listBox.textContent = '';
        load().catch((e) => { logWarn('世界书列表读取失败', e); hint.textContent = '世界书读取失败，详情见日志。'; });
      });

      const actions = el('div', { class: 'rpt-actions' }, [
        el('button', { class: 'rpt-btn', text: '取消', type: 'button', onclick: () => requestCloseModal(modalToken) }),
        el('button', {
          class: 'rpt-btn rpt-primary', text: '导入所选', type: 'button',
          onclick: (e) => { void runModalBusy(modalToken, async () => {
            if (!checked.size) { toast('还没有选中任何条目', 'warning'); return; }
            if (!storeStillValid(state.pool, store)) return;
            e.target.disabled = true;

            const allPicked = candidates.filter((c) => checked.has(checkKey(c)));
            const picked = allPicked.filter((c) => !entryOversized(
              { title: c.name, content: defaultContent(c.name) },
            ));
            const dropped = allPicked.length - picked.length;
            if (dropped) logWarn(`世界书导入拒绝 ${dropped} 条超长条目（标题上限 ${LIMITS.entryTitle} 字）`);
            if (!picked.length) {
              e.target.disabled = false;
              toast(`所选条目都太长：标题最多 ${LIMITS.entryTitle} 字，已拒绝 ${dropped} 条`, 'warning');
              return;
            }
            if (store.entries.length + picked.length > LIMITS.poolEntries) {
              e.target.disabled = false;
              toast(`条目池将超过上限 ${LIMITS.poolEntries} 条，请先精简`, 'warning');
              return;
            }
            const res = await mutateStore(state.pool, (live) => {
              const allocateTitle = createTitleAllocator(live.entries.map((x) => x.title));
              for (const c of picked) {
                const title = allocateTitle(c.name);
                live.entries.push(normalizeEntry({
                  title,
                  desc: '',
                  content: defaultContent(c.name),
                  group: '世界书',
                  source: { type: 'worldbook', worldbook: c.worldbook, entryName: c.name },
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                }));
                addImportedWorldbookEntry(live, c.worldbook, c.name);
              }
            });

            if (res.ok) {
              renderAll();
              const dropText = dropped ? `，拒绝超长 ${dropped} 条` : '';
              setStatus(`已从世界书导入 ${picked.length} 个条目${dropText}`);
              toast(`已导入 ${picked.length} 个条目${dropText}`, 'success');
            }
            e.target.disabled = false;
            if (res.ok) closeModal(modalToken);
          }); },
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
      load().catch((e) => { logWarn('世界书列表读取失败', e); hint.textContent = '世界书读取失败，详情见日志。'; });
    };

    showModal({
      title: `批量导入到「${poolName(state.pool)}`,
      contentEl: body,
      buttons: [],
      wide: true,
      stack: true,
      confirmClose: () => {
        if (pasteArea && pasteArea.value.trim()) return '批量粘贴里还有未导入的名字，关闭会丢弃。';
        try {
          const checkedBoxes = body.querySelectorAll('.rpt-check-list input[type="checkbox"]:checked');
          if (checkedBoxes && checkedBoxes.length) return '已勾选的条目还没有导入，关闭会丢弃勾选。';
        } catch (e) { /* 假 DOM 不支持该选择器时跳过 */ }
        return '';
      },
      onClose: () => {
        dialogSeq++;
        cancelAiExtract('弹窗关闭');
      },
    });
    modalToken = state.openModalToken;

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

    const existingTitles = new Set(target.entries.map((x) => compareKey(x.title)));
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
        const exists = existingTitles.has(compareKey(item.title));
        const cb = el('input', { type: 'checkbox', 'aria-label': `选择预设：${item.title}` });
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
      const total = LIBRARY.filter((i) => !existingTitles.has(compareKey(i.title))).length;
      status.textContent = `可添加 ${total} 项，已选 ${checked.size} 项`;
    };

    const toolbar = el('div', { class: 'rpt-row' }, [
      el('button', {
        class: 'rpt-btn', text: '全选', type: 'button',
        onclick: () => {
          for (const i of LIBRARY) if (!existingTitles.has(compareKey(i.title))) checked.add(i.title);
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
      stack: true,
      confirmClose: () => (checked.size ? '已勾选的预设还没有加入，关闭会丢弃勾选。' : ''),
      buttons: [
        { text: '取消' },
        {
          text: '加入通用池',
          primary: true,
          onClick: async () => {
            if (!checked.size) { toast('还没有勾选任何项', 'warning'); return false; }
            if (!storeStillValid('global', target)) return false;
            const picked = LIBRARY.filter((i) => checked.has(i.title));
            if (target.entries.length + picked.length > LIMITS.poolEntries) {
              toast(`通用池将超过上限 ${LIMITS.poolEntries} 条，请先精简`, 'warning');
              return false;
            }
            const res = await mutateStore('global', (live) => {
              const allocateTitle = createTitleAllocator(live.entries.map((x) => x.title));
              for (const item of picked) {
                const title = allocateTitle(item.title);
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
  // 备份到酒馆存档的 users/files/。接口不存在时整体降级。
  // 无卡时备份必须先读旧备份合并本卡部分，读不到就跳过，绝不写 card:null 覆盖。

  const BACKUP_FILENAME = 'penguin-cue-card-backup.json';
  const BACKUP_PRERESTORE_FILENAME = 'penguin-cue-card-backup-prerestore.json';
  let backupTimer = null;
  let backupInFlight = false;
  let backupInFlightPromise = null;
  let backupPending = false;
  let backupPendingManual = false;
  let backupSuppressed = false;
  let backupGeneration = 0;
  let restoreInFlight = false;
  let prerestoreProtected = false;   // 上次恢复未成功完成：prerestore 原文件不得被重试覆盖
  let countBackupTimer = null;      // 注入计数备份节流（60 秒合并）
  let lastBackupWarning = '';       // 删旧备份失败等留痕，设置页备份状态行显示
  let backupMissingWarned = false;  // 缺文件接口只警告一次，免得每次变更刷日志
  const prerestoreRetryFiles = [];  // 本会话另存的时间戳 prerestore 文件名
  let settingsFormRefresh = null;   // 设置弹窗打开时登记，恢复成功后刷新表单

  /** 备份三入口统一特性检测：缺哪个接口明示哪个 */
  function missingBackupApis() {
    const missing = [];
    if (!G('uploadTavernFile')) missing.push('uploadTavernFile');
    if (!G('getTavernFile')) missing.push('getTavernFile');
    if (!G('deleteTavernFile')) missing.push('deleteTavernFile');
    return missing;
  }
  const backupAvailable = () => missingBackupApis().length === 0;

  function currentBackupPayload(preserved) {
    const keep = preserved || null;
    return buildBackupPayload({
      scriptVersion: SCRIPT_VERSION,
      cardName: cardStore ? getCurrentCardName() : (keep ? keep.cardName : ''),
      globalEntries: globalStore ? globalStore.entries : [],
      cardEntries: cardStore ? cardStore.entries : (keep ? keep.card : null),
      globalImported: globalStore ? globalStore.importedWorldbookEntries : {},
      cardImported: cardStore
        ? cardStore.importedWorldbookEntries
        : (keep && keep.importedWorldbookEntries ? keep.importedWorldbookEntries.card : {}),
      settings: Object.assign({}, settings),
    });
  }

  /** 读一份备份文件并解析；失败抛错（调用方决定跳过/中止） */
  /**
   * 删除酒馆 files 里的备份文件。deleteTavernFile 实机口径（2026-12-19
   * 本地酒馆实测）：酒馆助手 4.13.0 把路径拼成 /users/files/<文件名>，
   * 而酒馆存档目录是 user/files（单数），裸文件名被服务端以
   * Invalid path 拒绝。先按文档传裸文件名（上游修好后走这条），
   * 被拒再传 ../../user/files/<文件名>——拼到 /users/files/ 或
   * /user/files/ 后面归一化都落回 user/files/，两种上游实现都通。
   * 调用方已校验 isOwnBackupFileName，这里只接受裸文件名。
   */
  async function deleteBackupFile(bareName) {
    const fnDelete = G('deleteTavernFile');
    if (!fnDelete) throw new Error('deleteTavernFile 接口缺失');
    try {
      return await callWithTimeout(fnDelete, [bareName], 30000, 'deleteTavernFile');
    } catch (e) {
      return callWithTimeout(fnDelete, [`../../user/files/${bareName}`], 30000, 'deleteTavernFile');
    }
  }

  async function readBackupFile(filename) {
    const fnGet = G('getTavernFile');
    if (!fnGet) throw new Error('getTavernFile 接口不可用');
    const path = backupFilePath(filename);
    if (!path) throw new Error('备份文件名不合法');
    const response = await callWithTimeout(fnGet, [path], 30000, 'getTavernFile');
    if (response && response.ok === false) {
      const err = new Error(`读取备份文件失败（HTTP ${response.status || '?'}）`);
      err.status = response.status;
      throw err;
    }
    // 兼容异型返回：Response / 字符串 / 对象 / {data: 字符串|对象}
    let data = null;
    const parseText = (text) => {
      const t = String(text == null ? '' : text);
      if (t.length > LIMITS.importFileBytes) throw new Error('备份文件太大，已拒绝读取');
      return JSON.parse(t);
    };
    if (typeof response === 'string') data = parseText(response);
    else if (response && typeof response.json === 'function') data = await response.json();
    else if (response && typeof response.text === 'function') data = parseText(await response.text());
    else if (response && typeof response === 'object' && 'data' in response) {
      data = typeof response.data === 'string' ? parseText(response.data) : response.data;
    } else if (response && typeof response === 'object') data = response;
    const parsed = parseBackupPayload(data);
    if (!parsed) throw new Error('备份文件内容无法识别');
    return parsed;
  }

  /**
   * 生成备份 payload：无卡时先读现有备份合并其本卡部分。
   * 旧备份不存在（404）时可以新建；其它读失败/解析失败返回 null 跳过，
   * 避免把可能存在的旧本卡部分覆盖掉。prerestore 同理。
   */
  async function buildBackupPayloadPreservingCard(existingFilename) {
    if (cardStore) return currentBackupPayload();
    try {
      const existing = await readBackupFile(existingFilename);
      log('无角色卡备份：已合并旧备份的本卡部分');
      return currentBackupPayload(existing);
    } catch (e) {
      if (e && (e.status === 404 || e.status === '404'
        || /404|not found|no such file|ENOENT|不存在|找不到文件/i.test(String(e.message || '')))) {
        log('无角色卡备份：旧备份不存在，新建备份');
        return currentBackupPayload(null);
      }
      logWarn('无角色卡且读不到旧备份，已跳过本次备份以免覆盖旧备份的本卡部分', e);
      return null;
    }
  }

  /** 等未提交 mutate/保存清空（有上限）；超时返回 false，调用方跳过/中止不堵死 */
  async function waitPendingWrites(ms) {
    const deadline = monoNow() + ms;
    while ((mutatePendingCount > 0 || savePendingCount > 0) && !disposed) {
      if (monoNow() >= deadline) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
    return !disposed;
  }

  /** 条目/设置变更后防抖安排一次自动备份 */
  function scheduleAutoBackup() {
    if (disposed || !isActiveInstance()) return;
    if (!settings.autoBackup || backupSuppressed) {
      clearLater(backupTimer);
      backupTimer = null;
      return;
    }
    const missing = missingBackupApis();
    if (missing.length) {
      clearLater(backupTimer);
      backupTimer = null;
      if (!backupMissingWarned) {
        backupMissingWarned = true;
        logWarn(`自动备份不可用：缺 ${missing.join('、')} 接口（需酒馆助手 4.12+），开关保持原设置，接口可用后按此生效`);
      }
      return;
    }
    backupMissingWarned = false;
    clearLater(backupTimer);
    backupTimer = later(() => { backupTimer = null; void doBackup({ silent: true }); }, 1500);
  }

  /** 注入计数备份节流：60 秒内多次注入只合并成一次全量备份 */
  function scheduleCountBackup() {
    if (disposed || countBackupTimer) return;
    countBackupTimer = later(() => {
      countBackupTimer = null;
      scheduleAutoBackup();
    }, 60000);
  }

  /** 页面隐藏时把待发备份立即发出（完成率不保证，尽力而为） */
  function flushPendingBackup() {
    if (disposed || backupSuppressed) return;
    if (!backupTimer && !countBackupTimer && !backupPending) return;
    clearLater(backupTimer);
    backupTimer = null;
    clearLater(countBackupTimer);
    countBackupTimer = null;
    backupPending = false;
    void doBackup({ silent: true });
  }

  /**
   * 执行一次备份。手动备份 pending 不受自动开关影响；
   * 恢复进行中手动备份排队到恢复后，自动备份直接抑制。
   */
  function doBackup(opts = {}) {
    const silent = !!opts.silent;
    if (disposed || !isActiveInstance()) return Promise.resolve(false);
    if (silent && (!settings.autoBackup || backupSuppressed)) return Promise.resolve(false);
    if (backupSuppressed && !silent) {
      backupPendingManual = true;
      toast('恢复进行中，备份已排队，恢复完成后自动执行');
      return Promise.resolve(false);
    }
    const missingApis = missingBackupApis();
    if (missingApis.length) {
      logWarn(`备份不可用：缺 ${missingApis.join('、')} 接口（需酒馆助手 4.12+）`);
      if (!silent) toast(`备份需要酒馆助手 4.12+ 的文件接口（缺 ${missingApis.join('、')}）`, 'warning');
      return Promise.resolve(false);
    }
    backupMissingWarned = false;
    // 通用池读失败/getter 缺失时内存里是空池+默认设置，备份会覆盖好备份，必须跳过
    if (dataReadFailed.global || !G('getVariables')) {
      logWarn('通用池读取失败或 getVariables 缺失，已跳过备份以免用空数据覆盖旧备份');
      setStatus('备份已跳过：通用池读取失败');
      if (!silent) toast('通用池读取失败，已跳过备份以免覆盖旧备份，请刷新页面后再试', 'warning');
      return Promise.resolve(false);
    }
    if (dataReadFailed.card && cardStore) {
      logWarn('本卡池读取失败，已跳过备份以免覆盖旧备份的本卡部分');
      setStatus('备份已跳过：本卡池读取失败');
      if (!silent) toast('本卡池读取失败，已跳过备份以免覆盖旧备份，请刷新页面后再试', 'warning');
      return Promise.resolve(false);
    }
    if (backupInFlight) {
      if (silent) backupPending = true;
      else {
        backupPendingManual = true;
        toast('备份正在进行中，已排队，完成后自动再备一次');
      }
      return Promise.resolve(false);
    }
    backupInFlight = true;
    const generation = backupGeneration;
    const run = (async () => {
      try {
        // 备份等未提交改动落盘，不引用 live 未提交状态
        if (!(await waitPendingWrites(15000))) {
          logWarn('备份等待保存超时，已跳过本次备份');
          if (!silent) toast('保存仍在进行，备份已跳过，请稍候再试', 'warning');
          return false;
        }
        const payload = await buildBackupPayloadPreservingCard(
          settings.backupFileName || BACKUP_FILENAME,
        );
        if (!payload) {
          if (!silent) toast('没有打开角色卡且读不到旧备份，已跳过备份以免覆盖旧备份', 'warning');
          return false;
        }
        if (disposed || generation !== backupGeneration) {
          logWarn('备份已被恢复/卸载作废，未上传');
          return false;
        }
        if (!isActiveInstance()) { logWarn('实例已卸载/被接管，备份未上传'); return false; }
        const payloadText = JSON.stringify(payload);
        if (payloadText.length > 5 * 1024 * 1024) {
          logWarn(`备份体积较大（约 ${(payloadText.length / 1048576).toFixed(1)}MB），建议精简条目`);
          setStatus('备份体积较大，建议精简条目');
        }
        const base64 = utf8ToBase64(payloadText);
        const actual = await callWithTimeout(G('uploadTavernFile'), [BACKUP_FILENAME, base64], 30000, 'uploadTavernFile');
        // 实机返回 /user/files/<文件名> 路径，剥成裸文件名再校验；
        // 非字符串/非法文件名仍一律按失败处理：不删旧文件、不更新 lastBackupAt
        const actualName = normalizeBackupFileName(actual);
        if (!actualName || !isOwnBackupFileName(actualName)) {
          logError(`uploadTavernFile 返回值不合法（${actual && typeof actual === 'object' ? JSON.stringify(actual) : String(actual)}），按备份失败处理，未删旧文件`);
          if (!silent) toast('备份失败：服务器未返回合法文件名，旧备份保留', 'error');
          return false;
        }
        if (disposed || generation !== backupGeneration) {
          logWarn('备份上传完成时恢复已开始，旧上传不更新设置、不删文件');
          return false;
        }
        const previous = settings.backupFileName;
        const previousAt = settings.lastBackupAt;
        settings.backupFileName = actualName;
        settings.lastBackupAt = Date.now();
        // 新文件名先持久化，成功后才删旧文件
        const persisted = await saveStore('global');
        if (!persisted) {
          settings.backupFileName = previous;
          settings.lastBackupAt = previousAt;
          logWarn('备份文件名落盘失败，保留旧备份文件不删');
          if (!silent) toast('备份文件已上传，但文件名保存失败', 'warning');
          return false;
        }
        lastBackupWarning = '';
        if (previous && previous !== actualName && isOwnBackupFileName(previous)) {
          try {
            if (!isOwnBackupFileName(previous)) throw new Error('旧备份文件名不属于本脚本，拒绝删除');
            const delResult = await deleteBackupFile(previous);
            if (isFailureResult(delResult)) throw new Error('deleteTavernFile 返回失败');
          } catch (e) {
            // 删旧失败不能只记日志还报完成：状态栏与设置页留痕
            logWarn('删除旧备份文件失败（不影响新备份）', e);
            lastBackupWarning = `旧备份文件「${previous}」删除失败，users/files/ 里可能多留一份，详情见日志`;
            setStatus(`备份完成，但${lastBackupWarning}`);
            if (!silent) toast(`备份完成，但${lastBackupWarning}`, 'warning');
            return true;
          }
        }
        log(`自动备份完成：${actualName}（通用 ${payload.global.length} 条，本卡 ${payload.card ? payload.card.length : '无卡'} 条）`);
        if (!silent) toast('备份完成', 'success');
        return true;
      } catch (e) {
        logError('自动备份失败', e);
        const quotaHint = /quota|space|too large|413|容量|空间/i.test(String(e && e.message || ''))
          ? '（可能是存档空间不足，建议导出后精简条目再备份）' : '';
        if (!silent) toast('备份失败：' + (e && e.message ? e.message : e) + quotaHint, 'error');
        return false;
      } finally {
        backupInFlight = false;
        backupInFlightPromise = null;
        if (backupPendingManual && !backupSuppressed && !disposed) {
          backupPendingManual = false;
          backupPending = false;
          void doBackup({ silent: false });
        } else if (backupPending) {
          backupPending = false;
          scheduleAutoBackup();
        }
      }
    })();
    backupInFlightPromise = run;
    return run;
  }

  /** 从备份恢复：与备份互斥、防重复点击、双池捕获校验、部分成功如实报告 */
  async function restoreFromBackup() {
    if (restoreInFlight) {
      toast('恢复正在进行中，请稍候', 'warning');
      return;
    }
    const missingApis = missingBackupApis();
    if (missingApis.length) {
      logWarn(`从备份恢复不可用：缺 ${missingApis.join('、')} 接口（需酒馆助手 4.12+）`);
      toast(`从备份恢复需要酒馆助手 4.12+ 的文件接口（缺 ${missingApis.join('、')}）`, 'warning');
      return;
    }
    // 恢复开始前已有待执行自动备份：取消/失败也不能把它丢掉
    const owedBackup = backupPending || !!backupTimer || !!countBackupTimer;
    restoreInFlight = true;
    backupSuppressed = true;
    clearLater(backupTimer);
    backupTimer = null;
    clearLater(countBackupTimer);
    countBackupTimer = null;
    backupPending = false;
    let succeeded = false;
    try {
      // 等在途备份落盘后再读备份（有上限，超时中止并复位标志，不永久堵死）
      if (backupInFlightPromise) {
        const waited = await Promise.race([
          backupInFlightPromise.then(() => true, () => true),
          new Promise((r) => setTimeout(() => r(false), 45000)),
        ]);
        if (!waited) {
          toast('备份仍在进行，恢复已中止，请稍候再试', 'warning');
          return;
        }
      }
      if (disposed) return;
      backupGeneration++;
      succeeded = await restoreFromBackupInner();
    } finally {
      backupSuppressed = false;
      restoreInFlight = false;
      if (backupPendingManual && !disposed) {
        backupPendingManual = false;
        void doBackup({ silent: false });
      } else if (succeeded || owedBackup) {
        scheduleAutoBackup();
      }
    }
  }

  async function restoreFromBackupInner() {
    const captured = {
      global: globalStore,
      card: cardStore,
      cardName: getCurrentCardName(),
    };
    const completed = [];
    const checkStage = (pool) => {
      const live = pool === 'card' ? cardStore : globalStore;
      const cardNameChanged = pool === 'card' && captured.card
        && getCurrentCardName() !== captured.cardName;
      if (live !== captured[pool] || cardNameChanged) {
        const doneText = completed.length ? `已完成：${completed.join('、')}；` : '尚未恢复任何部分；';
        toast(`恢复已中止：聊天或角色卡已切换。${doneText}其余部分未恢复`, 'error');
        logWarn(`恢复中止（${poolName(pool)}池已切换），已完成：${completed.join('、') || '无'}`);
        return false;
      }
      return true;
    };

    let backup;
    try {
      backup = await readBackupFile(settings.backupFileName || BACKUP_FILENAME);
    } catch (e) {
      logError('读取备份失败', e);
      toast('读取备份失败：' + (e && e.message ? e.message : e), 'error');
      return false;
    }

    if (disposed || !isActiveInstance()) return false;
    const when = formatBackedUpAt(backup.backedUpAt) || '未知时间';
    // 超限条目逐条拒绝（与 JSON 导入同一口径），确认框先报数
    const dropOversized = (list) => (Array.isArray(list)
      ? list.filter((e) => !entryOversized(e)) : list);
    const droppedGlobal = backup.global ? backup.global.length - dropOversized(backup.global).length : 0;
    const droppedCard = backup.card ? backup.card.length - dropOversized(backup.card).length : 0;
    backup.global = dropOversized(backup.global);
    backup.card = dropOversized(backup.card);
    const droppedTotal = droppedGlobal + (cardStore ? droppedCard : 0);
    if (droppedTotal) logWarn(`恢复将拒绝 ${droppedTotal} 条超限条目`);
    if (backup.groupTruncatedCount) {
      logWarn(`恢复有 ${backup.groupTruncatedCount} 条分组名超过 30 字，将截断`);
    }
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
      el('br'),
      '本卡部分可能来自更早一次备份（无卡备份时会合并旧备份的本卡部分），请核对条数与卡名。',
      droppedTotal ? `有 ${droppedTotal} 条超过长度上限，恢复时将拒绝导入。` : null,
      backup.groupTruncatedCount
        ? `有 ${backup.groupTruncatedCount} 条分组名超过 30 字，恢复时将截断。` : null,
      '恢复前会把当前数据另存为 prerestore 备份文件。',
    ], { danger: true, okText: '确认恢复', stack: true });
    if (!ok) return false;
    if (disposed) return false;

    try {
      const fnUpload = G('uploadTavernFile');
      if (!fnUpload) throw new Error('uploadTavernFile 接口不可用，无法另存当前数据');
      const prePayload = await buildBackupPayloadPreservingCard(BACKUP_PRERESTORE_FILENAME);
      if (!prePayload) throw new Error('无卡且读不到旧 prerestore 备份');
      // 上次恢复未成功完成时，原 prerestore 是最后的完整数据，重试另存新名不覆盖它
      const preName = prerestoreProtected
        ? `penguin-cue-card-backup-prerestore-${Date.now()}.json`
        : BACKUP_PRERESTORE_FILENAME;
      const preActualRaw = await callWithTimeout(fnUpload,
        [preName, utf8ToBase64(JSON.stringify(prePayload))], 30000, 'uploadTavernFile');
      const preActual = normalizeBackupFileName(preActualRaw);
      if (!preActual || !isOwnBackupFileName(preActual)) {
        throw new Error('uploadTavernFile 未返回合法文件名，另存未确认成功');
      }
      prerestoreProtected = true;
      if (preName !== BACKUP_PRERESTORE_FILENAME
        && !prerestoreRetryFiles.includes(preActual)) {
        prerestoreRetryFiles.push(preActual);
      }
      log(`恢复前已另存当前数据：${preActual}`
        + (preName !== BACKUP_PRERESTORE_FILENAME ? '（保留原 prerestore 不覆盖）' : ''));
      if (preName !== BACKUP_PRERESTORE_FILENAME) {
        toast(`已保留原 prerestore，本次另存为 ${preActual}`, 'warning');
      }
    } catch (e) {
      logError('恢复前另存当前数据失败', e);
      const goOn = await askConfirm('另存当前数据失败', [
        '恢复前另存当前数据失败，继续恢复的话，当前数据将无法找回。',
        el('br'),
        '确定还要继续恢复吗？',
      ], { danger: true, okText: '仍要恢复', stack: true });
      if (!goOn) return false;
    }

    if (backup.global) {
      if (!checkStage('global')) return false;
      const res = await mutateStore('global', (live) => {
        live.entries = dedupeEntryIds(backup.global.map((e) => normalizeEntry(e)));
        if (backup.importedWorldbookEntries && backup.importedWorldbookEntries.global) {
          live.importedWorldbookEntries = sanitizeImportedWorldbookEntries(
            backup.importedWorldbookEntries.global,
          );
        }
      }, { expectedStore: captured.global, skipBackup: true, quiet: true });
      if (!res.ok) { toast('恢复通用池失败，已中止（尚未恢复任何部分）', 'error'); return false; }
      completed.push('通用池');
      clearUndoBar();   // 任一部分恢复成功后，旧撤销条指向的数据已不存在
    }
    if (backup.card && captured.card) {
      if (!checkStage('card')) return false;
      const res = await mutateStore('card', (live) => {
        live.entries = dedupeEntryIds(backup.card.map((e) => normalizeEntry(e)));
        if (backup.importedWorldbookEntries && backup.importedWorldbookEntries.card) {
          live.importedWorldbookEntries = sanitizeImportedWorldbookEntries(
            backup.importedWorldbookEntries.card,
          );
        }
      }, { expectedStore: captured.card, skipBackup: true, quiet: true });
      if (!res.ok) {
        toast(`恢复本卡池失败（已完成：${completed.join('、') || '无'}）`, 'error');
        return false;
      }
      completed.push('本卡池');
      clearUndoBar();
    }
    if (backup.settings) {
      if (!checkStage('global')) return false;
      const oldSettings = settings;
      const keepFileName = settings.backupFileName;
      const keepLastBackupAt = settings.lastBackupAt;
      const restored = sanitizeSettings(backup.settings);
      restored.backupFileName = keepFileName || restored.backupFileName;
      restored.lastBackupAt = Math.max(keepLastBackupAt || 0, restored.lastBackupAt || 0);
      settings = restored;
      const saved = await saveStore('global', captured.global, { quiet: true });
      if (!saved || globalStore !== captured.global) {
        if (settings === restored) settings = oldSettings;
        buildBall();
        applyThemeAll();
        toast(`恢复设置失败（已完成：${completed.join('、') || '无'}；设置未恢复）`, 'error');
        renderAll();
        return false;
      }
      completed.push('设置');
      clearUndoBar();
      buildBall();
      applyThemeAll();
      if (settingsFormRefresh) settingsFormRefresh();   // 表单旧值不能再覆盖恢复结果
    }
    prerestoreProtected = false;
    // 清理本会话旧的时间戳 prerestore 重试文件，只留最近一份
    if (prerestoreRetryFiles.length > 1) {
      const staleFiles = prerestoreRetryFiles.splice(0, prerestoreRetryFiles.length - 1);
      for (const name of staleFiles) {
        try {
          if (!isOwnBackupFileName(name)) throw new Error('文件名不属于本脚本，拒绝删除');
          const delResult = await deleteBackupFile(name);
          if (isFailureResult(delResult)) throw new Error('deleteTavernFile 返回失败');
          log(`已清理旧 prerestore 重试文件：${name}`);
        } catch (e) {
          logWarn(`清理旧 prerestore 重试文件「${name}」失败`, e);
          lastBackupWarning = `旧 prerestore 文件「${name}」清理失败，详情见日志`;
        }
      }
    }
    if (settingsFormRefresh) settingsFormRefresh();
    state.groupFilter = null;
    state.selectedId = null;
    renderAll();
    const dropText = (droppedTotal ? `（拒绝超限 ${droppedTotal} 条）` : '')
      + (backup.truncatedCount ? `（备份超上限截断 ${backup.truncatedCount} 条）` : '');
    setStatus(`已从备份恢复${dropText}`);
    toast(`已从备份恢复${dropText}`, 'success');
    log(`已从备份恢复（备份时间 ${when}）`);
    return true;
  }

  /* ==================== 设置 ==================== */

  function openSettings() {
    const modeSelect = el('select', { id: 'rpt-setting-inject-mode', class: 'rpt-input' }, [
      el('option', { value: 'append', text: '追加到末尾（默认）' }),
      el('option', { value: 'replace', text: '替换输入框全部内容' }),
      el('option', { value: 'cursor', text: '插入到当前光标处' }),
    ]);
    modeSelect.value = settings.injectMode;

    const sepSelect = el('select', { id: 'rpt-setting-separator', class: 'rpt-input' }, [
      el('option', { value: 'newline', text: '另起一行（默认）' }),
      el('option', { value: 'space', text: '空一格' }),
      el('option', { value: 'none', text: '直接接上，不分隔' }),
    ]);
    sepSelect.value = settings.appendSeparator || 'newline';

    const autoClose = el('input', { type: 'checkbox' });
    autoClose.checked = !!settings.autoCloseAfterInject;

    const showBall = el('input', { type: 'checkbox' });
    showBall.checked = !!settings.showFloatingBall;

    const themeSelect = el('select', { id: 'rpt-setting-theme', class: 'rpt-input' }, [
      el('option', { value: 'auto', text: '跟随酒馆（自动判断明暗）' }),
      el('option', { value: 'dark', text: '始终用深色' }),
      el('option', { value: 'light', text: '始终用浅色' }),
    ]);
    themeSelect.value = settings.theme || 'auto';

    const sortSelect = el('select', { id: 'rpt-setting-sort', class: 'rpt-input' }, [
      el('option', { value: 'created', text: '添加顺序（默认）' }),
      el('option', { value: 'recent', text: '最近使用在前' }),
      el('option', { value: 'frequent', text: '最常用在前' }),
    ]);
    sortSelect.value = settings.sortMode || 'created';

    const hotkeySelect = el('select', { id: 'rpt-setting-hotkey', class: 'rpt-input' }, [
      el('option', { value: 'off', text: '关闭' }),
      el('option', { value: 'alt+p', text: 'Alt + P（默认）' }),
      el('option', { value: 'ctrl+shift+p', text: 'Ctrl + Shift + P' }),
      el('option', { value: 'ctrl+.', text: 'Ctrl + .' }),
    ]);
    hotkeySelect.value = settings.hotkey || 'alt+p';

    const canBackup = backupAvailable();
    const autoBackupBox = el('input', { type: 'checkbox' });
    // 无文件接口时开关保持存储的勾选态仅禁用，显示与存储一致，接口可用后按此生效
    autoBackupBox.checked = !!settings.autoBackup;
    autoBackupBox.disabled = !canBackup;
    const backupStatus = el('div', { class: 'rpt-hint' });
    const refreshBackupStatus = () => {
      const contentNote = '备份内容：通用池与本卡池条目、世界书导入记录、设置。';
      if (!canBackup) {
        backupStatus.textContent = `当前酒馆助手缺 ${missingBackupApis().join('、')} 接口，自动备份不可用（需要酒馆助手 4.12+）；开关保持你原来的设置，接口可用后按此生效。手动导出条目不受影响。${contentNote}`;
      } else if (settings.lastBackupAt) {
        backupStatus.textContent = `上次备份：${new Date(settings.lastBackupAt).toLocaleString('zh-CN', { hour12: false })}（文件 ${settings.backupFileName || BACKUP_FILENAME}，在酒馆存档 users/files/ 里）。${contentNote}`;
      } else {
        backupStatus.textContent = `还没有备份过。条目或设置变更后会自动备份到酒馆存档 users/files/。${contentNote}`;
      }
      if (lastBackupWarning) backupStatus.textContent += `注意：${lastBackupWarning}。`;
    };
    refreshBackupStatus();

    const aiBox = el('input', { type: 'checkbox' });
    aiBox.checked = !!settings.aiNpcExtract;
    let settingsToken = 0;
    let settingsSaving = false;
    let settingsActionBusy = false;   // 设置页动作互斥：备份/恢复/子弹窗不并发
    const runSettingsAction = async (fn) => {
      if (settingsActionBusy || settingsSaving) { toast('设置操作正在进行中，请稍候', 'warning'); return; }
      settingsActionBusy = true;
      try { await fn(); } finally { settingsActionBusy = false; }
    };

    const body = el('div', {}, [
      el('div', { class: 'rpt-hint', style: 'margin-bottom:12px;' }, [
        '把常写的角色名、台词格式存成条目，点一下注入输入框，光标停在预设位置。',
        '注入内容里用 ',
        el('kbd', { text: '|' }),
        ' 标记光标落点。',
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-setting-inject-mode', text: '注入方式' }),
        modeSelect,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-setting-separator', text: '追加时与已有内容的分隔符（只对「追加」有效）' }),
        sepSelect,
      ]),
      el('div', { class: 'rpt-row' }, [
        el('label', {}, [autoClose, ' 注入后自动收起面板']),
      ]),
      el('div', { class: 'rpt-row' }, [
        el('label', {}, [showBall, ' 显示悬浮球']),
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-setting-theme', text: '面板配色' }),
        themeSelect,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-setting-sort', text: '条目排序（置顶永远在前）' }),
        sortSelect,
      ]),
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-setting-hotkey', text: '打开/关闭面板快捷键' }),
        hotkeySelect,
        el('div', { class: 'rpt-hint', text: '面板打开时可用 ↑↓ 选条目、Enter 注入、Esc 关闭。若与浏览器或其他扩展冲突，换一个或关闭。注意：Firefox 里 Ctrl+Shift+P 可能打开隐私窗口；Ctrl+. 可能与输入法切换冲突。' }),
      ]),
      el('hr', { style: 'border:none;border-top:1px solid var(--rpt-border);margin:14px 0;' }),

      el('div', { class: 'rpt-row' }, [
        el('label', {}, [autoBackupBox, ' 自动备份条目与设置到酒馆 files（默认开）']),
      ]),
      backupStatus,
      el('div', { class: 'rpt-row' }, [
        el('button', {
          class: 'rpt-btn', text: '立即备份', type: 'button',
          onclick: (e) => {
            void runSettingsAction(() => runModalBusy(settingsToken, async () => {
              e.target.disabled = true;
              await doBackup({ silent: false });
              refreshBackupStatus();
              e.target.disabled = false;
            }));
          },
        }),
        el('button', {
          class: 'rpt-btn', text: '从备份恢复…', type: 'button',
          onclick: () => { void runSettingsAction(() => runModalBusy(settingsToken, () => restoreFromBackup())); },
        }),
      ]),
      el('div', { class: 'rpt-row' }, [
        el('label', {}, [aiBox, ' AI 辅助 NPC 提取（批量导入里多一个按钮）']),
      ]),
      el('div', { class: 'rpt-hint', text: '开启后，NPC列表里可让当前酒馆模型从开场白与近期聊天提取人名（只取未隐藏楼层）。会把文本发给当前模型，可能产生 API 费用；generateRaw 缺失时直接用 generate（带当前预设），generateRaw 失败时自动降级 generate 重试，可能产生第二份费用。默认关闭，纯本地扫描不受影响。' }),
      el('hr', { style: 'border:none;border-top:1px solid var(--rpt-border);margin:14px 0;' }),

      el('div', { class: 'rpt-row' }, [
        el('button', { class: 'rpt-btn', text: '📚 预设库', type: 'button', onclick: () => { if (!settingsSaving && !settingsActionBusy) openLibraryDialog(); } }),
        el('button', { class: 'rpt-btn', text: '导出条目…', type: 'button', onclick: () => { if (!settingsSaving && !settingsActionBusy) openExportDialog(); } }),
        el('button', { class: 'rpt-btn', text: '导入条目…', type: 'button', onclick: () => { if (!settingsSaving && !settingsActionBusy) openImportJson(); } }),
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
        el('button', { class: 'rpt-btn rpt-danger', text: '清空数据…', type: 'button', onclick: () => { if (!settingsSaving && !settingsActionBusy) openClearData(); } }),
        el('div', { class: 'rpt-hint', text: '清空前建议先导出备份。' }),
      ]),

      el('div', { class: 'rpt-hint' }, [
        `企鹅提词板 v${SCRIPT_VERSION}`,
        el('br'),
        '要求 SillyTavern 1.18+ / 酒馆助手 4.0.0+',
      ]),
    ]);

    const openedStore = globalStore;
    const settingsSnapshot = () => JSON.stringify([
      modeSelect.value, sepSelect.value, autoClose.checked, showBall.checked,
      themeSelect.value, sortSelect.value, hotkeySelect.value,
      autoBackupBox.checked, aiBox.checked,
    ]);
    let initialSettings = settingsSnapshot();
    const save = async () => {
      if (globalStore !== openedStore) {
        toast('聊天或角色卡已切换，请关掉弹窗重新操作', 'warning');
        return false;
      }
      // 入口捕获全部表单值，保存中禁用控件与子弹窗按钮，防一半快照一半现读/串操作
      const captured = {
        injectMode: modeSelect.value,
        appendSeparator: sepSelect.value,
        autoCloseAfterInject: autoClose.checked,
        showFloatingBall: showBall.checked,
        theme: themeSelect.value,
        sortMode: sortSelect.value,
        hotkey: hotkeySelect.value,
        aiNpcExtract: aiBox.checked,
        autoBackup: autoBackupBox.checked,
      };
      const oldSettings = settings;
      const next = Object.assign({}, settings, captured);
      if (!canBackup) next.autoBackup = settings.autoBackup;
      settings = sanitizeSettings(next);
      const applied = settings;
      settingsSaving = true;
      const controls = [...body.querySelectorAll('button,input,select,textarea')];
      const priorDisabled = controls.map((c) => !!c.disabled);
      for (const c of controls) c.disabled = true;
      let saveRes;
      try {
        saveRes = await awaitSave('global', openedStore);
      } finally {
        settingsSaving = false;
        controls.forEach((c, i) => { c.disabled = priorDisabled[i]; });
      }
      if (saveRes.timedOut) return false;
      const ok = saveRes.ok;
      if (!ok || globalStore !== openedStore) {
        if (settings === applied) {
          // 保留等待期间备份更新的文件名/时间，其余回滚
          const keepName = applied.backupFileName;
          const keepAt = applied.lastBackupAt;
          settings = oldSettings;
          if (keepName !== oldSettings.backupFileName) settings.backupFileName = keepName;
          if (keepAt !== oldSettings.lastBackupAt) settings.lastBackupAt = keepAt;
        }
        setStatus('设置保存失败');
        return false;
      }
      buildBall();
      applyThemeAll();
      renderList();
      scheduleAutoBackup();
      log(`设置已保存：${settingsSummary()}`);
      setStatus('设置已保存');
      return true;
    };

    // 恢复成功后刷新表单控件、脏检查快照与备份状态行，旧值不再覆盖恢复结果
    const refreshForm = () => {
      modeSelect.value = settings.injectMode;
      sepSelect.value = settings.appendSeparator || 'newline';
      autoClose.checked = !!settings.autoCloseAfterInject;
      showBall.checked = !!settings.showFloatingBall;
      themeSelect.value = settings.theme || 'auto';
      sortSelect.value = settings.sortMode || 'created';
      hotkeySelect.value = settings.hotkey || 'alt+p';
      autoBackupBox.checked = !!settings.autoBackup;
      aiBox.checked = !!settings.aiNpcExtract;
      refreshBackupStatus();
      initialSettings = settingsSnapshot();
    };
    settingsFormRefresh = refreshForm;
    showModal({
      title: '设置',
      contentEl: body,
      onClose: () => { if (settingsFormRefresh === refreshForm) settingsFormRefresh = null; },
      confirmClose: () => (settingsSnapshot() !== initialSettings
        ? '设置已经修改但还没有保存，关闭会丢弃这些修改。' : ''),
      buttons: [
        { text: '取消' },
        { text: '保存', primary: true, onClick: save },
      ],
    });
    settingsToken = state.openModalToken;
  }

  /* ==================== 清空数据 ==================== */

  /** 清空指定池（走 mutateStore，失败会回滚） */
  async function clearOnePool(pool, captured) {
    if (pool === 'card' && !cardStore) {
      toast('没有打开角色卡，无法清空本卡池', 'warning');
      return false;
    }
    // 本来就是空池（无条目、无导入记录）不写盘：实机上对空本卡池写
    // character 变量会以空对象拒绝，害得「清空双池」在已清空后还报失败
    const target = captured || (pool === 'card' ? cardStore : globalStore);
    if (isEmptyStore(target)) {
      log(`「${poolName(pool)}」池本来就是空的，跳过清空写入`);
      renderAll();
      setStatus(`已清空「${poolName(pool)}」池`);
      toast(`「${poolName(pool)}」池已清空`, 'success');
      return true;
    }
    const res = await mutateStore(pool, (live) => {
      live.entries = [];
      live.importedWorldbookEntries = Object.create(null);
    }, captured ? { expectedStore: captured, quiet: true } : { quiet: true });
    if (res.ok) {
      renderAll();
      setStatus(`已清空「${poolName(pool)}」池`);
      toast(`「${poolName(pool)}」池已清空`, 'success');
    }
    return res.ok;
  }

  /** 三次确认后清空；开始捕获双池与卡名，每阶段前校验 */
  async function clearPools(which) {
    const captured = { global: globalStore, card: cardStore, cardName: getCurrentCardName() };
    const label = which === 'both' ? '通用池 + 本卡池' : `「${poolName(which)}」池`;
    const countOf = (pool) => (pool === 'card'
      ? (captured.card ? captured.card.entries.length : 0)
      : (captured.global ? captured.global.entries.length : 0));
    const total = which === 'both' ? countOf('global') + countOf('card') : countOf(which);
    if (total === 0) { toast('要清空的池子里没有条目', 'warning'); return false; }

    const steps = [
      `即将清空 ${label}，共 ${total} 条。这个操作不可撤销，确定继续吗？`,
      [`再确认一次：${label} 的条目会被`, el('b', { text: '全部删除' }), '，包括标题、描述和注入内容。'],
      `最后一次确认：删除后无法恢复（除非你之前导出过备份）。真的清空吗？`,
    ];
    for (let i = 0; i < steps.length; i++) {
      const ok = await askConfirm(
        `清空 ${label}（第 ${i + 1}/3 次确认）`,
        steps[i],
        { danger: true, okText: i === 2 ? '确认清空' : '继续', stack: true },
      );
      if (!ok) { toast('已取消清空'); return false; }
    }

    const completed = [];
    const stages = which === 'both' ? ['global', 'card'] : [which];
    for (const pool of stages) {
      if (pool === 'card' && !captured.card) continue;
      const live = pool === 'card' ? cardStore : globalStore;
      const cardNameChanged = pool === 'card' && getCurrentCardName() !== captured.cardName;
      if (live !== captured[pool] || cardNameChanged) {
        toast(`清空已中止：聊天或角色卡已切换。已完成：${completed.join('、') || '无'}；其余未清空`, 'error');
        logWarn(`清空中止（${poolName(pool)}池已切换），已完成：${completed.join('、') || '无'}`);
        return false;
      }
      const ok = await clearOnePool(pool, captured[pool]);
      if (!ok) {
        toast(`清空「${poolName(pool)}」池失败（已完成：${completed.join('、') || '无'}）`, 'error');
        return false;
      }
      completed.push(`${poolName(pool)}池`);
    }
    return true;
  }

  function openClearData() {
    const hasCard = !!cardStore;
    const gCount = globalStore ? globalStore.entries.length : 0;
    const cCount = cardStore ? cardStore.entries.length : 0;

    let clearToken = 0;
    const makeBtn = (text, which, disabled) => {
      const btn = el('button', {
        class: 'rpt-btn rpt-danger', text, type: 'button',
        onclick: () => {
          void runModalBusy(clearToken, async () => {
            btn.disabled = true;
            const ok = await clearPools(which);
            btn.disabled = !!disabled;
            if (ok) closeModal(clearToken);   // 回到设置弹窗（压栈恢复）
          });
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
      stack: true,
      buttons: [{ text: '取消' }],
    });
    clearToken = state.openModalToken;
  }

  /* ==================== 导出 ==================== */

  function openExportDialog() {
    const gCount = globalStore ? globalStore.entries.length : 0;
    const cCount = cardStore ? cardStore.entries.length : 0;
    const hasCard = !!cardStore;

    const target = el('select', { id: 'rpt-export-target', class: 'rpt-input' }, [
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
        el('label', { class: 'rpt-label', for: 'rpt-export-target', text: '导出哪些条目' }),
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
      stack: true,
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
      if (fn) return safeNameValue(fn(), 'getCurrentCharacterName');
    } catch (e) { /* ignore */ }
    return '';
  }

  /**
   * 群聊成员名。酒馆助手没有群成员接口，改读宿主的 SillyTavern.getContext()：
   * groupId 非空时按 group.members（角色 avatar 文件名）映射回角色名。
   * 任何一步对不上都返回空数组——排除名单少几个名字只是候选多几个，
   * 绝不能让 NPC 扫描因为这里抛错而中断。
   */
  function getGroupMemberNames(notes) {
    try {
      const st = host.SillyTavern;
      if (!st || typeof st.getContext !== 'function') return [];
      const ctx = st.getContext();
      if (!ctx || !ctx.groupId || !Array.isArray(ctx.groups) || !Array.isArray(ctx.characters)) return [];
      const group = ctx.groups.find((g) => g && String(g.id) === String(ctx.groupId));
      if (!group || !Array.isArray(group.members)) {
        logWarn('群聊成员映射失败：找不到当前群组或成员列表，NPC 扫描未排除群成员');
        if (Array.isArray(notes)) notes.push('群成员读取失败，未排除群成员');
        return [];
      }
      const byAvatar = new Map();
      for (const c of ctx.characters) {
        if (c && c.avatar && c.name) byAvatar.set(String(c.avatar), String(c.name));
      }
      const names = [];
      const unmapped = [];
      for (const m of group.members) {
        const n = byAvatar.get(String(m));
        if (n && !names.includes(n)) names.push(n);
        else if (!n) unmapped.push(String(m));
      }
      if (unmapped.length) {
        logWarn(`群聊成员映射失败：${unmapped.length} 个成员找不到对应角色（${unmapped.slice(0, 3).join('、')}）`);
        if (Array.isArray(notes)) notes.push(`群成员映射失败（${unmapped.length} 个未排除）`);
      }
      return names;
    } catch (e) {
      logWarn('读取群聊成员失败，NPC 扫描未排除群成员', e);
      if (Array.isArray(notes)) notes.push('群成员读取失败，未排除群成员');
      return [];
    }
  }

  function downloadJson(payload, which, count) {
    const text = JSON.stringify(payload, null, 2);
    const suffix = which === 'both' ? '全部' : poolName(which);
    const nowDate = new Date();
    const stamp = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}`
      + `-${String(nowDate.getDate()).padStart(2, '0')}`;   // 本地日期，不用 UTC 日期
    try {
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = url;
      a.download = `企鹅提词板-${suffix}-${stamp}.json`;
      doc.body.appendChild(a);
      a.click();
      a.remove();
      later(() => { try { guardThenable(URL.revokeObjectURL(url), 'revokeObjectURL'); } catch (e) { /* ignore */ } }, 2000);
      toast(`已生成导出文件（${count} 条），若浏览器拦截下载请检查下载栏`, 'success');
    } catch (e) {
      // 下载不可用（某些内嵌环境）：退回复制到剪贴板；确认成功后才报"已复制"，失败走默认错误提示
      copyToClipboard(text).then((ok) => {
        if (ok) toast('已复制到剪贴板（文件下载不可用）');
      });
    }
  }

  /* ==================== 导入 ==================== */

  function openImportJson() {
    let importToken = 0;
    const area = el('textarea', {
      id: 'rpt-import-json', class: 'rpt-textarea', placeholder: '把导出的 JSON 粘贴到这里',
    });
    area.style.minHeight = '160px';
    const fileInput = el('input', { type: 'file', accept: '.json,application/json' });
    fileInput.style.display = 'none';
    let fileSeq = 0;
    fileInput.addEventListener('change', () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      if (Number.isFinite(f.size) && f.size > LIMITS.importFileBytes) {
        logWarn(`导入文件被拒绝：${f.size} 字节超过上限 ${LIMITS.importFileBytes} 字节`);
        toast(`导入文件太大：${(f.size / 1024 / 1024).toFixed(1)}MB，上限 ${LIMITS.importFileBytes / 1024 / 1024}MB`, 'error');
        return;
      }
      const mySeq = ++fileSeq;
      const valueAtSelect = area.value;
      const reader = new FileReader();
      reader.onload = () => {
        if (mySeq !== fileSeq) return;
        if (area.value !== valueAtSelect) {
          logWarn('导入文件读取完成时粘贴内容已被修改，未覆盖');
          toast('粘贴内容已被修改，文件内容未覆盖', 'warning');
          return;
        }
        area.value = String(reader.result || '');
      };
      reader.onerror = () => {
        if (mySeq !== fileSeq) return;
        logError('读取导入文件失败', reader.error);
        toast('读取导入文件失败，请改用粘贴 JSON', 'error');
      };
      try { reader.readAsText(f); } catch (e) {
        logError('读取导入文件失败', e);
        toast('读取导入文件失败，请改用粘贴 JSON', 'error');
      }
    });

    const body = el('div', {}, [
      el('div', { class: 'rpt-field' }, [
        el('label', { class: 'rpt-label', for: 'rpt-import-json', text: '粘贴 JSON' }),
        area,
        el('div', { class: 'rpt-hint' }, [
          el('button', { class: 'rpt-btn', text: '选择文件…', type: 'button', onclick: () => fileInput.click() }),
          ' 导入时会检测标题重名，让你逐个决定怎么处理。',
        ]),
        fileInput,
      ]),
    ]);

    const doImport = async () => {
      const text = area.value;   // 入口捕获，解析期间改粘贴框不影响本次
      if (text.length > LIMITS.importFileBytes) {
        toast(`导入内容太大：上限 ${LIMITS.importFileBytes / 1024 / 1024}MB`, 'error');
        return false;
      }
      const byteLength = utf8ByteLength(text);
      if (byteLength > LIMITS.importFileBytes) {
        logWarn(`导入内容被拒绝：${byteLength} 字节超过上限 ${LIMITS.importFileBytes} 字节`);
        toast(`导入内容太大：约 ${(byteLength / 1024 / 1024).toFixed(1)}MB（按 UTF-8 字节算），上限 ${LIMITS.importFileBytes / 1024 / 1024}MB`, 'error');
        return false;
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        logWarn('导入 JSON 解析失败', e);
        toast('JSON 解析失败：' + (e && e.message ? e.message : e), 'error');
        return false;
      }
      const parsed = parseImportPayload(data);
      if (!parsed) {
        logWarn('导入被拒绝：JSON 里没有 global / card / entries 条目字段');
        toast('这份 JSON 里没有可导入的条目（缺少 global / card / entries 字段）', 'error');
        return false;
      }

      const warnings = parsed.warnings || [];
      if (warnings.length) {
        logWarn(`导入文件有被忽略的内容：${warnings.join('；')}`);
        toast(`导入文件有被忽略的内容：${warnings.join('；')}`, 'warning');
      }
      // incoming 条目带全局索引：冲突选择按索引记录，同名多条不共用键
      const totalIncoming = (parsed.global || []).length + (parsed.card || []).length;
      if (totalIncoming > LIMITS.importEntries) {
        logWarn(`导入被拒绝：${totalIncoming} 条超过单次上限 ${LIMITS.importEntries} 条`);
        toast(`导入条目太多：${totalIncoming} 条，单次最多 ${LIMITS.importEntries} 条`, 'error');
        return false;
      }
      const groupTruncated = countGroupTruncatedEntries(parsed.global)
        + countGroupTruncatedEntries(parsed.card);
      if (groupTruncated) {
        warnings.push(`${groupTruncated} 条分组名超过 30 字，导入时将截断`);
        logWarn(`导入有 ${groupTruncated} 条分组名超过 30 字，将截断`);
      }
      const dropOversized = (list) => {
        const kept = list.filter((e) => !entryOversized(e));
        const dropped = list.length - kept.length;
        if (dropped) {
          warnings.push(`${dropped} 条超过长度上限（标题 ${LIMITS.entryTitle} / 描述 ${LIMITS.entryDesc} / 内容 ${LIMITS.entryContent} 字），已拒绝导入`);
          logWarn(`导入拒绝 ${dropped} 条超长条目`);
        }
        return kept;
      };
      const dropInvisibleTitles = (list) => {
        const kept = list.filter((e) => stripInvisible(e.title).trim());
        const dropped = list.length - kept.length;
        if (dropped) {
          warnings.push(`${dropped} 条标题为空或纯不可见字符，已拒绝导入`);
          logWarn(`导入拒绝 ${dropped} 条空/不可见标题条目`);
        }
        return kept;
      };
      const gIncoming = dedupeEntryIds(dropInvisibleTitles(dropOversized(parsed.global || []).map(normalizeEntry)))
        .map((entry, i) => ({ entry, index: i }));
      const cIncoming = dedupeEntryIds(dropInvisibleTitles(dropOversized(parsed.card || []).map(normalizeEntry)))
        .map((entry, i) => ({ entry, index: gIncoming.length + i }));
      const cardAvailable = !!cardStore;
      const sourceCardName = parsed.cardName || '';
      const completedPools = new Set();
      const cumulative = { added: 0, replaced: 0, skipped: 0 };   // 含先前已成功池，重试后报累计

      const plan = (which) => {
        const out = { global: [], card: [] };
        if (which === 'global') {
          out.global = gIncoming.concat(cIncoming);
        } else if (which === 'card') {
          out.card = gIncoming.concat(cIncoming);
        } else {
          out.global = gIncoming.slice();
          out.card = cIncoming.slice();
          if (!cardAvailable && out.card.length) {
            out.global = out.global.concat(out.card);
            out.card = [];
          }
        }
        return out;
      };

      const targetSelect = el('select', { id: 'rpt-import-target', class: 'rpt-input' }, [
        el('option', { value: 'bySource', text: '按来源归位（通用→通用池，本卡→本卡池）' }),
        el('option', { value: 'global', text: '全部导入通用池' }),
        el('option', { value: 'card', text: cardAvailable ? '全部导入本卡池' : '全部导入本卡池（没有打开角色卡）' }),
      ]);
      const cardOpt = targetSelect.querySelector('option[value="card"]');
      if (!cardAvailable && cardOpt) cardOpt.disabled = true;
      if (!cardAvailable) targetSelect.value = 'global';
      else targetSelect.value = 'bySource';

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
        if (warnings.length) {
          summary.appendChild(el('br'));
          summary.appendChild(doc.createTextNode(`注意：${warnings.join('；')}`));
        }
        resolutions.clear();
        conflictBox.textContent = '';
        const conflicts = [];
        for (const pool of ['global', 'card']) {
          const store = pool === 'card' ? cardStore : globalStore;
          if (!store) continue;
          const byTitle = new Map();
          for (const x of store.entries) {
            const k = compareKey(x.title);
            if (!byTitle.has(k)) byTitle.set(k, x);
          }
          for (const item of p[pool]) {
            const dup = byTitle.get(compareKey(item.entry.title));
            if (dup) conflicts.push({ pool, item, dup });
          }
        }
        if (!conflicts.length) return;
        for (const { pool, item } of conflicts) resolutions.set(`${pool}::${item.index}`, 'skip');
        const bulkSelect = el('select', { class: 'rpt-input', 'aria-label': '重名条目批量处理方式' }, [
          el('option', { value: '', text: '批量处理全部重名…' }),
          el('option', { value: 'skip', text: '全部保留我的（跳过）' }),
          el('option', { value: 'theirs', text: '全部用对方的覆盖' }),
          el('option', { value: 'both', text: '全部两个都留' }),
        ]);
        bulkSelect.addEventListener('change', () => {
          if (!bulkSelect.value) return;
          for (const { pool, item } of conflicts) resolutions.set(`${pool}::${item.index}`, bulkSelect.value);
          conflictBox.querySelectorAll('select[data-conflict]').forEach((sel) => { sel.value = bulkSelect.value; });
        });
        conflictBox.appendChild(el('div', { class: 'rpt-hint', text: `有 ${conflicts.length} 个标题重名，请逐个选择处理方式（也可批量处理）：` }));
        conflictBox.appendChild(bulkSelect);
        const listBox = el('div', { class: 'rpt-check-list' });
        const shownConflicts = conflicts.slice(0, 200);
        for (const { pool, item, dup } of shownConflicts) {
          const key = `${pool}::${item.index}`;
          const sel = el('select', {
            class: 'rpt-input', 'aria-label': `重名条目处理：${item.entry.title}`,
            dataset: { conflict: '1' },
          }, [
            el('option', { value: 'skip', text: '保留我的（跳过这条）' }),
            el('option', { value: 'theirs', text: '用对方的覆盖' }),
            el('option', { value: 'both', text: '两个都留' }),
          ]);
          sel.addEventListener('change', () => resolutions.set(key, sel.value));
          resolutions.set(key, 'skip');
          listBox.appendChild(el('div', { class: 'rpt-check-item' }, [
            el('div', { class: 'rpt-check-main' }, [
              el('div', { class: 'rpt-check-name', text: `${item.entry.title}　（${poolName(pool)}池）` }),
              el('div', { class: 'rpt-check-preview', dir: 'auto', text: `我的：${sliceSafe(dup.content || '（空）', 200)}` }),
              el('div', { class: 'rpt-check-preview', dir: 'auto', text: `对方：${sliceSafe(item.entry.content || '（空）', 200)}` }),
              sel,
            ]),
          ]));
        }
        conflictBox.appendChild(listBox);
        if (conflicts.length > shownConflicts.length) {
          conflictBox.appendChild(el('div', {
            class: 'rpt-hint',
            text: `只显示前 ${shownConflicts.length} 个冲突，其余 ${conflicts.length - shownConflicts.length} 个默认「保留我的」，可用上方批量处理统一改。`,
          }));
        }
      };

      targetSelect.addEventListener('change', renderPlan);

      const body = el('div', {}, [
        el('div', { class: 'rpt-field' }, [
          el('label', { class: 'rpt-label', for: 'rpt-import-target', text: '导入到哪' }),
          targetSelect,
        ]),
        summary,
        conflictBox,
      ]);

      const apply = async () => {
        const which = targetSelect.value;
        const p = plan(which);
        for (const pool of ['global', 'card']) {
          const store = pool === 'card' ? cardStore : globalStore;
          if (store && p[pool].length && store.entries.length + p[pool].length > LIMITS.poolEntries
            && !completedPools.has(pool)) {
            toast(`「${poolName(pool)}」池将超过上限 ${LIMITS.poolEntries} 条，请先精简或分批导入`, 'warning');
            return false;
          }
        }
        const capturedResolutions = new Map(resolutions);   // 入口捕获冲突选择
        // 本次计数与累计计数分开：重试成功时完成文案含先前已成功池
        let added = 0;
        let replaced = 0;
        let skipped = 0;
        const captured = { global: globalStore, card: cardStore };
        const doneThisRun = [];
        for (const pool of ['global', 'card']) {
          const list = p[pool];
          if (!list.length || completedPools.has(pool)) continue;
          if (!storeStillValid(pool, captured[pool], true)) {
            if (completedPools.size || doneThisRun.length) {
              toast(`导入部分完成：${[...completedPools].map((x) => `${poolName(x)}池`).join('、')}已导入（累计新增 ${cumulative.added}，覆盖 ${cumulative.replaced}），${poolName(pool)}池未导入`, 'warning');
            } else {
              toast('导入已中止：聊天或角色卡已切换', 'error');
            }
            return false;
          }
          let poolAdded = 0;
          let poolReplaced = 0;
          let poolSkipped = 0;
          const seenInFile = new Set();
          const res = await mutateStore(pool, (live) => {
            // id Set + title Map 索引，5000 条导入不逐条全表扫描
            const idSet = new Set(live.entries.map((x) => x.id));
            const titleIndex = new Map();
            live.entries.forEach((x, i) => {
              const k = compareKey(x.title);
              if (!titleIndex.has(k)) titleIndex.set(k, i);
            });
            const allocateTitle = createTitleAllocator(live.entries.map((x) => x.title));
            for (const item of list) {
              const entry = normalizeEntry(JSON.parse(JSON.stringify(item.entry)));
              if (idSet.has(entry.id)) entry.id = newId();
              const titleKey = compareKey(entry.title);
              const idx = titleIndex.has(titleKey) ? titleIndex.get(titleKey) : -1;
              if (idx < 0) {
                allocateTitle.add(entry.title);
                titleIndex.set(titleKey, live.entries.length);
                idSet.add(entry.id);
                live.entries.push(entry);
                poolAdded++;
                seenInFile.add(titleKey);
                continue;
              }
              const key = `${pool}::${item.index}`;
              const how = capturedResolutions.has(key) ? capturedResolutions.get(key)
                : (seenInFile.has(titleKey) ? 'both' : 'skip');
              seenInFile.add(titleKey);
              if (how === 'theirs') {
                entry.id = live.entries[idx].id;
                live.entries[idx] = entry;
                poolReplaced++;
              } else if (how === 'both') {
                entry.title = allocateTitle(entry.title);
                entry.id = newId();
                titleIndex.set(compareKey(entry.title), live.entries.length);
                idSet.add(entry.id);
                live.entries.push(entry);
                poolAdded++;
              } else {
                poolSkipped++;
              }
            }
          }, { expectedStore: captured[pool], quiet: true });
          if (!res.ok) {
            const done = [...completedPools, ...doneThisRun];
            if (done.length) {
              toast(`导入部分完成：${done.map((x) => `${poolName(x)}池`).join('、')}已导入（本次新增 ${added}，覆盖 ${replaced}；累计新增 ${cumulative.added}，覆盖 ${cumulative.replaced}），${poolName(pool)}池失败，可重试`, 'warning');
              logWarn(`导入部分完成：已完成 ${done.join('、')}，${pool} 失败`);
            } else {
              toast('导入已中止：数据池被切换或保存失败', 'error');
            }
            return false;
          }
          added += poolAdded;
          replaced += poolReplaced;
          skipped += poolSkipped;
          cumulative.added += poolAdded;
          cumulative.replaced += poolReplaced;
          cumulative.skipped += poolSkipped;
          completedPools.add(pool);
          doneThisRun.push(pool);
        }
        renderAll();
        const warnText = warnings.length ? `（${warnings.join('；')}）` : '';
        const isRetry = cumulative.added !== added || cumulative.replaced !== replaced
          || cumulative.skipped !== skipped;
        const countText = isRetry
          ? `本次新增 ${added}，覆盖 ${replaced}${skipped ? `，跳过 ${skipped}` : ''}；累计新增 ${cumulative.added}，覆盖 ${cumulative.replaced}${cumulative.skipped ? `，跳过 ${cumulative.skipped}` : ''}`
          : `新增 ${added}，覆盖 ${replaced}${skipped ? `，跳过 ${skipped}` : ''}`;
        setStatus(`导入完成：${countText}`);
        toast(`导入完成：${countText}${warnText}`, 'success');
        return true;
      };

      renderPlan();

      let applied = false;
      showModal({
        title: '确认导入',
        contentEl: body,
        wide: true,
        stack: true,
        onClose: () => {
          // 成功后连下层导入弹窗一起关，回到设置；取消确认则保留 JSON 可改
          if (applied) later(() => closeModal(importToken), 0);
        },
        buttons: [
          { text: '取消' },
          {
            text: '确认导入', primary: true,
            onClick: async () => {
              const ok = await apply();
              applied = ok;
              return ok;
            },
          },
        ],
      });
      return false; // 确认弹窗压栈在导入弹窗之上
    };

    showModal({
      title: '导入条目',
      contentEl: body,
      stack: true,
      confirmClose: () => (area.value.trim()
        ? '导入框里还有未导入的 JSON，关闭会丢弃。' : ''),
      buttons: [
        { text: '取消' },
        { text: '下一步', primary: true, onClick: doImport },
      ],
    });
    importToken = state.openModalToken;
  }

  /* ==================== 入口与生命周期 ==================== */

  const scriptButtonHandler = () => togglePanel(true);   // 入口主动点击不受防重开影响
  function registerScriptButton() {
    const appendBtns = GScript('appendInexistentScriptButtons');
    const getBtnEvent = GScript('getButtonEvent');
    const eventOn = GScript('eventOn');
    if (appendBtns && getBtnEvent && eventOn) {
      try {
        let fallbackDone = false;
        const fallback = (label, e) => {
          if (fallbackDone || disposed || !isActiveInstance()) return;
          fallbackDone = true;
          logError(`${label}，改用输入框旁的按钮`, e);
          toast('企鹅提词板：脚本按钮注册失败，已改用输入框旁的按钮', 'warning');
          injectFallbackEntry();
        };
        const appendRet = appendBtns([{ name: BUTTON_NAME, visible: true }]);
        if (isFailureResult(appendRet)) { fallback('脚本按钮添加返回失败'); return false; }
        if (appendRet && typeof appendRet.then === 'function') {
          Promise.resolve(appendRet).catch((e) => fallback('脚本按钮添加异步失败', e));
        }
        scriptButtonEvent = getBtnEvent(BUTTON_NAME);
        if (typeof scriptButtonEvent !== 'string' || !scriptButtonEvent) {
          logWarn('getButtonEvent 返回的不是合法事件名，改用输入框旁的按钮');
          scriptButtonEvent = null;
          return false;
        }
        const ret = eventOn(scriptButtonEvent, scriptButtonHandler);
        if (isFailureResult(ret)) { fallback('脚本按钮事件注册返回失败'); return false; }
        scriptButtonRegistration = ret;
        if (ret && typeof ret.then === 'function') {
          Promise.resolve(ret).catch((e) => fallback('脚本按钮事件注册异步失败', e));
        }
        log(`已注册脚本按钮「${BUTTON_NAME}」`);
        return true;
      } catch (e) {
        logError('注册脚本按钮失败', e);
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
      'aria-label': '打开企鹅提词板',
      role: 'button',
      tabindex: '0',
      text: '🐧',
    });
    entry.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:center;width:28px;height:28px;font-size:16px;';
    applyTheme(entry);
    entry.addEventListener('click', () => togglePanel(true));
    entry.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      togglePanel(true);
    });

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
      entry.style.cssText += 'position:fixed;right:12px;bottom:12px;z-index:99990;border-radius:50%;';
      entry.style.background = isLight() ? 'rgba(255,255,255,.94)' : 'rgba(15,23,42,.92)';
      entry.style.color = isLight() ? '#2c2c2e' : '#fff';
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
    onPage(doc, 'focusin', (e) => {
      if (!isActiveInstance()) return;
      if (e.target && e.target.id === 'send_textarea') noteSendTextareaFocus();
    });
    // 页面隐藏时待发备份立即发出（防抖/计数节流不攒到下次打开）
    onPage(doc, 'visibilitychange', () => {
      if (!isActiveInstance()) return;
      if (doc.visibilityState === 'hidden' || doc.hidden) flushPendingBackup();
    });
    // 点击面板外部关闭（弹窗打开时不生效；点悬浮球/入口按钮/输入区不算外部）
    onPage(doc, 'mousedown', (e) => {
      if (!isActiveInstance()) return;
      if (!panelOpen() || modalOpen()) return;
      const panel = doc.getElementById(PANEL_ID);
      if (panel && panel.contains(e.target)) return;
      const ball = doc.getElementById(BALL_ID);
      if (ball && ball.contains(e.target)) return;
      const entry = doc.getElementById(ENTRY_ID);
      if (entry && entry.contains(e.target)) return;
      if (isInSendArea(e.target)) return;
      closePanel('outside');
    }, true);

    // Safari compositionend 先于确认 keydown：50ms 窗口内忽略 Enter/Esc/方向键一次
    let compositionEndAt = 0;
    onPage(doc, 'compositionend', () => { compositionEndAt = monoNow(); }, true);
    // 键盘：Esc 关闭（弹窗优先，IME 组词中不关）；弹窗 Tab 焦点陷阱；
    // 可选快捷键开关面板；面板打开且焦点在面板内时 ↑↓ 选条目、Enter 注入
    onPage(doc, 'keydown', (e) => {
      if (!isActiveInstance()) return;
      if (e.isComposing || e.keyCode === 229) return;
      if (compositionEndAt && monoNow() - compositionEndAt <= 50
        && ['Enter', 'Escape', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
        compositionEndAt = 0;
        return;
      }
      if (e.key === 'Tab' && modalOpen()) {
        const box = state.openModalEl && state.openModalEl.querySelector('.rpt-modal');
        const nodes = focusableNodes(box);
        if (!nodes.length) return;
        const idx = nodes.indexOf(doc.activeElement);
        const next = e.shiftKey
          ? nodes[idx <= 0 ? nodes.length - 1 : idx - 1]
          : nodes[idx < 0 || idx === nodes.length - 1 ? 0 : idx + 1];
        e.preventDefault();
        e.stopPropagation();
        focusNode(next);
        try {
          if (next && typeof next.scrollIntoView === 'function') {
            next.scrollIntoView({ block: 'nearest' });
          }
        } catch (err) { /* ignore */ }
        return;
      }
      if (e.key === 'Escape') {
        if (e.repeat) return;
        if (modalOpen()) {
          e.preventDefault();
          e.stopPropagation();
          requestCloseModal();
          return;
        }
        if (panelOpen()) {
          e.preventDefault();
          e.stopPropagation();
          closePanel('escape');
        }
        return;
      }
      if (!modalOpen() && matchHotkey(e, settings.hotkey)) {
        e.preventDefault();
        e.stopPropagation();
        togglePanel(true);
        return;
      }
      if (!panelOpen() || modalOpen()) return;
      const panel = doc.getElementById(PANEL_ID);
      if (!panel || !e.target || typeof e.target.closest !== 'function') return;
      if (!panel.contains(e.target)) return;
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp')
        && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (state.flushSearch) state.flushSearch();
        if (!state.visibleIds.length) return;
        e.preventDefault();
        e.stopPropagation();
        const idx = state.visibleIds.indexOf(state.selectedId);
        const next = e.key === 'ArrowDown'
          ? Math.min(state.visibleIds.length - 1, idx + 1)
          : Math.max(0, idx - 1);
        setSelectedItem(state.visibleIds[next < 0 ? 0 : next], true);
      } else if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.repeat) return;
        const tag = e.target.tagName;
        if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        if (state.flushSearch) state.flushSearch();
        const entry = currentEntries().find((x) => x.id === state.selectedId);
        if (entry) {
          e.preventDefault();
          e.stopPropagation();
          injectEntry(entry);
        }
      }
    });

    // 窗口尺寸变化：只夹 DOM 不落盘（resize 夹取不毁用户保存的布局，也不与拖动竞态）
    const clampBallToViewport = () => {
      const ball = doc.getElementById(BALL_ID);
      if (!ball) return;
      ball.style.left = clamp(parseFloat(ball.style.left) || 8, 8,
        Math.max(8, viewportW() - (ball.offsetWidth || 46) - 8)) + 'px';
      ball.style.top = clamp(parseFloat(ball.style.top) || 8, 8,
        Math.max(8, viewportH() - (ball.offsetHeight || 46) - 8)) + 'px';
    };
    const applyVisualViewport = () => {
      try {
        const vv = host.visualViewport;
        if (vv && Number.isFinite(vv.height) && vv.height > 0 && doc.documentElement) {
          doc.documentElement.style.setProperty('--rpt-vvh', `${Math.round(vv.height)}px`);
        }
      } catch (e) { /* 特性检测降级：CSS dvh 兜底 */ }
    };
    applyVisualViewport();
    try {
      if (host.visualViewport && typeof host.visualViewport.addEventListener === 'function') {
        onPage(host.visualViewport, 'resize', () => {
          if (!isActiveInstance()) return;
          applyVisualViewport();
          clampPanelToViewport();
          clampBallToViewport();
        });
      }
    } catch (e) { /* ignore */ }
    onPage(host, 'resize', () => {
      if (!isActiveInstance()) return;
      applyVisualViewport();
      const panel = doc.getElementById(PANEL_ID);
      if (panel && !panel.classList.contains('rpt-hidden')) clampPanelToViewport();
      clampBallToViewport();
    });

    // 切换聊天/角色卡时重载数据
    const events = (typeof tavern_events !== 'undefined' && tavern_events)
      || (host && host.tavern_events)
      || (typeof globalThis !== 'undefined' && globalThis.tavern_events)
      || null;
    const eventOn = GScript('eventOn');
    if (events && events.CHAT_CHANGED && eventOn) {
      try {
        const handler = () => {
          if (!isActiveInstance()) return;
          cancelAiExtract('切换聊天');
          log('聊天/角色卡变更，重载数据');
          if (modalOpen()) {
            closeAllModals();
            toast('聊天或角色卡已切换，操作已取消', 'warning');
          }
          clearUndoBar();
          state.groupFilter = null;
          state.selectedId = null;
          if (state.clearSearch) state.clearSearch();
          else state.keyword = '';
          loadAll();
          if (panelOpen()) renderAll();
        };
        const ret = eventOn(events.CHAT_CHANGED, handler);
        if (isFailureResult(ret)) throw new Error('eventOn 返回失败');
        chatChangedRegistration = { event: events.CHAT_CHANGED, handler, ret };
        if (ret && typeof ret.then === 'function') {
          Promise.resolve(ret).catch((e) => {
            if (disposed) return;
            logError('CHAT_CHANGED 注册异步失败，切换角色卡后需刷新页面', e);
            toast('企鹅提词板：切换角色卡后需刷新页面（CHAT_CHANGED 注册失败）', 'warning');
          });
        }
      } catch (e) {
        logError('注册 CHAT_CHANGED 失败，切换角色卡后需刷新页面', e);
        toast('企鹅提词板：切换角色卡后需刷新页面（CHAT_CHANGED 注册失败）', 'warning');
      }
    } else {
      logError('CHAT_CHANGED 事件或 eventOn 接口不可用，切换角色卡后需刷新页面');
      toast('企鹅提词板：切换角色卡后需刷新页面（CHAT_CHANGED 不可用）', 'warning');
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
    if (typeof tavern !== 'string' || !tavern.trim()) tavern = null;
    if (typeof helper !== 'string' || !helper.trim()) helper = null;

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
    if (!tavern || !helper) {
      logWarn(`环境检查跳过（版本未知）：SillyTavern ${tavern || '未知'} / 酒馆助手 ${helper || '未知'}`);
      return true;
    }
    log(`环境检查通过：SillyTavern ${tavern} / 酒馆助手 ${helper}`);
    return true;
  }

  /** 本实例被接管/卸载时的清理：摘监听/按钮、清计时器、关弹窗、置 disposed */
  function disposeInstance() {
    if (disposed) return;
    disposed = true;
    clipboardFallbackSeq++;
    clipboardSeq++;
    backupGeneration++;
    cancelAiExtract('实例卸载');
    clearAllTimers();
    clearTimeout(backupTimer);
    backupTimer = null;
    countBackupTimer = null;
    backupPending = false;
    backupPendingManual = false;
    try { clearUndoBar(); } catch (e) { /* ignore */ }
    clearBallListeners();
    clearPageListeners();
    if (themeObserver) {
      try { themeObserver.disconnect(); } catch (e) { /* ignore */ }
      themeObserver = null;
    }
    // 摘脚本按钮与 eventOn 注册（特性检测，旧版没有就靠令牌守卫）
    try { clearPanelDragListeners(); } catch (e) { /* ignore */ }
    try {
      const removeListener = GScript('eventRemoveListener');
      if (removeListener && scriptButtonEvent) {
        guardThenable(removeListener(scriptButtonEvent, scriptButtonHandler), 'eventRemoveListener');
      }
      if (removeListener && chatChangedRegistration) {
        guardThenable(removeListener(chatChangedRegistration.event, chatChangedRegistration.handler),
          'eventRemoveListener');
      }
      if (scriptButtonRegistration && typeof scriptButtonRegistration.stop === 'function') {
        guardThenable(scriptButtonRegistration.stop(), '脚本按钮 stop');
      }
      if (chatChangedRegistration && chatChangedRegistration.ret
        && typeof chatChangedRegistration.ret.stop === 'function') {
        guardThenable(chatChangedRegistration.ret.stop(), 'CHAT_CHANGED stop');
      }
      const replaceBtns = GScript('replaceScriptButtons');
      if (replaceBtns) guardThenable(replaceBtns([]), 'replaceScriptButtons');
    } catch (e) { logWarn('摘除脚本按钮/事件监听失败', e); }
    closeAllModals();
  }

  function cleanupStaleInstance() {
    const prev = host[INSTANCE_KEY];
    const prevToken = typeof prev === 'string' ? prev : (prev && prev.token);
    if (prev && prevToken !== TOKEN) {
      if (prev && typeof prev.dispose === 'function') {
        try { prev.dispose(); } catch (e) { console.warn(TAG, '旧实例 dispose 失败', e); }
      }
      console.warn(TAG, '检测到另一个实例（可能是新旧版本同时启用），本实例已接管；请到脚本库只保留一个。');
      toast('检测到另一个企鹅提词板实例，已接管，请到脚本库只保留一个', 'warning');
    }
    host[INSTANCE_KEY] = { token: TOKEN, dispose: disposeInstance };
    removeOwnNodes();
    closeAllModals();
  }

  /** 清掉自己注入的所有 DOM（按 id+class 全清，含旧版 rni- 前缀） */
  function removeOwnNodes() {
    const ids = [PANEL_ID, STYLE_ID, BALL_ID, ENTRY_ID, `${ENTRY_ID}-fatal`, MODAL_ID,
      `${LEGACY_ID_PREFIX}panel`, `${LEGACY_ID_PREFIX}style`, `${LEGACY_ID_PREFIX}ball`,
      `${LEGACY_ID_PREFIX}entry`, `${LEGACY_ID_PREFIX}entry-fatal`];
    for (const id of ids) {
      try {
        const nodes = typeof doc.querySelectorAll === 'function'
          ? doc.querySelectorAll(`#${id}`) : [doc.getElementById(id)];
        for (const node of nodes || []) if (node) node.remove();
      } catch (e) {
        const node = doc.getElementById(id);
        if (node) node.remove();
      }
    }
    try {
      for (const node of doc.querySelectorAll('.rpt-modal-mask') || []) node.remove();
    } catch (e) { /* ignore */ }
  }

  function uninstall() {
    const wasActive = instanceToken() === TOKEN;
    disposeInstance();
    // 令牌已被新实例接管时不要动 DOM——那已经是别人的界面了
    if (wasActive) {
      removeOwnNodes();
      delete host[INSTANCE_KEY];
    }
  }

  /* ==================== 启动 ==================== */

  let initStarted = false;
  function init() {
    if (initStarted) return;   // 幂等：重复 init 不重复注册
    // 版本检查先行：失败时不碰 pagehide/旧实例，旧实例保持活跃
    if (!checkVersions()) return;
    initStarted = true;
    // 卸载清理注册，挂 iframe 自身 window；后续初始化失败也能清理
    try {
      // 同 iframe 重跑不累积 pagehide：先摘掉上一轮的
      const prevPagehide = window.__RPT_PAGEHIDE_HANDLER__;
      if (prevPagehide && prevPagehide !== uninstall) {
        try { window.removeEventListener('pagehide', prevPagehide); } catch (e) { /* ignore */ }
        try { if (typeof $ === 'function') $(window).off('pagehide', prevPagehide); } catch (e) { /* ignore */ }
      }
      window.__RPT_PAGEHIDE_HANDLER__ = uninstall;
      if (typeof window.addEventListener === 'function') {
        window.addEventListener('pagehide', uninstall, { once: true });
      } else if (typeof $ === 'function') {
        $(window).on('pagehide', uninstall);
      }
    } catch (e) { /* ignore */ }

    cleanupStaleInstance();
    injectStyles();

    // 先把入口绑上，再做其余初始化——后面的初始化万一报错，用户至少还有入口
    const hasButton = registerScriptButton();
    if (!hasButton) injectFallbackEntry();

    loadAll();
    buildBall();
    registerGlobalHandlers();
    startThemeObserver();
    applyThemeAll();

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
