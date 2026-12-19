// Copyright (C) 2026 Civinar-Riley

/**
* NPC列表的界面驱动测试（用假酒馆环境跑完整脚本）。
*
* 用法：node test/test-npc-ui.js
*
* 为什么需要这个测试：纯函数测试只能证明「算得对」，证明不了「界面接得上」——
* 页签切换、扫描时序、勾选状态、导入落盘这些环节只有把真实脚本跑起来才看得见。
* 这里用一个最小假 DOM + 假酒馆助手 API 把整个脚本启动起来，
* 然后像用户一样：开面板 → 点批量导入 → 等 NPC 扫描 → 取消勾选一个 → 导入 → 重新打开验证去重。
*/
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src', '企鹅提词板.js');
const source = fs.readFileSync(SRC, 'utf8');

let pass = 0;
let fail = 0;
const failures = [];
function check(name, actual, expected) {
const a = JSON.stringify(actual);
const e = JSON.stringify(expected);
if (a === e) pass++;
else { fail++; failures.push(`${name}\n 期望: ${e}\n 实际: ${a}`);}
}

/* ---------- 最小假 DOM（只实现脚本真正用到的那部分） ---------- */

function camel(s) { return s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());}

function matchSimple(node, sel) {
if (!node || node.nodeType!== 1) return false;
const m = sel.match(/^([a-zA-Z][\w-]*)?((?:[.#][\w-]+|\[[^\]]+\])*)$/);
if (!m) return false;
if (m[1] && node.tagName!== m[1].toUpperCase()) return false;
const rest = m[2] || '';
for (const part of rest.match(/[.#][\w-]+|\[[^\]]+\]/g) || []) {
if (part[0] === '.') {
if (!node.classList.contains(part.slice(1))) return false;
} else if (part[0] === '#') {
if (node.id!== part.slice(1)) return false;
} else {
const am = part.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
if (!am) return false;
const attr = am[1];
let val;
if (attr.startsWith('data-')) val = node.dataset[camel(attr.slice(5))];
else if (attr === 'id') val = node.id;
else val = node.attrs[attr];
if (am[2] === undefined) { if (val === undefined) return false;}
else if (String(val)!== am[2]) return false;
}
}
return true;
}

function matchesAny(node, selector) {
return selector.split(',').some((s) => matchSimple(node, s.trim()));
}

class FakeNode {
constructor(tag) {
this.nodeType = tag === '#text'? 3: 1;
this.tagName = String(tag).toUpperCase();
this.children = [];
this.parent = null;
this.parentElement = null;
this.dataset = {};
this.attrs = {};
this.id = '';
this.style = { cssText: ''};
this.value = '';
this.checked = false;
this.disabled = false;
this.offsetWidth = 420;
this.isConnected = true;
this.offsetParent = {};
this.getClientRects = () => [{ width: 420, height: 300 }];
this.offsetHeight = 300;
this._text = '';
this._classes = new Set();
this._listeners = {};
const classes = this._classes;
this.classList = {
add: (c) => classes.add(c),
remove: (c) => classes.delete(c),
contains: (c) => classes.has(c),
toggle: (c, force) => {
const on = force === undefined?!classes.has(c):!!force;
if (on) classes.add(c); else classes.delete(c);
return on;
},
};
Object.defineProperty(this, 'className', {
get() { return [...classes].join(' ');},
set(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));},
});
Object.defineProperty(this, 'textContent', {
get() { return this._text + this.children.map((c) => c.textContent).join('');},
set(v) { this.children = []; this._text = String(v == null? '': v);},
});
}

setAttribute(k, v) {
this.attrs[k] = v;
if (k === 'id') this.id = v;
}

getAttribute(k) { return k === 'id'? this.id: this.attrs[k];}

insertBefore(node, ref) {
node.parentNode = this;
const i = ref ? this.children.indexOf(ref) : -1;
if (i >= 0) this.children.splice(i, 0, node);
else this.children.push(node);
return node;
}
appendChild(node) {
if (node.tagName === '#FRAGMENT') {
for (const c of [...node.children]) this.appendChild(c);
return node;
}
if (node.parent) node.remove();
node.parent = this;
node._doc = this._doc;
node.parentElement = this.nodeType === 1? this: null;
this.children.push(node);
return node;
}

remove() {
if (this.parent) {
this.parent.children = this.parent.children.filter((c) => c!== this);
this.parent = null;
this.parentElement = null;
}
}

contains(other) {
let n = other;
while (n) { if (n === this) return true; n = n.parent;}
return false;
}

closest(selector) {
let n = this;
while (n) {
if (n.nodeType === 1 && matchesAny(n, selector)) return n;
n = n.parent;
}
return null;
}

_walk(out) {
for (const c of this.children) {
if (c.nodeType === 1) { out.push(c); c._walk(out);}
}
return out;
}

querySelectorAll(selector) {
return this._walk([]).filter((n) => matchesAny(n, selector));
}

querySelector(selector) {
return this.querySelectorAll(selector)[0] || null;
}

addEventListener(type, fn, opts) {
const capture = opts === true ||!!(opts && opts.capture);
const once =!!(opts && opts.once);
(this._listeners[type] = this._listeners[type] || []).push({ fn, capture, once});
}

removeEventListener(type, fn) {
if (this._listeners[type]) this._listeners[type] = this._listeners[type].filter((l) => l.fn!== fn);
}

getBoundingClientRect() { return { left: 100, top: 100, width: 420, height: 300, right: 520, bottom: 400};}
focus() { if (this._doc) this._doc.activeElement = this; }
setSelectionRange() {}
select() {}
}

function makeDoc() {
const root = new FakeNode('html');
const head = new FakeNode('head');
const body = new FakeNode('body');
root.appendChild(head);
root.appendChild(body);
const doc = {
activeElement: null,
documentElement: root,
head,
body,
readyState: 'complete',
createElement: (tag) => { const n = new FakeNode(tag); n._doc = doc; return n; },
createTextNode: (text) => { const n = new FakeNode('#text'); n._doc = doc; n._text = String(text); return n;},
createDocumentFragment: () => { const n = new FakeNode('#fragment'); n._doc = doc; return n; },
getElementById: (id) => root._walk([]).find((n) => n.id === id) || null,
querySelector: (sel) => root.querySelector(sel),
querySelectorAll: (sel) => root.querySelectorAll(sel),
addEventListener: (t, fn, o) => root.addEventListener(t, fn, o),
removeEventListener: (t, fn) => root.removeEventListener(t, fn),
execCommand: () => true,
_root: root,
};
root.parent = doc;
root._doc = doc; head._doc = doc; body._doc = doc;
return doc;
}

/** 派发事件：先捕获（根→目标）后冒泡（目标→根），stopPropagation 生效 */
function fire(node, type, props) {
const path = [];
let n = node;
while (n && n.nodeType === 1) { path.push(n); n = n.parent;}
const evt = Object.assign({
type, target: node, button: 0, key: '',
preventDefault() {}, stopPropagation() { this._stop = true;},
}, props || {});
const run = (list) => {
for (const { node: cur, capture} of list) {
if (evt._stop) return;
const ls = (cur._listeners[type] || []).filter((l) => l.capture === capture);
for (const l of ls) {
if (l.once) cur.removeEventListener(type, l.fn);
l.fn(evt);
if (evt._stop) return;
}
}
};
run([...path].reverse().map((x) => ({ node: x, capture: true})));
run(path.map((x) => ({ node: x, capture: false})));
return evt;
}

async function flush(times = 60) {
for (let i = 0; i < times; i++) await new Promise((r) => setImmediate(r));
// 真实等待一轮：源码里 later(...,0) 的 setTimeout 不保证被 setImmediate 轮次等到
//（导入成功后连关下层弹窗就是 0ms 定时器，曾偶发 flaky）
await new Promise((r) => setTimeout(r, 2));
for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

/* ---------- 假酒馆助手 API ---------- */

const books = {
'江湖书': [
{ uid: 1, name: 'NPC-徐渭', content: '徐渭，二十七岁，冷漠剑客。性格孤僻，外貌清瘦，佩剑霜白。', enabled: true, strategy: { keys: ['徐渭', '渭哥']}},
{ uid: 2, name: '青云城', content: '青云城位于大陆东部，人口三万，建筑多为青砖，街道宽阔。', enabled: true, strategy: { keys: ['青云城']}},
{ uid: 3, name: '灵气规则', content: '灵气复苏，修炼分九境。', enabled: true, strategy: { keys: ['灵气']}},
],
'聊天书': [
{ uid: 1, name: '柳娘', content: '柳娘是云来客栈的老板娘，性格爽利，声音清脆，穿着素色衣裙。', enabled: true, strategy: { keys: ['柳娘']}},
{ uid: 2, name: '杜衡', content: '杜衡，性格沉稳，外貌儒雅，是退隐的御医。', enabled: false, strategy: { keys: ['杜衡']}},
],
};

const chat = [
{ message_id: 0, name: '旁白', role: 'assistant', message: '\u3010沈砚\u3011你终于来了。'},
{ message_id: 1, name: '林澈', role: 'assistant', message: '柳娘：“客官里边请。”'},
{ message_id: 2, name: '阿宁', role: 'user', message: '徐渭：“好。”'},
{ message_id: 3, name: '林澈', role: 'assistant', message: '一个叫阿棠的卖花女走过。\n阿棠：“买花吗？”'},
{ message_id: 4, name: '林澈', role: 'assistant', message: '林澈：“走吧。”\n阿宁：“嗯。”'},
];

const tables = { global: {}, character: {}};
const saves = [];
const eventHandlers = {};
let scriptButtons = null;

const TavernHelper = {
getVariables: (opt) => tables[opt && opt.type === 'character'? 'character': 'global'],
insertOrAssignVariables: async (vars, opt) => {
const key = opt && opt.type === 'character'? 'character': 'global';
const copy = JSON.parse(JSON.stringify(vars));
Object.assign(tables[key], copy);
saves.push({ type: key, vars: copy});
},
deleteVariable: async () => {},
getTavernVersion: () => '1.19.1',
getTavernHelperVersion: () => '4.13.1',
getCurrentCharacterName: () => '林澈',
getCurrentPersonaName: () => '阿宁',
getCharWorldbookNames: async () => ({ primary: '江湖书', additional: []}),
getChatWorldbookName: async () => '聊天书',
getGlobalWorldbookNames: () => [],
getWorldbook: async (name) => books[name] || [],
getCharacter: () => ({ first_messages: ['\u3010沈砚\u3011你终于来了。\n林澈：“走吧。”']}),
getLastMessageId: () => 4,
getChatMessages: (range) => {
if (typeof range === 'number') return chat.filter((m) => m.message_id === range);
const m = String(range).match(/^(\d+)-(\d+)$/);
if (!m) throw new Error(`意外的聊天范围：${range}`);
return chat.filter((x) => x.message_id >= Number(m[1]) && x.message_id <= Number(m[2]));
},
// v1.4.0：酒馆 files（4.12+）与静默生成。files 存 base64 解码后的文本，方便断言
uploadTavernFile: async (filename, base64) => {
const text = Buffer.from(base64, 'base64').toString('utf8');
tavernFiles[filename] = text;
uploadLog.push({ filename, text });
// 实机返回值是带目录的路径（2026-12-19 实机确认），不是裸文件名
return '/user/files/' + filename;
},
getTavernFile: async (path) => {
// 实机口径（2026-12-19 本地酒馆实测）：就是 fetch(path)，裸文件名 404，
// 必须传 /user/files/<文件名>
const m = String(path).match(/^\/user\/files\/([^/]+)$/);
const filename = m ? m[1] : null;
if (!filename || !(filename in tavernFiles)) return { ok: false, status: 404, json: async () => { throw new Error('not found'); } };
const text = tavernFiles[filename];
return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text };
},
deleteTavernFile: async (filename) => {
// 实机口径：酒馆助手拼 /users/files/<文件名>，存档目录是 user/files（单数），
// 裸文件名被服务端 Invalid path 拒绝；../../user/files/<文件名> 归一化后可通
const m = String(filename).match(/^\.\.\/\.\.\/user\/files\/([^/]+)$/);
if (!m) throw new Error('Invalid path');
const had = m[1] in tavernFiles;
delete tavernFiles[m[1]];
return had;
},
generateRaw: async (config) => {
generateLog.push(config);
return '["徐渭","白芷","林澈","阿宁"]';
},
};

const tavernFiles = {};
const uploadLog = [];
const generateLog = [];

/** 已启动的假酒馆沙箱；下一个场景开新面板前统一卸载，模拟真实页面 pagehide */
const bootedSandboxes = [];

function makeSandbox() {
const doc = makeDoc();
const sandbox = {
console,
Event: class { constructor(type, opts) { this.type = type; this.bubbles = !!(opts && opts.bubbles); } },
setTimeout, clearTimeout, setInterval, clearInterval,
Date, Math, JSON, Promise, Number, String, Array, Object, Set, Map, RegExp, Error,
crypto: require('crypto').webcrypto,
document: doc,
innerWidth: 1280,
innerHeight: 800,
navigator: { clipboard: { writeText: async () => {}}},
toastr: { success() {}, warning() {}, error() {}, info() {}},
TavernHelper,
tavern_events: { CHAT_CHANGED: 'chat_id_changed'},
appendInexistentScriptButtons: (btns) => { scriptButtons = btns;},
getButtonEvent: (name) => `btn:${name}`,
eventOn: (ev, fn) => { eventHandlers[ev] = fn;},
getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)'}),
addEventListener: (t, fn, o) => doc._root.addEventListener(t, fn, o),
removeEventListener: (t, fn) => doc._root.removeEventListener(t, fn),
};
sandbox.window = sandbox;
sandbox.parent = sandbox;
sandbox.globalThis = sandbox;
sandbox.$ = (arg) => {
if (typeof arg === 'function') { arg(); return undefined;}
return { on() {}, off() {}};
};
bootedSandboxes.push(sandbox);
return { sandbox, doc};
}

/** 卸载上一个场景的实例：清计时器，防旧实例的自动备份定时器在后续场景写共享假数据 */
function disposeBootedSandboxes() {
for (const sb of bootedSandboxes.splice(0)) {
try {
if (typeof sb.__RPT_PAGEHIDE_HANDLER__ === 'function') sb.__RPT_PAGEHIDE_HANDLER__();
else if (sb.__RPT_ACTIVE_TOKEN__ && typeof sb.__RPT_ACTIVE_TOKEN__.dispose === 'function') sb.__RPT_ACTIVE_TOKEN__.dispose();
} catch (e) { /* 清理失败不影响后续断言 */ }
}
}

/* ---------- 驱动流程 ---------- */

async function main() {
const { sandbox, doc} = makeSandbox();
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: '企鹅提词板.js'});
await flush();

check('启动: 脚本按钮已注册', scriptButtons && scriptButtons[0] && scriptButtons[0].name, '企鹅提词板');
check('启动: 按钮事件已绑定', typeof eventHandlers['btn:企鹅提词板'], 'function');

// 开面板
eventHandlers['btn:企鹅提词板']();
await flush(10);
const panel = doc.getElementById('rpt-panel');
check('面板: 已打开',!!panel &&!panel.classList.contains('rpt-hidden'), true);

// 点批量导入
const importBtn = panel.querySelector('[data-act="import"]');
fire(importBtn, 'click');
await flush();

const mask = doc.querySelector('.rpt-modal-mask');
check('弹窗: 已打开',!!mask, true);
const tabs = mask.querySelectorAll('.rpt-tab');
check('弹窗: 三个页签', tabs.map((t) => t.textContent), ['NPC列表', '从世界书导入', '批量粘贴']);
check('弹窗: 默认 NPC 页签', tabs[0].classList.contains('rpt-active'), true);

const items = mask.querySelectorAll('.rpt-check-item');
const names = items.map((it) => it.querySelector('.rpt-check-name').textContent);
check('扫描: 找到六个候选（含低可信地点）', items.length, 6);
check('扫描: 含停用的世界书 NPC', names.some((n) => n.startsWith('杜衡') && n.includes('世界书已停用')), true);
check('扫描: 徐渭排第一', names[0].startsWith('徐渭'), true);
check('扫描: 含聊天书 NPC', names.some((n) => n.startsWith('柳娘')), true);
check('扫描: 含开场白 NPC', names.some((n) => n.startsWith('沈砚')), true);
check('扫描: 含聊天新 NPC', names.some((n) => n.startsWith('阿棠')), true);
check('扫描: 地点低可信保留', names.some((n) => n.startsWith('青云城') && n.includes('低可信')), true);
check('扫描: 主角色被排除', names.some((n) => n.startsWith('林澈')), false);
check('扫描: 人设被排除', names.some((n) => n.startsWith('阿宁')), false);
check('扫描: 徐渭带世界书与聊天标签', names[0].includes('世界书') && names[0].includes('聊天·第2楼'), true);
check('扫描: 阿棠带登场楼层', names.find((n) => n.startsWith('阿棠')).includes('聊天·第3楼'), true);

const hint = mask.querySelector('.rpt-hint').textContent;
check('扫描: 汇总文案', hint.includes('已成功扫描 2 本世界书、5 条聊天记录'), true);

const boxes = items.map((it) => it.querySelector('input'));
const duhengIdx = names.findIndex((n) => n.startsWith('杜衡'));
check('勾选: 高可信默认勾选', boxes.every((b, i) => i === duhengIdx || names[i].startsWith('青云城') || b.checked), true);
check('勾选: 低可信地点不自动勾', boxes[names.findIndex((n) => n.startsWith('青云城'))].checked, false);
check('勾选: 停用条目不自动勾', boxes[duhengIdx].checked, false);

// 取消勾选阿棠
const atangIdx = names.findIndex((n) => n.startsWith('阿棠'));
boxes[atangIdx].checked = false;
fire(boxes[atangIdx], 'change');
const status = mask.querySelectorAll('.rpt-hint').map((h) => h.textContent).join(' ');
check('勾选: 状态更新为已选 3 个', status.includes('已选 3 个'), true);

// 导入
const importNpcBtn = mask.querySelectorAll('.rpt-btn').find((b) => b.textContent === '导入所选NPC');
fire(importNpcBtn, 'click');
await flush();

check('导入: 弹窗已关闭', doc.querySelector('.rpt-modal-mask'), null);
const cardSave = saves.filter((s) => s.type === 'character').pop();
const saved = cardSave.vars['企鹅提词板'];
check('导入: 落盘三条', saved.entries.map((e) => e.title), ['徐渭', '柳娘', '沈砚']);
const xuwei = saved.entries.find((e) => e.title === '徐渭');
check('导入: 世界书来源保持旧形态', xuwei.source.type, 'worldbook');
check('导入: 描述带出处', xuwei.desc.includes('世界书「江湖书」'), true);
check('导入: 注入内容', xuwei.content, '徐渭：“|”');
const shenyan = saved.entries.find((e) => e.title === '沈砚');
check('导入: 聊天来源标记', shenyan.source.type, 'npc');
check('导入: 世界书导入记录同步', saved.importedWorldbookEntries['江湖书'].includes('NPC-徐渭'), true);
check('导入: 聊天书导入记录同步', saved.importedWorldbookEntries['聊天书'].includes('柳娘'), true);
check('导入: 面板列表已刷新', panel.querySelectorAll('.rpt-item').length, 3);

// 重新打开：已导入的不再出现，只剩阿棠
fire(importBtn, 'click');
await flush();
const mask2 = doc.querySelector('.rpt-modal-mask');
const items2 = mask2.querySelectorAll('.rpt-check-item');
check('重扫: 只剩未导入的三个', items2.length, 3);
const names2 = items2.map((it) => it.querySelector('.rpt-check-name').textContent);
check('重扫: 剩下阿棠与杜衡', names2.some((n) => n.startsWith('阿棠')) && names2.some((n) => n.startsWith('杜衡')), true);
const hint2 = mask2.querySelector('.rpt-hint').textContent;
check('重扫: 提示已跳过已导入', hint2.includes('已跳过'), true);

// 切到旧世界书页签：已导入的世界书 NPC 不重复列出，地点条目仍可导入
const wbTab = mask2.querySelectorAll('.rpt-tab').find((t) => t.dataset.mode === 'worldbook');
fire(wbTab, 'click');
await flush();
const wbNames = mask2.querySelector('[data-pane="worldbook"]').querySelectorAll('.rpt-check-item').map((it) => it.querySelector('.rpt-check-name').textContent);
check('旧页签: 已导入 NPC 不重复', wbNames.some((n) => n === 'NPC-徐渭' || n === '柳娘'), false);
check('旧页签: 地点条目仍在', wbNames.includes('青云城'), true);

// 群聊场景（v1.3.3 回归）：当前角色名为空时，群成员靠 SillyTavern.getContext 排除
const cancelBtn = mask2.querySelector('[data-pane="worldbook"]').querySelectorAll('.rpt-btn').find((b) => b.textContent === '取消');
fire(cancelBtn, 'click');
await flush();
check('群聊: 弹窗已关闭', doc.querySelector('.rpt-modal-mask'), null);
TavernHelper.getCurrentCharacterName = () => '';
sandbox.SillyTavern = {
getContext: () => ({
groupId: 'g1',
groups: [{ id: 'g1', members: ['林澈.png', '沈砚.png']}],
characters: [
{ avatar: '林澈.png', name: '林澈'},
{ avatar: '沈砚.png', name: '沈砚'},
],
}),
};
chat.splice(0, chat.length,
{ message_id: 0, name: '沈砚', role: 'assistant', message: '沈砚：“我先到了。”'},
{ message_id: 1, name: '林澈', role: 'assistant', message: '林澈：“走吧。”'},
{ message_id: 2, name: '阿宁', role: 'user', message: '徐渭：“好。”'},
{ message_id: 3, name: '沈砚', role: 'assistant', message: '阿棠：“买花吗？”'},
{ message_id: 4, name: '林澈', role: 'assistant', message: '柳娘：“客官里边请。”'},
);
fire(importBtn, 'click');
await flush();
const mask3 = doc.querySelector('.rpt-modal-mask');
const items3 = mask3.querySelectorAll('.rpt-check-item');
const names3 = items3.map((it) => it.querySelector('.rpt-check-name').textContent);
check('群聊: 成员林澈被排除', names3.some((n) => n.startsWith('林澈')), false);
check('群聊: 成员沈砚被排除', names3.some((n) => n.startsWith('沈砚')), false);
check('群聊: 非成员阿棠保留', names3.some((n) => n.startsWith('阿棠')), true);
check('群聊: 只剩阿棠杜衡与低可信地点', items3.length, 3);
TavernHelper.getCurrentCharacterName = () => '林澈';
}

/* ---------- 以下场景各起一个全新的假酒馆，互不串数据 ---------- */

/** 清掉上一个场景留下的条目与落盘记录 */
function resetData() {
tables.global = {};
tables.character = {};
saves.length = 0;
}

/** 起一个全新的假酒馆并打开面板；beforeRun 用来在脚本启动前改沙箱里的东西 */
async function bootPanel(beforeRun) {
disposeBootedSandboxes();
const { sandbox, doc} = makeSandbox();
if (beforeRun) beforeRun({ sandbox, doc});
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: '企鹅提词板.js'});
await flush();
eventHandlers['btn:企鹅提词板']();
await flush(10);
return { sandbox, doc, panel: doc.getElementById('rpt-panel')};
}

