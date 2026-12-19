// Copyright (C) 2026 Civinar-Riley

/**
 * CSS 静态检查（不需要浏览器）。
 *
 * 用法：node test/test-css.js
 *
 * 为什么需要：v1.2.0 的日志区「展开后关不掉」是个纯 CSS 优先级问题——
 * 折叠类与被折叠元素的规则优先级相同，谁写在后面谁赢，而后者恰好设了
 * display: flex。这类问题在假 DOM 测试里完全测不出来，只能靠静态检查兜。
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src', '企鹅提词板.js');
const source = fs.readFileSync(SRC, 'utf8');

const cssStart = source.indexOf('const CSS_TEXT = `');
const cssEnd = source.indexOf('`;', cssStart);
if (cssStart < 0 || cssEnd < 0) {
  console.error('找不到 CSS_TEXT');
  process.exit(1);
}
const cssRaw = source.slice(cssStart + 'const CSS_TEXT = `'.length, cssEnd);
const jsCode = source.slice(0, cssStart) + source.slice(cssEnd);

// 还原 CSS 里的 ${PANEL_ID} 这类插值
const ID_MAP = {};
for (const m of source.matchAll(/const (PANEL_ID|STYLE_ID|BALL_ID|ENTRY_ID|MODAL_ID) = '([^']+)'/g)) {
  ID_MAP[m[1]] = m[2];
}
const css = cssRaw
  .replace(/\$\{(\w+)\}/g, (_, name) => ID_MAP[name] || `__${name}__`)
  // 必须先去掉注释：注释里也会出现 `.类名`、`#id` 这类字样，
  // 混进选择器会让特异度算错（这个检查器自己踩过一次）。
  .replace(/\/\*[\s\S]*?\*\//g, '');

/* ---------- 断言工具 ---------- */

let pass = 0;
let fail = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else { fail++; failures.push(`${name}\n    期望: ${e}\n    实际: ${a}`); }
}

/* ---------- 拆 CSS 规则 ---------- */

function parseRules(text) {
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(text))) {
    const selector = m[1].trim().replace(/\s+/g, ' ');
    const body = m[2].trim();
    if (!selector || selector.startsWith('@')) continue;
    rules.push({ selector, body, index: m.index });
  }
  return rules;
}

const rules = parseRules(css);
check('CSS: 解析出了规则', rules.length > 10, true);

/* ---------- 选择器分析 ---------- */