const btnByText = (root, text) => root.querySelectorAll('.rpt-btn').find((b) => b.textContent === text);
const modalOf = (doc) => doc.querySelectorAll('.rpt-modal-mask').find((m) => m.style.display !== 'none') || null;
/** 等真实时间：flush 只排空微任务与 setImmediate，等不到脚本里的 setTimeout */
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/* ---------- 旧世界书页签：不同世界书里的同名条目要能分开勾 ---------- */

async function worldbookTabScenario() {
// 主世界书和附加世界书各有一条「徐渭」：勾选状态按候选各记各的，
// 否则勾一个等于勾两个，导入出两条重复条目
books['甲书'] = [
{ uid: 1, name: '徐渭', content: '甲书里的徐渭，冷漠剑客。', enabled: true},
{ uid: 2, name: '青云城', content: '城池设定。', enabled: true},
];
books['乙书'] = [{ uid: 1, name: '徐渭', content: '乙书里的徐渭，话痨书生。', enabled: true}];
const origBinds = TavernHelper.getCharWorldbookNames;
TavernHelper.getCharWorldbookNames = async () => ({ primary: '甲书', additional: ['乙书']});
resetData();

const { doc, panel} = await bootPanel();
fire(panel.querySelector('[data-act="import"]'), 'click');
await flush();
const mask = modalOf(doc);
fire(mask.querySelectorAll('.rpt-tab').find((t) => t.dataset.mode === 'worldbook'), 'click');
await flush();

const wbPane = mask.querySelector('[data-pane="worldbook"]');
const items = () => wbPane.querySelectorAll('.rpt-check-item');
const previewOf = (item) => item.querySelector('.rpt-check-preview').textContent;
check('世界书页签: 两本书的同名条目都列出', items().map(previewOf).filter((p) => p.includes('徐渭')).length, 2);

// 只勾甲书那条，再触发一次重绘（过滤框输入后 120ms 重绘），看勾选有没有串到乙书那条上
const jiaBox = items().find((item) => previewOf(item).startsWith('甲书')).querySelector('input');
jiaBox.checked = true;
fire(jiaBox, 'change');
fire(wbPane.querySelector('.rpt-input'), 'input');
await new Promise((r) => setTimeout(r, 200));
check('世界书页签: 重绘后只勾了点过的那一条', items().filter((item) => item.querySelector('input').checked).map(previewOf), ['甲书里的徐渭，冷漠剑客。']);

fire(btnByText(wbPane, '导入所选'), 'click');
await flush();
const saved = saves.filter((s) => s.type === 'character').pop().vars['企鹅提词板'];
check('世界书页签: 只导入一条', saved.entries.map((e) => [e.title, e.source.worldbook]), [['徐渭', '甲书']]);
check('世界书页签: 弹窗已关闭', modalOf(doc), null);

delete books['甲书'];
delete books['乙书'];
TavernHelper.getCharWorldbookNames = origBinds;
}

/* ---------- 弹窗文案：不能出现没渲染的 Markdown 粗体标记 ---------- */

async function dialogTextScenario() {
tables.global = { '企鹅提词板': { version: 1, entries: [{ id: 'g1', title: '旧条目', desc: '', content: '甲：“|”'}], importedWorldbookEntries: {}}};
tables.character = { '企鹅提词板': { version: 1, entries: [{ id: 'c1', title: '本卡条目', desc: '', content: '乙：“|”'}], importedWorldbookEntries: {}}};
saves.length = 0;

const { doc, panel} = await bootPanel();
fire(panel.querySelector('[data-act="settings"]'), 'click');
const settings = modalOf(doc);
check('文案: 设置弹窗没有裸露的 ** 标记', settings.textContent.includes('**'), false);
check('文案: 本卡池风险说明是真加粗', settings.querySelectorAll('b').map((b) => b.textContent), ['角色卡自己', '更新或替换角色卡会让本卡条目变成新卡里的内容']);

fire(btnByText(settings, '清空数据…'), 'click');
await flush();
const clear = modalOf(doc);
check('文案: 清空数据弹窗没有裸露的 ** 标记', clear.textContent.includes('**'), false);
check('文案: 清空数据里的强调是真加粗', clear.querySelectorAll('b').map((b) => b.textContent), ['不可撤销', '当前打开的那张卡']);

// 点「清空通用池」→ 点一次「继续」，第二次确认框的正文也不能带星号
// （清空按钮是关掉弹窗后隔一个定时器才弹确认框的，flush 等不到，要等真实时间）
fire(btnByText(clear, '清空通用池'), 'click');
await tick();
fire(btnByText(modalOf(doc), '继续'), 'click');
await flush();
const second = modalOf(doc);
check('文案: 第二次确认框已弹出', second.querySelector('h3').textContent, '清空 「通用」池（第 2/3 次确认）');
check('文案: 第二次确认框没有裸露的 ** 标记', second.textContent.includes('**'), false);
check('文案: 第二次确认框强调全部删除', second.querySelectorAll('b').map((b) => b.textContent), ['全部删除']);

fire(btnByText(second, '取消'), 'click');
await flush();
check('文案: 取消后条目原样保留', tables.global['企鹅提词板'].entries.map((e) => e.title), ['旧条目']);
}

/* ---------- 复制日志：失败不能报成功 ---------- */

async function copyLogsScenario() {
resetData();
// 手机用 http 访问酒馆时页面没有 clipboard 接口，只能走 execCommand；两条通道都失败要如实报失败
let successToasts = 0;
const { panel} = await bootPanel(({ sandbox, doc: fakeDoc}) => {
sandbox.navigator.clipboard = undefined;
fakeDoc.execCommand = () => false;
sandbox.toastr.success = () => { successToasts++; };
});
fire(panel.querySelector('[data-act="copyLogs"]'), 'click');
await flush();
check('复制日志: 失败时状态栏报失败', panel.querySelector('.rpt-status').textContent, '日志复制失败，请手动复制');
check('复制日志: 失败时不弹成功提示', successToasts, 0);

// 异步通道拒绝 + execCommand 失败：成功提示不能先发（v1.3.4 前的 bug 是 success toast 与失败状态并存）
resetData();
successToasts = 0;
const asyncFail = await bootPanel(({ sandbox, doc: fakeDoc}) => {
sandbox.navigator.clipboard = { writeText: () => Promise.reject(new Error('denied')) };
fakeDoc.execCommand = () => false;
sandbox.toastr.success = () => { successToasts++; };
});
fire(asyncFail.panel.querySelector('[data-act="copyLogs"]'), 'click');
await flush();
check('复制日志: 异步失败时状态栏报失败', asyncFail.panel.querySelector('.rpt-status').textContent, '日志复制失败，请手动复制');
check('复制日志: 异步失败时不弹成功提示', successToasts, 0);

// 对照组：剪贴板正常时成功提示照常出现
resetData();
successToasts = 0;
const okCase = await bootPanel(({ sandbox}) => {
sandbox.toastr.success = () => { successToasts++; };
});
fire(okCase.panel.querySelector('[data-act="copyLogs"]'), 'click');
await flush();
check('复制日志: 成功时状态栏报成功', okCase.panel.querySelector('.rpt-status').textContent, '日志已复制到剪贴板');
check('复制日志: 成功时弹成功提示', successToasts, 1);
}

/* ---------- 导入 JSON：文件内部重名的条目不能悄悄丢 ---------- */

async function importJsonScenario() {
resetData();
const { doc, panel} = await bootPanel();
fire(panel.querySelector('[data-act="settings"]'), 'click');
fire(btnByText(modalOf(doc), '导入条目…'), 'click');

// 导出文件里通用池和本卡池各有一条「徐渭」，选「全部导入通用池」时两条都要留下
modalOf(doc).querySelector('.rpt-textarea').value = JSON.stringify({
__企鹅提词板__: true, version: 1, cardName: '某张卡',
global: [{ id: 'a1', title: '徐渭', desc: '', content: '徐渭：“|”'}],
card: [{ id: 'b1', title: '徐渭', desc: '', content: '徐渭（本卡）：“|”'}],
});
fire(btnByText(modalOf(doc), '下一步'), 'click');
await flush();
const confirmMask = modalOf(doc);
const target = confirmMask.querySelector('select');
target.value = 'global';
fire(target, 'change');
check('导入JSON: 计划摘要写明两条都导入', confirmMask.textContent.includes('将导入：通用池 2 条，本卡池 0 条。'), true);

fire(btnByText(confirmMask, '确认导入'), 'click');
await flush();
check('导入JSON: 成功后回到设置弹窗', modalOf(doc).querySelector('h3').textContent, '设置');
const saved = saves.filter((s) => s.type === 'global').pop().vars['企鹅提词板'];
check('导入JSON: 文件内重名的两条都保留', saved.entries.map((e) => e.title), ['徐渭', '徐渭 2']);
check('导入JSON: 两条内容各自原样', saved.entries.map((e) => e.content), ['徐渭：“|”', '徐渭（本卡）：“|”']);
}

/* ---------- 改名前存的条目：旧键下的数据要自动接到新键下 ---------- */

async function legacyKeyScenario() {
resetData();
// v1.3.1 及更早把条目存在「角色提词器」下，v1.0.0 存在「角色名注入」下。
// 两个池各自记着自己是从哪个旧键读出来的，保存后也只清掉那一个；
// 两个旧键都在时取较新的那个（更早的那个是上次没清掉的残留，不碰）
tables.global = {
'角色名注入': { version: 1, entries: [{ id: 'g0', title: '更早的通用条目', desc: '', content: '丙：“|”'}], importedWorldbookEntries: {}},
'角色提词器': { version: 1, entries: [{ id: 'g1', title: '旧通用条目', desc: '', content: '甲：“|”'}], importedWorldbookEntries: {}, settings: { theme: 'dark' }},
};
tables.character = { '角色名注入': { version: 1, entries: [{ id: 'c1', title: '更早的本卡条目', desc: '', content: '乙：“|”'}], importedWorldbookEntries: {}}};
const origDelete = TavernHelper.deleteVariable;
const deleted = [];
TavernHelper.deleteVariable = async (name, opt) => {
const key = opt && opt.type === 'character'? 'character': 'global';
deleted.push(`${key}:${name}`);
delete tables[key][name];
};

try {
const { doc, panel} = await bootPanel();
const titlesOf = (root) => root.querySelectorAll('.rpt-item-title').map((t) => t.textContent);
check('旧键: 本卡池的旧条目照常显示', titlesOf(panel), ['更早的本卡条目']);
check('旧键: 没写盘之前不动旧键', deleted, []);

// 本卡池：新建一条，触发保存
fire(panel.querySelector('[data-act="add"]'), 'click');
await flush();
const editor = modalOf(doc);
editor.querySelectorAll('.rpt-input')[0].value = '新条目';
fire(btnByText(editor, '保存'), 'click');
await flush();
const cardSaved = saves.filter((s) => s.type === 'character').pop().vars['企鹅提词板'];
check('旧键: 本卡池连同旧条目一起存到新键', cardSaved.entries.map((e) => e.title), ['更早的本卡条目', '新条目']);
check('旧键: 本卡池只清掉自己接管的那个旧键', deleted, ['character:角色名注入']);

// 通用池：隐藏悬浮球会保存设置，顺带落盘
fire(doc.getElementById('rpt-ball'), 'contextmenu');
await flush();
const globalSaved = saves.filter((s) => s.type === 'global').pop().vars['企鹅提词板'];
check('旧键: 通用池取较新的旧键，条目和设置一起存到新键', [globalSaved.entries.map((e) => e.title), globalSaved.settings.theme], [['旧通用条目'], 'dark']);
check('旧键: 通用池只清掉自己接管的那个旧键', deleted, ['character:角色名注入', 'global:角色提词器']);
check('旧键: 通用池里只剩新键和没接管的残留键', Object.keys(tables.global), ['角色名注入', '企鹅提词板']);
} finally {
TavernHelper.deleteVariable = origDelete;
}
}

/* ---------- v1.4.0：分组/置顶/快捷键/键盘注入/占位符/删除撤销/备份恢复/AI ---------- */

async function v140Scenario() {
resetData();
for (const k of Object.keys(tavernFiles)) delete tavernFiles[k];
uploadLog.length = 0;
generateLog.length = 0;
TavernHelper.getCurrentCharacterName = () => '林澈';
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { aiNpcExtract: true }, entries: [
{ id: 'a', title: '甲', desc: '', content: '甲：“|”', group: 'NPC', useCount: 1, lastUsedAt: 100 },
{ id: 'b', title: '乙', desc: '', content: '乙：“|”', group: '预设' },
{ id: 'c', title: '丙', desc: '', content: '丙：“|”' },
{ id: 'd', title: '丁', desc: '', content: '{{char}}对{{user}}说：“|”', group: 'NPC' },
]}};
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}}};

const { doc, panel } = await bootPanel();
// 酒馆输入框（注入目标）
const ta = doc.createElement('textarea');
ta.id = 'send_textarea';
ta.value = '';
ta.selectionStart = 0;
ta.selectionEnd = 0;
ta.dispatchEvent = () => true;
ta.setSelectionRange = (s, e) => { ta.selection = [s, e]; };
doc.body.appendChild(ta);

// 切到通用池
fire(panel.querySelector('.rpt-tab[data-pool="global"]'), 'click');
await flush();
const titles = () => panel.querySelectorAll('.rpt-item-title').map((t) => t.textContent.replace(/NPC|预设/g, ''));
check('v140: 通用池四条', titles(), ['甲', '乙', '丙', '丁']);
const chips = () => panel.querySelectorAll('.rpt-chip');
check('v140: 分组 chips 出现', chips().map((c) => c.textContent), ['全部 4', '预设 1', 'NPC 2', '未分组 1']);
fire(chips().find((c) => c.textContent.startsWith('NPC')), 'click');
await flush();
check('v140: 按 NPC 分组筛选', titles(), ['甲', '丁']);
fire(chips().find((c) => c.textContent.startsWith('全部')), 'click');
await flush();
check('v140: 回到全部', titles().length, 4);

// 置顶乙 → 排到最前并落盘
const itemOf = (title) => panel.querySelectorAll('.rpt-item').find((it) => it.querySelector('.rpt-item-title').textContent.startsWith(title));
fire(itemOf('乙').querySelector('[data-act="pin"]'), 'click');
await flush();
check('v140: 置顶后排最前', titles(), ['乙', '甲', '丙', '丁']);
check('v140: 置顶已落盘', tables.global['企鹅提词板'].entries.find((e) => e.title === '乙').pinned, true);