/** 把一个选择器拆成"作用在哪个元素上"的描述 */
function analyze(selector) {
  const last = selector.split(/\s+|>/).filter(Boolean).pop() || selector;
  const ids = new Set((last.match(/#[\w-]+/g) || []).map((s) => s.slice(1)));
  const classes = new Set((last.match(/\.[\w-]+/g) || []).map((s) => s.slice(1)));
  return { last, ids, classes, depth: selector.split(/\s+|>/).filter(Boolean).length };
}

/** 特异度：id 权重 100，class 权重 10 */
function specificity(selector) {
  return (selector.match(/#[\w-]+/g) || []).length * 100
    + (selector.match(/\.[\w-]+/g) || []).length * 10;
}

/**
 * 两个选择器能否命中同一个元素。
 * 关键点：深度必须相同（`#panel.hidden` 命中的是面板本身，
 * 而 `#panel .item` 命中的是面板里的元素，两者永远不冲突）。
 */
function canMatchSameElement(a, b) {
  if (a.depth !== b.depth) return false;
  for (const id of a.ids) if (b.ids.size && !b.ids.has(id)) return false;
  for (const id of b.ids) if (a.ids.size && !a.ids.has(id)) return false;
  return true;
}

/* ---------- 检查 1：隐藏规则会不会被后面的同优先级规则盖掉 ---------- */

// 这就是日志区那个 bug 的形态：
//   #panel .rpt-collapsed { display: none; }        ← 先写
//   #panel .rpt-logs { display: flex; }             ← 后写，优先级相同 → 赢
// 只有"能命中同一元素 + 优先级不低于它 + 写在后面"才算真冲突。
const displayRules = rules.filter((r) => /(^|;)\s*display\s*:/.test(r.body));
const conflicts = [];

for (const hide of displayRules) {
  if (!/display\s*:\s*none/.test(hide.body)) continue;
  if (/display\s*:\s*none\s*!important/.test(hide.body)) continue;   // 带 !important 就免疫

  const a = analyze(hide.selector);
  for (const other of displayRules) {
    if (other.index <= hide.index) continue;                          // 只看写在后面的
    if (/display\s*:\s*none/.test(other.body)) continue;               // 都是隐藏，不冲突
    const b = analyze(other.selector);
    if (!canMatchSameElement(a, b)) continue;
    if (specificity(other.selector) < specificity(hide.selector)) continue;  // 优先级低，盖不掉
    conflicts.push(`${hide.selector}  (display:none)  被后面的  ${other.selector}  盖掉`);
    break;
  }
}

check('CSS: 隐藏规则不会被后面的同优先级规则盖掉', conflicts, []);

/* ---------- 检查 2：JS 里用到的类名必须能在 CSS 里找到 ---------- */

// 只从"类名出现的上下文"里提取，避免把 id 常量、CSS 变量名混进来
const classStrings = [];
for (const m of jsCode.matchAll(/class:\s*(['"`])([^'"`]*)\1/g)) classStrings.push(m[2]);
for (const m of jsCode.matchAll(/classList\.(?:toggle|add|remove|contains)\(\s*'([^']+)'/g)) classStrings.push(m[1]);

const jsClasses = new Set();
for (const s of classStrings) {
  for (const tok of s.match(/rpt-[a-z][a-z0-9-]*/g) || []) {
    if (tok.endsWith('-')) continue;   // 模板拼接的前缀（如 rpt-log-），不是完整类名
    jsClasses.add(tok);
  }
}

const cssClasses = new Set();
for (const m of css.matchAll(/\.(rpt-[a-z][a-z0-9-]*)/g)) cssClasses.add(m[1]);

const missing = [...jsClasses].filter((c) => !cssClasses.has(c)).sort();
check('CSS: JS 里用到的每个类名都有对应样式（防拼错）', missing, []);

/* ---------- 检查 3：CSS 引用的 id 必须真的会被创建 ---------- */

const cssIds = new Set();
for (const m of css.matchAll(/#(rpt-[a-z][a-z0-9-]*)/g)) cssIds.add(m[1]);
const jsIds = new Set(Object.values(ID_MAP));
const orphanIds = [...cssIds].filter((id) => !jsIds.has(id)).sort();
check('CSS: 引用的 id 都在 JS 里定义过（防写错 id）', orphanIds, []);

/* ---------- 检查 4：动态拼接的类后缀要有定义 ---------- */

// rpt-log-${level} 这种拼接出来的类，把可能的后缀列出来确认有定义
const dynamicSuffixes = ['info', 'warn', 'error', 'empty'];
const missingSuffix = dynamicSuffixes
  .filter((s) => !cssClasses.has(`rpt-log-${s}`) && !cssClasses.has('rpt-log'))
  .map((s) => `rpt-log-${s}`);
check('CSS: 日志级别的动态类有定义', missingSuffix, []);

/* ---------- 检查 5：折叠类两端都在 ---------- */

check('CSS: rpt-collapsed 有隐藏样式', cssClasses.has('rpt-collapsed'), true);
check('CSS: rpt-collapsed 用 classList.toggle 切换', /classList\.toggle\('rpt-collapsed'\)/.test(jsCode), true);
check(
  'CSS: rpt-collapsed 的隐藏带 !important（它必须能压过元素自身样式）',
  /\.rpt-collapsed\s*\{[^}]*display\s*:\s*none\s*!important/.test(css),
  true,
);

/* ---------- 检查 6：v1.4.2 UI 修复的静态形态 ---------- */

check('CSS: 面板/弹窗用 dvh 兜底移动端地址栏', (css.match(/dvh/g) || []).length >= 2, true);
check('CSS: 隐藏的条目操作不可点击', /\.rpt-item-actions \{[^}]*pointer-events: none/.test(css), true);
check('CSS: 触屏设备条目操作常显', /@media \(hover: none\)[\s\S]*?\.rpt-item-actions \{ opacity: 1; pointer-events: auto; \}/.test(css), true);
check('CSS: 悬浮球层级低于弹窗遮罩', (() => {
  const ball = css.match(/#rpt-ball \{[^}]*z-index: (\d+)/);
  const mask = css.match(/\.rpt-modal-mask \{[^}]*z-index: (\d+)/);
  return !!ball && !!mask && Number(ball[1]) < Number(mask[1]);
})(), true);
check('CSS: 弹窗操作行 sticky', /\.rpt-modal \.rpt-actions \{[\s\S]*?position: sticky/.test(css), true);
check('CSS: 窄屏输入框 16px 防 iOS 缩放', /@media \(max-width: 430px\)[\s\S]*?font-size: 16px/.test(css), true);
check('CSS: 面板头 touch-action none 防拖动滚动', /\.rpt-head \{[\s\S]*?touch-action: none/.test(css), true);
check('CSS: chips 行限高滚动', /\.rpt-chips \{[\s\S]*?max-height: 76px; overflow-y: auto/.test(css), true);
check('CSS: 悬浮球/入口有浅色主题', /#rpt-ball\.rpt-light, #rpt-entry\.rpt-light/.test(css), true);

/* ---------- 检查 7：v1.4.3 兼容与死代码 ---------- */
check('CSS: 无 rpt-flash 死类', css.includes('rpt-flash'), false);
check('CSS: 无 rpt-split 死类', css.includes('rpt-split'), false);
check('CSS: mask inset 有四边 fallback', /\.rpt-modal-mask \{[^}]*top: 0; left: 0; right: 0; bottom: 0; inset: 0;/.test(css), true);
check('CSS: 面板 max-height 有非 min fallback', /max-height: 560px;[^}]*max-height: min\(560px/.test(css), true);
check('CSS: 弹窗 width 有非 min fallback', /width: 94vw; max-width: 560px; width: min\(560px, 94vw\)/.test(css), true);
check('CSS: chip 限宽省略', /\.rpt-chip \{[^}]*max-width: 180px; overflow: hidden; text-overflow: ellipsis;/.test(css), true);
check('CSS: 标题 bidi isolate', /\.rpt-item-title \{[^}]*unicode-bidi: isolate;/.test(css), true);
check('JS: 无可选链', /\?\./.test(jsCode), false);
check('JS: 无命名捕获组', /\(\?<[A-Za-z]/.test(jsCode), false);
check('JS: esc 死代码已删', /function esc\(/.test(jsCode), false);
{
  // el() style 字面量静态守卫：不含 }、每段声明有冒号（防拼错导致整段失效）
  const styles = [...jsCode.matchAll(/style:\s*'([^']*)'/g)].map((m) => m[1]);
  const bad = styles.filter((v) => v.includes('}') || v.split(';').filter(Boolean).some((d) => !d.includes(':')));
  check('JS: el style 字面量合法', bad, []);
  check('JS: el style 字面量有样本', styles.length > 3, true);
}


/* ---------- 检查 8：第五轮 CSS ---------- */
check('CSS: coarse 输入框 16px', /@media \(pointer: coarse\)[\s\S]*?font-size: 16px/.test(css), true);
check('CSS: coarse 操作常显', /\(pointer: coarse\)[\s\S]*?\.rpt-item-actions \{ opacity: 1; pointer-events: auto; \}/.test(css), true);
check('CSS: 置顶操作可点', /\.rpt-item\.rpt-pinned \.rpt-item-actions \{ opacity: 1; pointer-events: auto; \}/.test(css), true);
check('CSS: 遮罩 overscroll/touch-action', /\.rpt-modal-mask \{[^}]*overscroll-behavior: contain; touch-action: none;/.test(css), true);
check('CSS: check-list dvh 上限', /max-height: min\(320px, 40dvh\)/.test(css), true);
check('CSS: row/tabs 可换行', /\.rpt-modal \.rpt-row \{[^}]*flex-wrap: wrap;/.test(css)
  && /\.rpt-modal \.rpt-tabs \{[^}]*flex-wrap: wrap;/.test(css), true);
check('CSS: 描述/预览 bidi plaintext', /\.rpt-item-desc \{[^}]*unicode-bidi: plaintext;/.test(css)
  && /\.rpt-modal \.rpt-preview \{[^}]*unicode-bidi: plaintext;/.test(css), true);
check('CSS: visualViewport 变量', css.includes('var(--rpt-vvh'), true);
check('JS: 输入框统一属性', jsCode.includes("setAttribute('autocomplete', 'off')")
  && jsCode.includes("setAttribute('dir', 'auto')"), true);
check('JS: 无 maxlength 静默截断', jsCode.includes('maxlength'), false);
check('JS: resize 不落盘', !/resizeTimer[\s\S]{0,400}persistSettingsChange/.test(jsCode), true);
check('JS: 写入熔断', jsCode.includes('writeBroken'), true);
check('JS: init 门闩', jsCode.includes('initStarted'), true);
check('JS: 假成功判定', jsCode.includes('isFailureResult'), true);

/* ---------- 汇总 ---------- */

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
if (fail) {
  console.log('\n失败详情：');
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log('全部通过 ✓');