// 编辑弹窗里能看到分组
fire(itemOf('甲').querySelector('[data-act="edit"]'), 'click');
await flush();
const editor = modalOf(doc);
check('v140: 编辑弹窗分组字段', editor.querySelectorAll('.rpt-input').map((i) => i.attrs.value), ['甲', '', 'NPC']);
fire(btnByText(editor, '取消'), 'click');
await flush();

// 快捷键 Alt+P 关/开（快速连按也要生效）
fire(doc.body, 'keydown', { key: 'p', altKey: true });
check('v140: Alt+P 关闭面板', panel.classList.contains('rpt-hidden'), true);
fire(doc.body, 'keydown', { key: 'p', altKey: true });
check('v140: Alt+P 重新打开', panel.classList.contains('rpt-hidden'), false);
fire(doc.body, 'keydown', { key: 'p' });
check('v140: 单按 P 不误触', panel.classList.contains('rpt-hidden'), false);

// 键盘导航：选中态跟随条目（置顶重排后仍选着甲），↓ 到丙、↑ 回甲，Enter 注入
const search = panel.querySelector('.rpt-search');
const selectedTitle = () => panel.querySelector('.rpt-item.rpt-selected').querySelector('.rpt-item-title').textContent;
check('v140: 选中态跟随条目', selectedTitle().startsWith('甲'), true);
fire(search, 'keydown', { key: 'ArrowDown' });
check('v140: ↓ 选到丙', selectedTitle().startsWith('丙'), true);
fire(search, 'keydown', { key: 'ArrowUp' });
check('v140: ↑ 回到甲', selectedTitle().startsWith('甲'), true);
fire(search, 'keydown', { key: 'Enter' });
await flush();
check('v140: Enter 注入甲', ta.value, '甲：“”');
check('v140: 注入光标在引号中间', ta.selection, [3, 3]);
check('v140: 注入后自动收起', panel.classList.contains('rpt-hidden'), true);
check('v140: 使用次数已记录', tables.global['企鹅提词板'].entries.find((e) => e.title === '甲').useCount, 2);

// 占位符展开：点丁
fire(doc.body, 'keydown', { key: 'p', altKey: true });
await flush();
fire(itemOf('丁'), 'click');
await flush();
check('v140: {{char}}/{{user}} 展开', ta.value, '甲：“”\n林澈对阿宁说：“”');

// 删除丙 → 撤销条 → 撤销恢复原位
fire(doc.body, 'keydown', { key: 'p', altKey: true });
await flush();
fire(itemOf('丙').querySelector('[data-act="del"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '删除'), 'click');
await flush();
check('v140: 删除后剩三条', titles(), ['乙', '甲', '丁']);
check('v140: 撤销条出现', panel.querySelector('.rpt-undo').classList.contains('rpt-collapsed'), false);
fire(panel.querySelector('[data-act="undoDelete"]'), 'click');
await flush();
check('v140: 撤销恢复原位', titles(), ['乙', '甲', '丙', '丁']);

// 立即备份 → 删丙 → 从备份恢复
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '立即备份'), 'click');
await flush();
check('v140: 备份文件已上传', 'penguin-cue-card-backup.json' in tavernFiles, true);
const backupData = JSON.parse(tavernFiles['penguin-cue-card-backup.json']);
check('v140: 备份含两池与标记', [backupData.__企鹅提词板备份__, backupData.global.length, backupData.card.length], [true, 4, 0]);
check('v140: 备份文件名已记录', tables.global['企鹅提词板'].settings.backupFileName, 'penguin-cue-card-backup.json');
fire(btnByText(modalOf(doc), '取消'), 'click');
await flush();

fire(itemOf('丙').querySelector('[data-act="del"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '删除'), 'click');
await flush();
check('v140: 恢复前丙已删', titles().includes('丙'), false);

fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '从备份恢复…'), 'click');
await flush();
check('v140: 恢复确认框', modalOf(doc).querySelector('h3').textContent, '从备份恢复');
fire(btnByText(modalOf(doc), '确认恢复'), 'click');
await flush();
check('v140: 恢复后丙回来', titles(), ['乙', '甲', '丙', '丁']);
check('v140: 恢复前另存了 prerestore', 'penguin-cue-card-backup-prerestore.json' in tavernFiles, true);

// AI 辅助提取：白芷是 AI 新名字，默认不勾选；林澈/阿宁被排除
fire(panel.querySelector('[data-act="import"]'), 'click');
await flush();
const mask = modalOf(doc);
const aiBtn = mask.querySelectorAll('.rpt-btn').find((b) => b.textContent.includes('AI 辅助提取'));
check('v140: AI 按钮出现（设置已开启）', !!aiBtn, true);
fire(aiBtn, 'click');
await flush();
check('v140: AI 用静默生成', generateLog.length > 0 && generateLog[0].should_silence, true);
const aiItems = mask.querySelectorAll('.rpt-check-item');
const baizhi = aiItems.find((it) => it.querySelector('.rpt-check-name').textContent.startsWith('白芷'));
check('v140: AI 新名字并入候选', !!baizhi, true);
check('v140: AI 候选带 AI 标签', baizhi.querySelector('.rpt-check-name').textContent.includes('AI'), true);
check('v140: AI 候选默认不勾选', baizhi.querySelector('input').checked, false);
check('v140: AI 结果排除主角色与人设', aiItems.some((it) => {
const n = it.querySelector('.rpt-check-name').textContent;
return n.startsWith('林澈') || n.startsWith('阿宁');
}), false);
fire(btnByText(mask, '取消'), 'click');
await flush();
}

/* ---------- v1.4.1：快捷键连发/备份排队取消/prerestore 失败再确认/备份补跑 ---------- */

async function v141Scenario() {
resetData();
for (const k of Object.keys(tavernFiles)) delete tavernFiles[k];
uploadLog.length = 0;
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: {}, entries: [
{ id: 'a', title: '甲', desc: '', content: '甲：“|”' },
{ id: 'b', title: '乙', desc: '', content: '乙：“|”' },
]}};
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}}};
const { doc, panel } = await bootPanel();
const ta = doc.createElement('textarea');
ta.id = 'send_textarea'; ta.value = ''; ta.selectionStart = 0; ta.selectionEnd = 0;
ta.dispatchEvent = () => true;
ta.setSelectionRange = (s2, e2) => { ta.selection = [s2, e2]; };
doc.body.appendChild(ta);
fire(panel.querySelector('.rpt-tab[data-pool="global"]'), 'click');
await flush();
const titles = () => panel.querySelectorAll('.rpt-item-title').map((t) => t.textContent);
const itemOf = (title) => panel.querySelectorAll('.rpt-item').find((it) => it.querySelector('.rpt-item-title').textContent.startsWith(title));

// 按住 Alt+P 连发：repeat 事件不开关面板
fire(doc.body, 'keydown', { key: 'p', altKey: true, repeat: true });
check('v141: Alt+P 连发不关面板', panel.classList.contains('rpt-hidden'), false);
// 按住 Enter 连发：只注入一次
const search = panel.querySelector('.rpt-search');
fire(search, 'keydown', { key: 'Enter' });
await flush();
fire(doc.body, 'keydown', { key: 'p', altKey: true });
await flush();
fire(search, 'keydown', { key: 'Enter', repeat: true });
await flush();
check('v141: Enter 连发不重复注入', tables.global['企鹅提词板'].entries.find((e) => e.title === '甲').useCount, 1);

// 先等上一场景/注入排队的自动备份都跑完，清空记录再测排队取消
await tick(1700);
uploadLog.length = 0;
// 置顶排队自动备份 → 设置里关掉自动备份 → 排队的备份不应再执行
fire(itemOf('乙').querySelector('[data-act="pin"]'), 'click');
await flush();
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
const boxes = modalOf(doc).querySelectorAll('input').filter((i) => i.attrs.type === 'checkbox');
boxes[2].checked = false;   // 自动备份开关
fire(btnByText(modalOf(doc), '保存'), 'click');
await flush();
await tick(1700);
check('v141: 关掉自动备份后排队备份不执行', uploadLog.length, 0);

// prerestore 另存失败：必须再确认，取消则不恢复
tavernFiles['penguin-cue-card-backup.json'] = JSON.stringify({
__企鹅提词板__: true, __企鹅提词板备份__: true, version: 1,
global: [{ id: 'c', title: '丙', desc: '', content: '丙：“|”' }], card: [],
});
const origUpload = TavernHelper.uploadTavernFile;
TavernHelper.uploadTavernFile = async (filename, base64) => {
if (filename.includes('prerestore')) throw new Error('disk full');
return origUpload(filename, base64);
};
try {
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '从备份恢复…'), 'click');
await flush();
fire(btnByText(modalOf(doc), '确认恢复'), 'click');
await flush();
check('v141: prerestore 失败弹再确认', modalOf(doc).querySelector('h3').textContent, '另存当前数据失败');
fire(btnByText(modalOf(doc), '取消'), 'click');
await flush();
check('v141: 取消后条目不变', titles(), ['乙', '甲']);
} finally {
TavernHelper.uploadTavernFile = origUpload;
}

// 备份进行中又有变更：结束后补跑一次，最新状态不漏备
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
const boxes2 = modalOf(doc).querySelectorAll('input').filter((i) => i.attrs.type === 'checkbox');
boxes2[2].checked = true;
fire(btnByText(modalOf(doc), '保存'), 'click');
await flush();
uploadLog.length = 0;
let releaseUpload = null;
let firstUpload = true;
TavernHelper.uploadTavernFile = (filename, base64) => {
const finish = (resolve) => {
const text = Buffer.from(base64, 'base64').toString('utf8');
tavernFiles[filename] = text;
uploadLog.push({ filename, text });
resolve('/user/files/' + filename);
};
if (!firstUpload) return new Promise((resolve) => finish(resolve));
firstUpload = false;
return new Promise((resolve) => { releaseUpload = () => finish(resolve); });
};
try {
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '立即备份'), 'click');
await flush();
fire(btnByText(modalOf(doc), '取消'), 'click');
await flush();
// 备份还没完成时取消置顶乙（触发防抖自动备份排队）
fire(itemOf('乙').querySelector('[data-act="pin"]'), 'click');
await flush();
await tick(1700);   // 防抖到期但备份还在进行中 → 记 pending
releaseUpload();
await flush();
await tick(1700);   // 补跑的防抖到期
check('v141: 备份进行中的变更会补跑', uploadLog.length >= 2, true);
const lastBackup = JSON.parse(uploadLog[uploadLog.length - 1].text);
check('v141: 补跑备份是最新状态', lastBackup.global.find((e) => e.title === '乙').pinned, false);
} finally {
TavernHelper.uploadTavernFile = origUpload;
}
}


/* ---------- 低版本环境：拒绝启动 ---------- */

async function lowVersionScenario() {
resetData();
const origTavern = TavernHelper.getTavernVersion;
const origHelper = TavernHelper.getTavernHelperVersion;
TavernHelper.getTavernVersion = () => '1.17.0';
TavernHelper.getTavernHelperVersion = () => '3.9.0';
scriptButtons = null;
try {
const { sandbox, doc } = makeSandbox();
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: '企鹅提词板.js' });
await flush();
check('低版本: 不注册脚本按钮', scriptButtons, null);
check('低版本: 不建面板', doc.getElementById('rpt-panel'), null);
} finally {
TavernHelper.getTavernVersion = origTavern;
TavernHelper.getTavernHelperVersion = origHelper;
}
}

/* ---------- v1.4.2 第一批：数据层/集成 ---------- */

async function v142LegacyDirtyScenario() {
// 旧键：较新旧键为空时不遮蔽较早旧键；重复 id 读取去重
resetData();
tables.global = {
'角色提词器': { version: 1, entries: [], importedWorldbookEntries: {} },
'角色名注入': { version: 1, entries: [{ id: 'g1', title: '更早通用', desc: '', content: '甲：“|”' }], importedWorldbookEntries: {} },
};
tables.character = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, entries: [
{ id: 'dup', title: '本卡一', desc: '', content: '甲：“|”' },
{ id: 'dup', title: '本卡二', desc: '', content: '乙：“|”' },
] } };
{
const { panel } = await bootPanel();
const ids = panel.querySelectorAll('.rpt-item').map((n) => n.dataset.id);
check('v142旧键: 重复 id 已去重', new Set(ids).size, 2);
fire(panel.querySelector('.rpt-tab[data-pool="global"]'), 'click');
await flush();
check('v142旧键: 空的较新旧键不遮蔽数据',
panel.querySelectorAll('.rpt-item-title').map((t) => t.textContent), ['更早通用']);
}
// 分池禁写：通用池脏数据只禁通用，本卡照常保存
resetData();
tables.global = { '企鹅提词板': { version: 1, entries: 'bad', importedWorldbookEntries: {}, settings: { autoBackup: false } } };
tables.character = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, entries: [
{ id: 'c1', title: '本卡条目', desc: '', content: '甲：“|”' },
] } };
{
const { doc, panel } = await bootPanel();
fire(panel.querySelector('[data-act="add"]'), 'click');
await flush();
modalOf(doc).querySelectorAll('.rpt-input')[0].value = '新本卡';
fire(btnByText(modalOf(doc), '保存'), 'click');
await flush();
check('v142分池: 本卡池脏通用时仍可保存',
tables.character['企鹅提词板'].entries.map((e) => e.title), ['本卡条目', '新本卡']);
fire(panel.querySelector('.rpt-tab[data-pool="global"]'), 'click');
await flush();
fire(panel.querySelector('[data-act="add"]'), 'click');
await flush();
modalOf(doc).querySelectorAll('.rpt-input')[0].value = '新通用';
fire(btnByText(modalOf(doc), '保存'), 'click');
await flush();
check('v142分池: 脏通用池拒绝写盘', tables.global['企鹅提词板'].entries, 'bad');
fire(btnByText(modalOf(doc), '取消'), 'click');
await flush();
}
// store version>1 拒绝写盘
resetData();
tables.global = { '企鹅提词板': { version: 2, entries: [{ id: 'f1', title: '未来条目', desc: '', content: '甲：“|”' }], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { doc, panel } = await bootPanel();
fire(panel.querySelector('.rpt-tab[data-pool="global"]'), 'click');
await flush();
fire(panel.querySelector('[data-act="add"]'), 'click');
await flush();
modalOf(doc).querySelectorAll('.rpt-input')[0].value = '不该写入';
fire(btnByText(modalOf(doc), '保存'), 'click');
await flush();
check('v142版本: version>1 不写盘',
tables.global['企鹅提词板'].entries.map((e) => e.title), ['未来条目']);
}
}

async function v142NoCardBackupScenario() {
resetData();
for (const k of Object.keys(tavernFiles)) delete tavernFiles[k];
uploadLog.length = 0;
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false }, entries: [
{ id: 'g1', title: '通用条目', desc: '', content: '甲：“|”' },
] } };
tables.character = {};
tavernFiles['penguin-cue-card-backup.json'] = JSON.stringify({
__企鹅提词板__: true, __企鹅提词板备份__: true, version: 1, cardName: '旧卡',
global: [], card: [{ id: 'c1', title: '旧本卡', desc: '', content: '乙：“|”' }],
importedWorldbookEntries: { global: {}, card: { '江湖书': ['NPC-徐渭'] } },
settings: {},
});
const origGetVars = TavernHelper.getVariables;
const origName = TavernHelper.getCurrentCharacterName;
TavernHelper.getVariables = (opt) => {
if (opt && opt.type === 'character') throw new Error('no character');
return tables.global;
};
TavernHelper.getCurrentCharacterName = () => '';
try {
const { doc, panel } = await bootPanel(({ sandbox }) => {
sandbox.SillyTavern = { getContext: () => ({ groupId: null, characterId: null, groups: [], characters: [] }) };
});
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '立即备份'), 'click');
await flush();
const payload = JSON.parse(tavernFiles['penguin-cue-card-backup.json']);
check('v142无卡备份: 合并旧备份本卡部分', payload.card.map((e) => e.title), ['旧本卡']);
check('v142无卡备份: 通用池是当前数据', payload.global.map((e) => e.title), ['通用条目']);
check('v142无卡备份: 导入记录合并', payload.importedWorldbookEntries.card, { '江湖书': ['NPC-徐渭'] });
// 旧备份不存在（404）时新建，不再误跳过
delete tavernFiles['penguin-cue-card-backup.json'];
const uploadsBefore = uploadLog.length;
fire(btnByText(modalOf(doc), '立即备份'), 'click');
await flush();
check('v142无卡备份: 404 时新建备份', uploadLog.length, uploadsBefore + 1);
check('v142无卡备份: 新备份本卡为 null', JSON.parse(tavernFiles['penguin-cue-card-backup.json']).card, null);
// 旧备份损坏（非 404）时跳过，不覆盖
tavernFiles['penguin-cue-card-backup.json'] = 'not-json';
const uploadsBefore2 = uploadLog.length;
fire(btnByText(modalOf(doc), '立即备份'), 'click');
await flush();
check('v142无卡备份: 旧备份损坏时跳过', uploadLog.length, uploadsBefore2);
check('v142无卡备份: 损坏文件未被覆盖', tavernFiles['penguin-cue-card-backup.json'], 'not-json');
} finally {
TavernHelper.getVariables = origGetVars;
TavernHelper.getCurrentCharacterName = origName;
}
}

async function v142MutateConcurrencyScenario() {
resetData();
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false }, entries: [
{ id: 'a', title: '甲', desc: '', content: '甲：“|”' },
{ id: 'b', title: '乙', desc: '', content: '乙：“|”' },
] } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
const origInsert = TavernHelper.insertOrAssignVariables;
let releaseFirst = null;
let insertCalls = 0;
TavernHelper.insertOrAssignVariables = async (vars, opt) => {
insertCalls++;
if (insertCalls === 1) {
await new Promise((resolve) => { releaseFirst = resolve; });
throw new Error('disk full');
}
return origInsert(vars, opt);
};
try {
const { panel } = await bootPanel();
fire(panel.querySelector('.rpt-tab[data-pool="global"]'), 'click');
await flush();
const itemOf = (title) => panel.querySelectorAll('.rpt-item')
.find((it) => it.querySelector('.rpt-item-title').textContent.startsWith(title));
// 并发两次置顶：第一次保存失败回滚，不得抹掉第二次
fire(itemOf('甲').querySelector('[data-act="pin"]'), 'click');
fire(itemOf('乙').querySelector('[data-act="pin"]'), 'click');
await flush(10);
releaseFirst();
await flush();
const entries = tables.global['企鹅提词板'].entries;
check('v142事务: 第一次失败已回滚', entries.find((e) => e.title === '甲').pinned, false);
check('v142事务: 第二次改动保留', entries.find((e) => e.title === '乙').pinned, true);
} finally {
TavernHelper.insertOrAssignVariables = origInsert;
}
}

async function v142ImportConflictScenario() {
resetData();
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false }, entries: [
{ id: 'g1', title: '徐渭', desc: '', content: '我的：“|”' },
] } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
const { doc, panel } = await bootPanel();
fire(panel.querySelector('[data-act="settings"]'), 'click');
fire(btnByText(modalOf(doc), '导入条目…'), 'click');
modalOf(doc).querySelector('.rpt-textarea').value = JSON.stringify({
__企鹅提词板__: true, version: 1, settings: { theme: 'dark' },
global: [
{ id: 'a1', title: '徐渭', desc: '', content: '对方一：“|”' },
{ id: 'a2', title: '徐渭', desc: '', content: '对方二：“|”' },
],
});
fire(btnByText(modalOf(doc), '下一步'), 'click');
await flush();
const confirmMask = modalOf(doc);
check('v142导入: 被忽略字段有警告', confirmMask.textContent.includes('settings'), true);
const selects = confirmMask.querySelectorAll('select[data-conflict]');
check('v142导入: 同名两条各有冲突选择', selects.length, 2);
// 第一条跳过、第二条覆盖：按索引记录，不共用键
selects[0].value = 'skip';
fire(selects[0], 'change');
selects[1].value = 'theirs';
fire(selects[1], 'change');
fire(btnByText(confirmMask, '确认导入'), 'click');
await flush();
check('v142导入: 冲突选择互不串扰',
tables.global['企鹅提词板'].entries.map((e) => e.content), ['对方二：“|”']);
}

async function v142AiScenario() {
resetData();
TavernHelper.getCurrentCharacterName = () => '林澈';
chat.splice(0, chat.length,
{ message_id: 0, name: '林澈', role: 'assistant', message: '【沈砚】你来了。' },
{ message_id: 1, name: '林澈', role: 'assistant', message: '柳娘：“客官请。”' });
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false, aiNpcExtract: true }, entries: [] } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
const origRaw = TavernHelper.generateRaw;
const genConfigs = [];
TavernHelper.generateRaw = async () => { throw new Error('raw down'); };
TavernHelper.generate = async (config) => {
genConfigs.push(config);
return '["白芷"]';
};
try {
const { doc, panel } = await bootPanel();
fire(panel.querySelector('[data-act="import"]'), 'click');
await flush();
const mask = modalOf(doc);
const aiBtn = mask.querySelectorAll('.rpt-btn').find((b) => b.textContent.includes('AI 辅助提取'));
fire(aiBtn, 'click');
await flush();
check('v142AI: generateRaw 失败降级 generate', genConfigs.length, 1);
check('v142AI: 降级传 max_chat_history 0', genConfigs[0].max_chat_history, 0);
check('v142AI: 传 generation_id', typeof genConfigs[0].generation_id, 'string');
check('v142AI: 降级结果并入',
mask.querySelectorAll('.rpt-check-name').some((n) => n.textContent.startsWith('白芷')), true);
fire(btnByText(mask, '取消'), 'click');
await flush();

// 关弹窗停止生成
let releaseGen = null;
const stopped = [];
TavernHelper.generateRaw = (config) => new Promise((resolve) => {
releaseGen = () => resolve('["不该出现"]');
genConfigs.push(config);
});
TavernHelper.stopGenerationById = (id) => { stopped.push(id); return true; };
fire(panel.querySelector('[data-act="import"]'), 'click');
await flush();
const mask2 = modalOf(doc);
fire(mask2.querySelectorAll('.rpt-btn').find((b) => b.textContent.includes('AI 辅助提取')), 'click');
await flush(10);
fire(btnByText(mask2, '取消'), 'click');
await flush(10);
check('v142AI: 关弹窗 stopGenerationById', stopped.length, 1);
check('v142AI: 停止的是本次 generation_id', stopped[0], genConfigs[genConfigs.length - 1].generation_id);
releaseGen();
await flush();
check('v142AI: 关闭后返回不弹新弹窗', modalOf(doc), null);
} finally {
TavernHelper.generateRaw = origRaw;
delete TavernHelper.generate;
delete TavernHelper.stopGenerationById;
}
}

async function v142InstanceAndReloadScenario() {
resetData();
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false }, entries: [
{ id: 'g1', title: '通用甲', desc: '', content: '甲：“|”' },
] } };
tables.character = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, entries: [
{ id: 'c1', title: '本卡乙', desc: '', content: '乙：“|”' },
] } };
const { sandbox, doc, panel } = await bootPanel();
// openPanel 重读：外部改数据后关开面板能看到
fire(doc.body, 'keydown', { key: 'p', altKey: true });
tables.global['企鹅提词板'].entries.push({ id: 'g2', title: '通用丙', desc: '', content: '丙：“|”' });
fire(doc.body, 'keydown', { key: 'p', altKey: true });
await flush();
fire(panel.querySelector('.rpt-tab[data-pool="global"]'), 'click');
await flush();
check('v142面板: 打开时重读数据',
panel.querySelectorAll('.rpt-item-title').map((t) => t.textContent), ['通用甲', '通用丙']);
// 双实例接管：同宿主再跑一份脚本，旧实例 dispose，只剩一个面板
vm.runInContext(source, sandbox, { filename: '企鹅提词板.js' });
await flush();
check('v142接管: 旧面板已摘除', doc.querySelectorAll('#rpt-panel').length, 0);
check('v142接管: 令牌存 dispose',
typeof sandbox.__RPT_ACTIVE_TOKEN__.dispose, 'function');
eventHandlers['btn:企鹅提词板']();
await flush();
check('v142接管: 新面板只有一个', doc.querySelectorAll('#rpt-panel').length, 1);
check('v142接管: 新实例可开面板',
doc.getElementById('rpt-panel').classList.contains('rpt-hidden'), false);
}

async function v142GroupWorldbookScenario() {
resetData();
books['成员书'] = [
{ uid: 1, name: '白芷', content: '白芷，性格温婉。年龄：十九。外貌：清秀。', enabled: true, strategy: { keys: ['白芷'] } },
];
const origBinds = TavernHelper.getCharWorldbookNames;
const origName = TavernHelper.getCurrentCharacterName;
TavernHelper.getCurrentCharacterName = () => '';
TavernHelper.getCharWorldbookNames = async (who) => {
if (who === '林澈') return { primary: '成员书', additional: [] };
if (who === 'current') return { primary: '江湖书', additional: [] };
return { primary: null, additional: [] };
};
chat.splice(0, chat.length,
{ message_id: 0, name: '沈砚', role: 'assistant', message: '沈砚：“我先到了。”' },
{ message_id: 1, name: '林澈', role: 'assistant', message: '林澈：“走吧。”' });
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false }, entries: [] } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
try {
const { doc, panel } = await bootPanel(({ sandbox }) => {
sandbox.SillyTavern = {
getContext: () => ({
groupId: 'g1',
groups: [{ id: 'g1', members: ['林澈.png', '沈砚.png', '不存在.png'] }],
characters: [
{ avatar: '林澈.png', name: '林澈' },
{ avatar: '沈砚.png', name: '沈砚' },
],
}),
};
});
fire(panel.querySelector('[data-act="import"]'), 'click');
await flush();
const names = modalOf(doc).querySelectorAll('.rpt-check-name').map((n) => n.textContent);
check('v142群聊: 成员绑定世界书被扫描', names.some((n) => n.startsWith('白芷')), true);
check('v142群聊: 成员仍被排除', names.some((n) => n.startsWith('林澈') || n.startsWith('沈砚')), false);
} finally {
delete books['成员书'];
TavernHelper.getCharWorldbookNames = origBinds;
TavernHelper.getCurrentCharacterName = origName;
}
}

async function v142RestoreSettingsFailScenario() {
resetData();
for (const k of Object.keys(tavernFiles)) delete tavernFiles[k];
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false, theme: 'auto' }, entries: [
{ id: 'g1', title: '旧通用', desc: '', content: '甲：“|”' },
] } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
tavernFiles['penguin-cue-card-backup.json'] = JSON.stringify({
__企鹅提词板__: true, __企鹅提词板备份__: true, version: 1,
global: [{ id: 'g2', title: '恢复通用', desc: '', content: '乙：“|”' }],
card: [], settings: { theme: 'dark', autoBackup: false },
});
const origInsert = TavernHelper.insertOrAssignVariables;
TavernHelper.insertOrAssignVariables = async (vars, opt) => {
const payload = vars['企鹅提词板'];
if (payload && payload.settings && payload.settings.theme === 'dark') {
throw new Error('settings save down');
}
return origInsert(vars, opt);
};
const toasts = [];
try {
const { doc, panel } = await bootPanel(({ sandbox }) => {
sandbox.toastr.error = (msg) => toasts.push(msg);
});
fire(panel.querySelector('.rpt-tab[data-pool="global"]'), 'click');
await flush();
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '从备份恢复…'), 'click');
await flush();
fire(btnByText(modalOf(doc), '确认恢复'), 'click');
await flush();
check('v142恢复: 通用池已恢复',
panel.querySelectorAll('.rpt-item-title').map((t) => t.textContent), ['恢复通用']);
check('v142恢复: 设置失败如实报告部分完成',
toasts.some((m) => m.includes('设置未恢复')), true);
check('v142恢复: 设置内存已回滚',
tables.global['企鹅提词板'].settings.theme, 'auto');
} finally {
TavernHelper.insertOrAssignVariables = origInsert;
}
}

async function v142UiScenario() {
resetData();
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false, theme: 'auto', autoCloseAfterInject: false }, entries: [
{ id: 'a', title: '甲', desc: '', content: '甲：“|”', group: 'NPC' },
{ id: 'b', title: '乙', desc: '', content: '乙：“|”', group: '' },
{ id: 'c', title: '丙', desc: '', content: '丙：“|”', group: 'NPC' },
] } };
tables.character = { '企鹅提词板': { version: 1, entries: [
{ id: 'd', title: '本卡丁', desc: '', content: '丁：“|”' },
], importedWorldbookEntries: {} } };
const toastOpts = [];
let darkTheme = false;
let moCallback = null;
const { sandbox, doc, panel } = await bootPanel(({ sandbox: sb, doc: fakeDoc }) => {
const ta = fakeDoc.createElement('textarea');
ta.id = 'send_textarea';
ta.value = '';
fakeDoc.body.appendChild(ta);
sb.toastr.warning = (msg, title, opts) => toastOpts.push(opts);
sb.getComputedStyle = () => ({
backgroundColor: 'rgba(0, 0, 0, 0)',
getPropertyValue: (k) => (k === '--SmartThemeBlurTintColor'
? (darkTheme ? '#111111' : '#ffffff')
: k === '--SmartThemeBodyColor' ? (darkTheme ? '#eeeeee' : '#111111') : ''),
});
sb.MutationObserver = class {
constructor(cb) { moCallback = cb; }
observe() {}
disconnect() {}
};
});
const titles = () => panel.querySelectorAll('.rpt-item-title').map((t) => t.textContent.replace(/NPC/g, ''));
const itemOf = (title) => panel.querySelectorAll('.rpt-item')
.find((it) => it.querySelector('.rpt-item-title').textContent.startsWith(title));

// aria / 焦点 / 主题变量
check('v142UI: 面板 role dialog', panel.attrs.role, 'dialog');
check('v142UI: 搜索框 aria-label', panel.querySelector('.rpt-search').attrs['aria-label'], '搜索条目');
check('v142UI: 状态 aria-live', panel.querySelector('.rpt-status').attrs['aria-live'], 'polite');
check('v142UI: 打开面板焦点进搜索框', doc.activeElement === panel.querySelector('.rpt-search'), true);
check('v142UI: CSS 变量判浅色', panel.classList.contains('rpt-light'), true);
check('v142UI: 悬浮球跟随浅色', doc.getElementById('rpt-ball').classList.contains('rpt-light'), true);
darkTheme = true;
if (moCallback) moCallback();
await tick(160);
check('v142UI: 主题变化后跟随深色', panel.classList.contains('rpt-light'), false);

fire(panel.querySelector('.rpt-tab[data-pool="global"]'), 'click');
await flush();
check('v142UI: 页签 aria-selected', panel.querySelector('.rpt-tab[data-pool="global"]').attrs['aria-selected'], 'true');
check('v142UI: 通用池三条', titles(), ['甲', '乙', '丙']);

// 搜索防抖未到时 Enter 先 flush 再注入选中条目
const search = panel.querySelector('.rpt-search');
search.value = '甲';
fire(search, 'input');
fire(search, 'keydown', { key: 'Enter' });
await flush();
check('v142UI: Enter flush 搜索', titles(), ['甲']);
check('v142UI: Enter 注入选中条目', panel.querySelector('.rpt-status').textContent.includes('已注入：甲'), true);
search.value = '';
fire(search, 'input');
await tick(160);
check('v142UI: 清空搜索恢复列表', titles(), ['甲', '乙', '丙']);

// Esc: IME 组词中不关，正常 Esc 关闭且 stopPropagation
fire(search, 'keydown', { key: 'Escape', isComposing: true });
check('v142UI: IME 组词中 Esc 不关面板', panel.classList.contains('rpt-hidden'), false);
const escEvt = fire(search, 'keydown', { key: 'Escape' });
check('v142UI: Esc 关面板', panel.classList.contains('rpt-hidden'), true);
check('v142UI: Esc 已 stopPropagation', escEvt._stop, true);

// 点击外部关闭后，脚本按钮/悬浮球主动点击立即重开（不受 400ms 防重开吞掉）
eventHandlers['btn:企鹅提词板']();
await flush(10);
fire(doc.body, 'mousedown');
check('v142UI: 点击外部关闭', panel.classList.contains('rpt-hidden'), true);
eventHandlers['btn:企鹅提词板']();
await flush(10);
check('v144: 外部关闭后脚本按钮立即重开', panel.classList.contains('rpt-hidden'), false);
fire(panel.querySelector('[data-act="close"]'), 'click');
eventHandlers['btn:企鹅提词板']();
await flush(10);
check('v142UI: 主动关闭后可立即重开', panel.classList.contains('rpt-hidden'), false);

// 置顶连点以事务内实时值翻转
const pinBtn = itemOf('甲').querySelector('[data-act="pin"]');
check('v142UI: 置顶 aria-pressed 初始', pinBtn.attrs['aria-pressed'], 'false');
fire(pinBtn, 'click');
fire(pinBtn, 'click');
await flush();
check('v142UI: 置顶连点两次回到未置顶',
tables.global['企鹅提词板'].entries.find((e) => e.title === '甲').pinned, false);

// 未分组筛选删光后自动回全部
const ungroupedChip = panel.querySelectorAll('.rpt-chip').find((c) => c.textContent.startsWith('未分组'));
check('v142UI: 未分组 chip 存在', !!ungroupedChip, true);
fire(ungroupedChip, 'click');
await flush();
check('v142UI: 未分组筛选', titles(), ['乙']);
fire(itemOf('乙').querySelector('[data-act="del"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '删除'), 'click');
await flush();
check('v142UI: 未分组删光后回全部', titles(), ['甲', '丙']);
check('v142UI: 未分组 chip 已消失',
panel.querySelectorAll('.rpt-chip').some((c) => c.textContent.startsWith('未分组')), false);
fire(panel.querySelector('[data-act="undoDelete"]'), 'click');
await flush();
check('v142UI: 撤销恢复乙', titles().includes('乙'), true);

// 设置子弹窗压栈保留表单 + toast escapeHtml + Tab 陷阱 + 脏确认
const settingsBtn = panel.querySelector('[data-act="settings"]');
doc.activeElement = settingsBtn;
fire(settingsBtn, 'click');
await flush();
let mask = modalOf(doc);
check('v142UI: 设置弹窗标题', mask.querySelector('h3').textContent, '设置');
check('v142UI: 焦点进设置弹窗', mask.contains(doc.activeElement), true);
const themeSelect = mask.querySelector('#rpt-setting-theme');
themeSelect.value = 'light';
fire(btnByText(mask, '📚 预设库'), 'click');
await flush();
mask = modalOf(doc);
check('v142UI: 子弹窗在顶层', mask.querySelector('h3').textContent, '预设库');
fire(btnByText(mask, '加入通用池'), 'click');
await flush();
check('v142UI: toast escapeHtml', toastOpts.some((o) => o && o.escapeHtml === true), true);
fire(btnByText(mask, '取消'), 'click');
await flush();
mask = modalOf(doc);
check('v142UI: 子弹窗关闭回到设置', mask.querySelector('h3').textContent, '设置');
check('v142UI: 设置表单保留未保存值', mask.querySelector('#rpt-setting-theme').value, 'light');
const focusables = mask.querySelectorAll('button,input,textarea,select')
.filter((n) => !n.disabled && n.style.display !== 'none');
doc.activeElement = focusables[focusables.length - 1];
fire(doc.activeElement, 'keydown', { key: 'Tab' });
check('v142UI: Tab 焦点陷阱回首个', doc.activeElement === focusables[0], true);
fire(btnByText(mask, '取消'), 'click');
await flush();
check('v142UI: 设置脏关闭先确认', modalOf(doc).querySelector('h3').textContent, '放弃未保存的修改？');
fire(btnByText(modalOf(doc), '继续编辑'), 'click');
await flush();
check('v142UI: 继续编辑回设置', modalOf(doc).querySelector('h3').textContent, '设置');
fire(btnByText(modalOf(doc), '取消'), 'click');
await flush();
fire(btnByText(modalOf(doc), '放弃修改'), 'click');
await flush();
check('v142UI: 放弃设置后关闭', modalOf(doc), null);
check('v142UI: 关闭弹窗焦点恢复', doc.activeElement === settingsBtn, true);

// 保存浅色后悬浮球跟随
fire(settingsBtn, 'click');
await flush();
modalOf(doc).querySelector('#rpt-setting-theme').value = 'light';
fire(btnByText(modalOf(doc), '保存'), 'click');
await flush();
check('v142UI: 保存浅色后面板浅色', panel.classList.contains('rpt-light'), true);
check('v142UI: 保存浅色后悬浮球浅色', doc.getElementById('rpt-ball').classList.contains('rpt-light'), true);

// 编辑器脏确认
fire(panel.querySelector('[data-act="add"]'), 'click');
await flush();
modalOf(doc).querySelector('#rpt-editor-title').value = '未保存条目';
fire(btnByText(modalOf(doc), '取消'), 'click');
await flush();
check('v142UI: 编辑器脏关闭先确认', modalOf(doc).querySelector('h3').textContent, '放弃未保存的修改？');
fire(btnByText(modalOf(doc), '继续编辑'), 'click');
await flush();
check('v142UI: 编辑器内容保留', modalOf(doc).querySelector('#rpt-editor-title').value, '未保存条目');
fire(btnByText(modalOf(doc), '取消'), 'click');
await flush();
fire(btnByText(modalOf(doc), '放弃修改'), 'click');
await flush();
check('v142UI: 编辑器放弃后关闭', modalOf(doc), null);

// 批量导入三 pane 保留状态
fire(panel.querySelector('[data-act="import"]'), 'click');
await flush();
mask = modalOf(doc);
const npcPane = mask.querySelector('[data-pane="npc"]');
const firstChecked = npcPane.querySelectorAll('.rpt-check-item')
.map((it) => it.querySelector('input')).find((b) => b.checked);
check('v142UI: NPC 默认有勾选', !!firstChecked, true);
firstChecked.checked = false;
fire(firstChecked, 'change');
fire(mask.querySelectorAll('.rpt-tab').find((t) => t.dataset.mode === 'paste'), 'click');
await flush();
const pasteArea = mask.querySelector('#rpt-paste-names');
pasteArea.value = '阿甲\n阿乙';
fire(mask.querySelectorAll('.rpt-tab').find((t) => t.dataset.mode === 'npc'), 'click');
await flush();
check('v142UI: 切页签保留 NPC 勾选', firstChecked.checked, false);
fire(mask.querySelectorAll('.rpt-tab').find((t) => t.dataset.mode === 'paste'), 'click');
await flush();
check('v142UI: 切页签保留粘贴文本', pasteArea.value, '阿甲\n阿乙');
fire(btnByText(mask.querySelector('[data-pane="paste"]'), '取消'), 'click');
await flush();
check('v142UI: 粘贴未导入关闭先确认', modalOf(doc).querySelector('h3').textContent, '放弃未保存的修改？');
fire(btnByText(modalOf(doc), '继续编辑'), 'click');
await flush();
pasteArea.value = '';
fire(btnByText(modalOf(doc).querySelector('[data-pane="paste"]'), '取消'), 'click');
await flush();
check('v142UI: 清空粘贴后可关闭导入', modalOf(doc), null);

// 切卡清搜索
search.value = '甲';
fire(search, 'input');
await tick(160);
check('v142UI: 切卡前搜索生效', titles(), ['甲']);
eventHandlers.chat_id_changed();
await flush();
check('v142UI: 切卡清搜索框', search.value, '');
check('v142UI: 切卡后列表恢复', titles().length, 3);

// resize 夹回并持久化
panel.style.left = '1200px';
panel.style.top = '700px';
sandbox.innerWidth = 800;
sandbox.innerHeight = 600;
fire(doc._root, 'resize');
await tick(380);
const savedPos = tables.global['企鹅提词板'].settings.panelPosition;
check('v145UI: resize 只夹 DOM 不落盘（有意变更）', !savedPos || savedPos.x > 372 || savedPos.y > 292, true);

// 拖动 touchcancel 清理
const head = panel.querySelector('.rpt-head');
fire(head, 'mousedown', { clientX: 100, clientY: 100 });
fire(doc._root, 'mousemove', { clientX: 160, clientY: 140 });
check('v142UI: 拖动中标记', panel.classList.contains('rpt-dragging'), true);
fire(doc._root, 'touchcancel');
check('v142UI: touchcancel 结束拖动', panel.classList.contains('rpt-dragging'), false);

// 悬浮球键盘开关
const ball = doc.getElementById('rpt-ball');
check('v142UI: 悬浮球 role button', ball.attrs.role, 'button');
fire(ball, 'keydown', { key: 'Enter' });
check('v142UI: 悬浮球回车关闭面板', panel.classList.contains('rpt-hidden'), true);
fire(ball, 'keydown', { key: 'Enter' });
await flush(10);
check('v142UI: 悬浮球回车打开面板', panel.classList.contains('rpt-hidden'), false);
}


/* ---------- v1.4.3 第一批：备份数据安全 ---------- */
async function v143BackupSafetyScenario() {
// 通用池读失败：常驻提示 + 手动备份跳过，不覆盖旧备份
resetData();
for (const k of Object.keys(tavernFiles)) delete tavernFiles[k];
uploadLog.length = 0;
tavernFiles['penguin-cue-card-backup.json'] = 'GOOD-BACKUP';
tables.global = { '企鹅提词板': { version: 1, entries: 'bad', importedWorldbookEntries: {}, settings: { autoBackup: false } } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { doc, panel } = await bootPanel();
check('v143读失败: 常驻提示', panel.querySelector('.rpt-notice').textContent.includes('通用池读取失败'), true);
check('v143读失败: 日志错误计数已刷新', panel.querySelector('[data-act="toggleLogs"]').textContent.includes('日志 ('), true);
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '立即备份'), 'click');
await flush();
check('v143读失败: 备份被跳过', uploadLog.length, 0);
check('v143读失败: 旧备份未被覆盖', tavernFiles['penguin-cue-card-backup.json'], 'GOOD-BACKUP');
fire(btnByText(modalOf(doc), '取消'), 'click');
await flush();
}
// upload 返回非字符串/假值：按失败处理，不删旧文件、不更新 lastBackupAt
resetData();
for (const k of Object.keys(tavernFiles)) delete tavernFiles[k];
uploadLog.length = 0;
tavernFiles['penguin-cue-card-backup-old.json'] = 'OLD';
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {},
settings: { autoBackup: false, backupFileName: 'penguin-cue-card-backup-old.json', lastBackupAt: 1000 },
entries: [{ id: 'g1', title: '通用条目', desc: '', content: '甲：“|”' }] } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { doc, panel } = await bootPanel();
const origUpload = TavernHelper.uploadTavernFile;
const returns = [undefined, false, { ok: false }];
let call = 0;
TavernHelper.uploadTavernFile = async () => returns[call++];
try {
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
for (let i = 0; i < 3; i++) {
fire(btnByText(modalOf(doc), '立即备份'), 'click');
await flush();
}
check('v143upload: 三种非法返回都尝试过', call, 3);
check('v143upload: 旧备份文件未删', tavernFiles['penguin-cue-card-backup-old.json'], 'OLD');
check('v143upload: lastBackupAt 未更新', tables.global['企鹅提词板'].settings.lastBackupAt, 1000);
fire(btnByText(modalOf(doc), '取消'), 'click');
await flush();
} finally { TavernHelper.uploadTavernFile = origUpload; }
}
// 恢复部分成功后重试：原 prerestore 不被覆盖，另存新名
resetData();
for (const k of Object.keys(tavernFiles)) delete tavernFiles[k];
uploadLog.length = 0;
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false },
entries: [{ id: 'g1', title: '当前通用', desc: '', content: '甲：“|”' }] } };
tables.character = { '企鹅提词板': { version: 1, importedWorldbookEntries: {},
entries: [{ id: 'c1', title: '当前本卡', desc: '', content: '乙：“|”' }] } };
tavernFiles['penguin-cue-card-backup.json'] = JSON.stringify({
__企鹅提词板__: true, __企鹅提词板备份__: true, version: 1,
global: [{ id: 'g2', title: '恢复通用', desc: '', content: '丙：“|”' }],
card: [{ id: 'c2', title: '恢复本卡', desc: '', content: '丁：“|”' }],
});
{
const { doc, panel } = await bootPanel();
const origInsert = TavernHelper.insertOrAssignVariables;
let failCard = true;
TavernHelper.insertOrAssignVariables = async (vars, opt) => {
if (failCard && opt && opt.type === 'character') { failCard = false; throw new Error('card save down'); }
return origInsert(vars, opt);
};
try {
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '从备份恢复…'), 'click');
await flush();
fire(btnByText(modalOf(doc), '确认恢复'), 'click');
await flush();
check('v143prerestore: 部分成功后通用已恢复', tables.global['企鹅提词板'].entries.map((e) => e.title), ['恢复通用']);
const pre1 = JSON.parse(tavernFiles['penguin-cue-card-backup-prerestore.json']);
check('v143prerestore: 原文件是恢复前数据', pre1.global.map((e) => e.title), ['当前通用']);
// 重试恢复
fire(btnByText(modalOf(doc), '从备份恢复…'), 'click');
await flush();
fire(btnByText(modalOf(doc), '确认恢复'), 'click');
await flush();
const pre2 = JSON.parse(tavernFiles['penguin-cue-card-backup-prerestore.json']);
check('v143prerestore: 重试不覆盖原文件', pre2.global.map((e) => e.title), ['当前通用']);
check('v143prerestore: 重试另存新名', Object.keys(tavernFiles).some((k) => /^penguin-cue-card-backup-prerestore-\d+\.json$/.test(k)), true);
check('v143prerestore: 重试恢复成功', tables.character['企鹅提词板'].entries.map((e) => e.title), ['恢复本卡']);
} finally { TavernHelper.insertOrAssignVariables = origInsert; }
}
}


/* ---------- v1.4.3 第二批：兼容/混沌/泄漏 ---------- */
async function v143CompatScenario() {
// getButtonEvent 返回非字符串：不注册死按钮，走降级入口
resetData();
{
const { doc } = await bootPanel(({ sandbox }) => {
sandbox.getButtonEvent = () => 42;
});
check('v143入口: 非字符串事件名走降级按钮', !!doc.getElementById('rpt-entry'), true);
}
// eventOn 异步失败：降级入口出现
resetData();
{
const { doc } = await bootPanel(({ sandbox }) => {
const orig = sandbox.eventOn;
sandbox.eventOn = (ev, fn) => {
if (String(ev).startsWith('btn:')) return Promise.reject(new Error('register down'));
return orig(ev, fn);
};
});
await flush();
check('v143入口: eventOn 异步失败降级', !!doc.getElementById('rpt-entry'), true);
}
// 版本号非字符串：跳过门禁不拒启动
resetData();
{
const origT = TavernHelper.getTavernVersion;
const origH = TavernHelper.getTavernHelperVersion;
TavernHelper.getTavernVersion = () => 118;
TavernHelper.getTavernHelperVersion = () => ({ v: 4 });
try {
const { panel } = await bootPanel();
check('v143版本: 非字符串版本号不拒启动', !!panel, true);
} finally {
TavernHelper.getTavernVersion = origT;
TavernHelper.getTavernHelperVersion = origH;
}
}
// 扫描部分失败写进汇总，不假报已扫描数
resetData();
{
const origGet = TavernHelper.getWorldbook;
TavernHelper.getWorldbook = async (name) => {
if (name === '聊天书') throw new Error('book down');
return origGet(name);
};
try {
const { doc, panel } = await bootPanel();
fire(panel.querySelector('[data-act="import"]'), 'click');
await flush();
const hint = modalOf(doc).querySelector('.rpt-hint').textContent;
check('v143扫描: 部分失败汇总', hint.includes('扫描完成（部分来源失败）') && hint.includes('已扫描 1 本世界书') && hint.includes('聊天书') && hint.includes('读取失败'), true);
} finally { TavernHelper.getWorldbook = origGet; }
}
// host.confirm 抛错默认取消，不隐藏悬浮球
resetData();
tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { doc } = await bootPanel(({ sandbox }) => {
sandbox.confirm = () => { throw new Error('confirm down'); };
});
const ball = doc.getElementById('rpt-ball');
fire(ball, 'contextmenu');
await flush();
check('v143悬浮球: confirm 抛错不隐藏', !!doc.getElementById('rpt-ball'), true);
}
// getVariables 返回 Promise 且拒绝：不 unhandled、通用池禁写提示
resetData();
{
const origGetVars = TavernHelper.getVariables;
TavernHelper.getVariables = (opt) => {
if (opt && opt.type === 'character') return tables.character;
return Promise.reject(new Error('async vars down'));
};
try {
const { panel } = await bootPanel();
await flush();
check('v143变量: Promise 返回有常驻提示', panel.querySelector('.rpt-notice').textContent.includes('通用池读取失败'), true);
} finally { TavernHelper.getVariables = origGetVars; }
}
}


/* ---------- v1.4.3 第三批：增量渲染与规模上限 ---------- */
async function v143PerfScenario() {
// 1000 条首渲上限 300，空闲分片补齐
resetData();
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false },
entries: Array.from({ length: 1000 }, (_, i) => ({ id: 'e' + i, title: '条目' + i, desc: '', content: 'x：“|”' })) } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { panel } = await bootPanel();
fire(panel.querySelector('[data-pool="global"]'), 'click');
await flush();
const rows = () => panel.querySelectorAll('.rpt-item').length;
check('v143增量: 首渲上限 300', rows(), 300);
await tick(400);
check('v143增量: 空闲分片补齐', rows(), 1000);
}
// 批量粘贴超限拒绝报数
resetData();
tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { doc, panel } = await bootPanel();
fire(panel.querySelector('[data-act="import"]'), 'click');
await flush();
const modal = modalOf(doc);
fire(modal.querySelector('[data-mode="paste"]'), 'click');
await flush();
const area = modal.querySelector('.rpt-textarea');
area.value = Array.from({ length: 5001 }, (_, i) => '名字' + i).join('\n');
fire(area, 'input');
await tick(220);
check('v143上限: 粘贴超限提示', modal.textContent.includes('5001') && modal.textContent.includes('最多 5000'), true);
fire(btnByText(modal, '生成条目'), 'click');
await flush();
check('v143上限: 粘贴超限不生成', tables.global['企鹅提词板'].entries.length, 0);
}
// 导入超长条目拒绝并报数，其余继续
resetData();
tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { doc, panel } = await bootPanel();
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
fire(btnByText(modalOf(doc), '导入条目…'), 'click');
await flush();
modalOf(doc).querySelector('.rpt-textarea').value = JSON.stringify({
__企鹅提词板__: true, version: 1,
global: [
{ id: 'a', title: '正常条目', desc: '', content: '甲：“|”' },
{ id: 'b', title: '超长条目', desc: '', content: 'x'.repeat(20001) },
],
card: [],
});
fire(btnByText(modalOf(doc), '下一步'), 'click');
await flush();
const confirmMask = modalOf(doc);
fire(btnByText(confirmMask, '确认导入'), 'click');
await flush();
check('v143上限: 超长条目拒绝其余导入', tables.global['企鹅提词板'].entries.map((e) => e.title), ['正常条目']);
}
}


/* ---------- v1.4.4 第四轮：分组/重名/超长/无接口/降级/日志环 ---------- */
async function v144Scenario() {
// 分组 chips 按 compareKey 计数与筛选一致；编辑改名/新建重名自动改名明示
resetData();
tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false },
entries: [
{ id: 'a', title: '甲', desc: '', content: '甲：“|”', group: 'NPC' },
{ id: 'b', title: '乙', desc: '', content: '乙：“|”', group: 'npc ' },
{ id: 'c', title: '丙', desc: '', content: '丙：“|”', group: '预设' },
] } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { doc, panel } = await bootPanel();
fire(panel.querySelector('[data-pool="global"]'), 'click');
await flush();
const npcChip = panel.querySelectorAll('.rpt-chip').find((c) => c.textContent.startsWith('NPC'));
check('v144分组: chip 计数按比较键合并', npcChip && npcChip.textContent.includes('2'), true);
fire(npcChip, 'click');
await flush();
check('v144分组: 筛选与计数一致', panel.querySelectorAll('.rpt-item').length, 2);
fire(panel.querySelectorAll('.rpt-chip').find((c) => c.textContent.startsWith('全部')), 'click');
await flush();
// 编辑乙改名为甲 → 自动改名并明示
const itemB = panel.querySelectorAll('.rpt-item')
.find((it) => it.querySelector('.rpt-item-title').textContent.startsWith('乙'));
fire(itemB.querySelector('[data-act="edit"]'), 'click');
await flush();
modalOf(doc).querySelector('#rpt-editor-title').value = '甲';
fire(btnByText(modalOf(doc), '保存'), 'click');
await flush();
const titlesAfter = tables.global['企鹅提词板'].entries.map((e) => e.title);
check('v144重名: 编辑改名自动改名', titlesAfter.includes('甲 2'), true);
check('v144重名: 编辑改名 status 明示',
panel.querySelector('.rpt-status').textContent.includes('甲 2'), true);
// 新建重名 → status 明示新标题
fire(panel.querySelector('[data-act="add"]'), 'click');
await flush();
modalOf(doc).querySelector('#rpt-editor-title').value = '丙';
fire(btnByText(modalOf(doc), '保存'), 'click');
await flush();
check('v144重名: 新建自动改名落盘',
tables.global['企鹅提词板'].entries.map((e) => e.title).includes('丙 2'), true);
check('v144重名: 新建 status 明示',
panel.querySelector('.rpt-status').textContent.includes('丙 2'), true);
}
// 批量粘贴超长名字逐条拒绝报数，其余继续
resetData();
tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { doc, panel } = await bootPanel();
fire(panel.querySelector('[data-act="import"]'), 'click');
await flush();
const modal = modalOf(doc);
fire(modal.querySelector('[data-mode="paste"]'), 'click');
await flush();
const area = modal.querySelector('.rpt-textarea');
area.value = '徐渭\n' + '长'.repeat(201);
fire(area, 'input');
fire(btnByText(modal.querySelector('[data-pane="paste"]'), '导入'), 'click');
await flush();
check('v144批量: 超长拒绝其余导入',
tables.character['企鹅提词板'].entries.map((e) => e.title), ['徐渭']);
}
// 无文件接口：自动备份开关保持 checked 仅禁用并注明
resetData();
tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: true } } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const origUpload = TavernHelper.uploadTavernFile;
const origGetFile = TavernHelper.getTavernFile;
delete TavernHelper.uploadTavernFile;
delete TavernHelper.getTavernFile;
try {
const { doc, panel } = await bootPanel();
fire(panel.querySelector('[data-act="settings"]'), 'click');
await flush();
const modal = modalOf(doc);
const backupLabel = modal.querySelectorAll('label').find((l) => l.textContent.includes('自动备份条目'));
const backupBox = backupLabel && backupLabel.querySelector('input');
check('v144备份: 无接口开关保持勾选', !!backupBox && backupBox.checked, true);
check('v144备份: 无接口开关禁用', !!backupBox && backupBox.disabled, true);
check('v144备份: 无接口注明缺哪个', modal.textContent.includes('uploadTavernFile'), true);
} finally {
TavernHelper.uploadTavernFile = origUpload;
TavernHelper.getTavernFile = origGetFile;
}
}
// 脚本按钮 append 异步拒绝 → 降级入口
resetData();
tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
const { doc } = await bootPanel(({ sandbox }) => {
sandbox.appendInexistentScriptButtons = () => Promise.reject(new Error('append down'));
});
await flush();
check('v144入口: append 拒绝降级入口存在', !!doc.getElementById('rpt-entry'), true);
}
// 日志环形恰 200 条
resetData();
tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
{
let copied = '';
const { panel } = await bootPanel(({ sandbox }) => {
sandbox.navigator.clipboard = { writeText: async (t) => { copied = t; } };
});
const handler = eventHandlers['chat_id_changed'];
for (let i = 0; i < 205; i++) handler();
await flush();
fire(panel.querySelector('[data-act="copyLogs"]'), 'click');
await flush();
const logLines = copied.split('\n').filter((l) => /^\[\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] /.test(l));
check('v144日志: 环形恰 200 条', logLines.length, 200);
check('v144日志: 导出头带时区', copied.includes('UTC'), true);
}
}



async function v145Scenario() {
  // 群聊判无卡
  resetData();
  tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
  tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
  {
    const { panel } = await bootPanel(({ sandbox }) => {
      sandbox.SillyTavern = { getContext: () => ({ groupId: 'g1', characterId: 0, groups: [], characters: [] }) };
    });
    const cardTab = panel.querySelector('[data-pool="card"]');
    check('v145群聊: 本卡池不可用', cardTab.textContent.includes('无角色卡') || cardTab.disabled, true);
  }
  // 扫描异型返回兼容
  resetData();
  tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
  tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
  const origNames = TavernHelper.getCharWorldbookNames;
  const origBook = TavernHelper.getWorldbook;
  const origLast = TavernHelper.getLastMessageId;
  const origMsgs = TavernHelper.getChatMessages;
  TavernHelper.getCharWorldbookNames = async () => '江湖书';
  TavernHelper.getWorldbook = async (name) => ({ entries: books[name] || [] });
  TavernHelper.getLastMessageId = () => '4';
  TavernHelper.getChatMessages = (range) => {
    if (typeof range === 'number') return chat.find((m) => m.message_id === range) || [];
    return chat.slice();
  };
  try {
    const { doc, panel } = await bootPanel();
    fire(panel.querySelector('[data-act="import"]'), 'click');
    await flush();
    const names = modalOf(doc).querySelectorAll('.rpt-check-item')
      .map((it) => it.querySelector('.rpt-check-name').textContent);
    check('v145扫描异型: 字符串书名+{entries} 仍扫到徐渭', names.some((n) => n.startsWith('徐渭')), true);
  } finally {
    TavernHelper.getCharWorldbookNames = origNames;
    TavernHelper.getWorldbook = origBook;
    TavernHelper.getLastMessageId = origLast;
    TavernHelper.getChatMessages = origMsgs;
  }
  // 备份缺 delete 接口明示不可用
  resetData();
  tables.global = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {}, settings: { autoBackup: false } } };
  tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
  const origDelete = TavernHelper.deleteTavernFile;
  delete TavernHelper.deleteTavernFile;
  try {
    const { doc, panel } = await bootPanel();
    fire(panel.querySelector('[data-act="settings"]'), 'click');
    await flush();
    check('v145备份: 缺 delete 明示', modalOf(doc).textContent.includes('deleteTavernFile'), true);
  } finally {
    TavernHelper.deleteTavernFile = origDelete;
  }
  // 写接口假成功判失败（置顶不落盘且回滚）
  resetData();
  tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false },
    entries: [{ id: 'e1', title: '甲', desc: '', content: '甲：“|”', pinned: false }] } };
  tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
  const origInsert = TavernHelper.insertOrAssignVariables;
  TavernHelper.insertOrAssignVariables = async () => ({ ok: false });
  try {
    const { panel } = await bootPanel();
    fire(panel.querySelector('[data-pool="global"]'), 'click');
    await flush();
    const pinBtn = panel.querySelectorAll('.rpt-item button').find((b) => b.textContent.includes('置顶'));
    if (pinBtn) { fire(pinBtn, 'click'); await flush(); }
    check('v145假成功: 置顶未假落盘', tables.global['企鹅提词板'].entries[0].pinned, false);
  } finally {
    TavernHelper.insertOrAssignVariables = origInsert;
  }
}


async function v146Scenario() {
  // 清空双池时本卡池本来为空：不写 character 变量（实机空写会被空对象拒绝），
  // 通用池清空后整体报成功，不再「报错但是确实清空了」
  resetData();
  tables.global = { '企鹅提词板': { version: 1, importedWorldbookEntries: {}, settings: { autoBackup: false },
    entries: [
      { id: 'g1', title: '甲', desc: '', content: '甲：“|”' },
      { id: 'g2', title: '乙', desc: '', content: '乙：“|”' },
    ] } };
  tables.character = { '企鹅提词板': { version: 1, entries: [], importedWorldbookEntries: {} } };
  saves.length = 0;
  const origInsert = TavernHelper.insertOrAssignVariables;
  let characterWrites = 0;
  TavernHelper.insertOrAssignVariables = async (vars, opt) => {
    if (opt && opt.type === 'character') { characterWrites++; throw {}; }
    return origInsert(vars, opt);
  };
  try {
    const { doc, panel } = await bootPanel();
    fire(panel.querySelector('[data-act="settings"]'), 'click');
    await flush();
    fire(btnByText(modalOf(doc), '清空数据…'), 'click');
    await flush();
    fire(btnByText(modalOf(doc), '清空通用池 + 本卡池'), 'click');
    await tick();
    fire(btnByText(modalOf(doc), '继续'), 'click');
    await flush();
    fire(btnByText(modalOf(doc), '继续'), 'click');
    await flush();
    fire(btnByText(modalOf(doc), '确认清空'), 'click');
    await flush();
    check('v146清空: 通用池已清空落盘', tables.global['企鹅提词板'].entries, []);
    check('v146清空: 空本卡池未写 character 变量', characterWrites, 0);
    check('v146清空: 完成后回到设置弹窗',
      !!modalOf(doc) && modalOf(doc).textContent.includes('清空数据'), true);
  } finally {
    TavernHelper.insertOrAssignVariables = origInsert;
  }
}


function report() {
console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
if (fail) {
console.log('\n失败详情：');
for (const f of failures) console.log(` ✗ ${f}`);
process.exit(1);
}

console.log('全部通过 ✓');
}

main()
.then(worldbookTabScenario)
.then(dialogTextScenario)
.then(copyLogsScenario)
.then(importJsonScenario)
.then(legacyKeyScenario)
.then(v140Scenario)
.then(v141Scenario)
.then(lowVersionScenario)
.then(v142LegacyDirtyScenario)
.then(v142NoCardBackupScenario)
.then(v142MutateConcurrencyScenario)
.then(v142ImportConflictScenario)
.then(v142AiScenario)
.then(v142InstanceAndReloadScenario)
.then(v142GroupWorldbookScenario)
.then(v142RestoreSettingsFailScenario)
.then(v142UiScenario)
.then(v143BackupSafetyScenario)
.then(v143CompatScenario)
.then(v143PerfScenario)
.then(v144Scenario)
.then(v145Scenario)
.then(v146Scenario)
.then(report)
.catch((e) => {
console.error('测试驱动出错：', e && e.stack? e.stack: e);
process.exit(1);
});
