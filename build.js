// Copyright (C) 2026 Civinar-Riley

/**
 * 构建脚本：把 src/企鹅提词板.js 打包成可导入酒馆助手的脚本 JSON。
 *
 * 用法：node build.js
 *
 * 产出（dist/）：
 *   企鹅提词板-v<版本>.json      固定版：完整代码打进 JSON，导入酒馆助手用
 *   企鹅提词板-v<版本>.full.js   完整 JS 源码（便于排查）
 *   企鹅提词板-自动更新.json      自动更新版：加载器，每次打开酒馆从 CDN 拉代码
 *                                （地址不带 tag/版本号，实际取到的版本由 CDN
 *                                解析与缓存决定，不保证是最新版）
 *
 * 构建前校验：源码语法（vm.Script）、SCRIPT_VERSION 为 semver 且与
 * package.json 的 version 一致、.script-id 结构与 UUID 合法。
 * 任一校验失败直接报错退出，不写任何文件、不清理 dist。
 * 写入走「临时文件 + rename」原子替换，并清掉 dist 里的旧版本产物。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src', '企鹅提词板.js');
const DIST = path.join(ROOT, 'dist');
const ID_FILE = path.join(ROOT, '.script-id');
const PKG_FILE = path.join(ROOT, 'package.json');
const BUTTON_NAME = '企鹅提词板';
// 自动更新版（加载器）从 CDN 拉代码。地址不带 @tag/版本号：实际取到哪一版
// 由 CDN 的解析与缓存决定（未验证其语义，不声称是最新 Release），
// 新版发布后可能一段时间仍拿到缓存的旧版。要锁定版本请用固定版。
const LOADER_NAME = '企鹅提词板（自动更新）';
const CDN_BASE = 'https://testingcf.jsdelivr.net/gh/Civinar-Riley/st-penguin-cue-card';
const CDN_FILE = 'src/企鹅提词板.js';
const LOADER_URL = encodeURI(`${CDN_BASE}/${CDN_FILE}`);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function fail(message) {
  console.error(`构建失败：${message}`);
  process.exit(1);
}

function readTextFile(file, label) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    fail(`读取${label}失败（${path.relative(ROOT, file)}）：${e.message}`);
  }
}

// 源码统一成 LF 再打包：Windows 上 Git 默认 autocrlf=true，检出来是 CRLF，
// 不处理的话 dist 里嵌着源码的 JSON 会随检出方式变来变去（内容其实一个字没改）
const source = readTextFile(SRC, '源码').replace(/\r\n/g, '\n');

// 语法校验：只解析不执行
try {
  new vm.Script(source, { filename: 'src/企鹅提词板.js' });
} catch (e) {
  fail(`源码语法错误：${e.message}`);
}

// 版本号以源码 SCRIPT_VERSION 为准，package.json 必须与它一致
const versionMatch = source.match(/const SCRIPT_VERSION = '([^']+)'/);
if (!versionMatch) {
  fail('源码里找不到 SCRIPT_VERSION');
}
const version = versionMatch[1];
if (!SEMVER_RE.test(version)) {
  fail(`SCRIPT_VERSION「${version}」不是合法的 semver 版本号（应为 x.y.z 形式）`);
}

let pkg;
try {
  pkg = JSON.parse(readTextFile(PKG_FILE, 'package.json'));
} catch (e) {
  fail(`package.json 不是合法 JSON：${e.message}`);
}
if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
  fail('package.json 内容应为 JSON 对象');
}
if (typeof pkg.version !== 'string' || !SEMVER_RE.test(pkg.version)) {
  fail(`package.json 的 version「${pkg.version}」不是合法的 semver 版本号`);
}
if (pkg.version !== version) {
  fail(`版本不一致：src 的 SCRIPT_VERSION 是 ${version}，package.json 的 version 是 ${pkg.version}，请先改到一致再构建`);
}
const scriptName = `企鹅提词板 v${version}`;

/**
 * 脚本 id 跟着名称走：名称变了就换一个新 id。
 * 因为名称里带版本号，所以每次发版都是一个全新的脚本 —— 用户更新时需要
 * 到脚本库把旧版本停用/删掉（两个版本同时启用会被双开保护挡住，但界面上会提示）。
 *
 * 这个工具的数据不挂在脚本 id 上（条目存在全局变量和角色卡变量里），
 * 所以换 id 不会丢数据。
 */
/**
 * 读取 .script-id。只有文件不存在（首次构建）才生成全新记录；
 * 文件存在但损坏/类型异常/UUID 不合法一律报错退出，绝不静默重生成——
 * 静默换 id 会让用户导入后多出一个脚本、自动更新版也变成新脚本。
 * 确需重置时请手动删除该文件再构建（两个 id 都会变）。
 */
function readIdRecord() {
  let raw;
  try {
    raw = fs.readFileSync(ID_FILE, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;   // 首次构建
    fail(`读取 .script-id 失败：${e.message}`);
  }
  let record;
  try {
    record = JSON.parse(raw);
  } catch (e) {
    fail(`.script-id 已损坏（不是合法 JSON）：${e.message}。为避免静默更换脚本 id，已停止构建；确认要重置请手动删除该文件`);
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    fail('.script-id 内容应为 JSON 对象（{ name, id, loaderId }），已停止构建；确认要重置请手动删除该文件');
  }
  if (typeof record.name !== 'string' || !record.name) {
    fail('.script-id 的 name 应为非空字符串，已停止构建；确认要重置请手动删除该文件');
  }
  for (const field of ['id', 'loaderId']) {
    if (typeof record[field] !== 'string' || !UUID_RE.test(record[field])) {
      fail(`.script-id 的 ${field} 应为 UUID 字符串，实际为 ${JSON.stringify(record[field])}，已停止构建；确认要重置请手动删除该文件`);
    }
  }
  if (record.id === record.loaderId) {
    fail('.script-id 的 id 与 loaderId 不能相同（固定版与自动更新版必须是两个脚本），已停止构建');
  }
  return record;
}

const idRecord = readIdRecord();
let scriptId;
let loaderId;
let idRecordChanged = false;
if (!idRecord) {
  scriptId = crypto.randomUUID();
  loaderId = crypto.randomUUID();
  idRecordChanged = true;
  console.log(`首次构建，生成脚本 id：${scriptId}`);
  console.log(`首次构建，生成自动更新版脚本 id：${loaderId}`);
} else {
  loaderId = idRecord.loaderId;
  if (idRecord.name !== scriptName) {
    do { scriptId = crypto.randomUUID(); } while (scriptId === loaderId);
    idRecordChanged = true;
    console.log(`名称已变更：${idRecord.name} → ${scriptName}`);
    console.log(`生成新脚本 id：${scriptId}`);
  } else {
    scriptId = idRecord.id;
  }
}
if (scriptId === loaderId) {
  fail('固定版 id 与自动更新版 loaderId 相同，已停止构建');
}

const info = [
  `企鹅提词板 v${version}`,
  '',
  '【这是什么】',
  '一个悬浮在酒馆输入框上方的快捷面板。把常写的角色名、台词格式、Markdown 格式',
  '存成条目，点一下就注入到输入框，光标自动停在你要打字的位置——不用再手打角色名，',
  '也不用每次都敲一遍引号。',
  '',
  '【怎么用】',
  '1. 点输入框上方的脚本按钮「企鹅提词板」、屏幕上的 🐧 悬浮球，或按 Alt+P，打开面板',
  '2. 点面板里的条目 → 内容进入输入框，光标停在预设位置 → 接着打字',
  '   面板打开且焦点在面板内时，也可以用 ↑↓ 选条目、Enter 注入；Esc 关闭弹窗或面板。',
  '',
  '【条目是什么】',
  '每个条目三段：',
  '  · 标题   —— 给你自己看的名字，比如「徐渭」',
  '  · 描述   —— 不注入的备注，比如「{{user}}，冷漠剑客」；随本卡分享/导出/备份带走',
  '  · 注入内容 —— 真正进输入框的东西，比如 徐渭：“|”',
  '',
  '注入内容里的 | 是光标标记：注入后光标停在那里，标记本身不会出现。',
  '想注入一个真正的竖线就写 \\|，字面反斜杠写 \\\\，字面占位符写 \\{{char}}。',
  '不写标记时光标停在末尾；注入内容留空保存时自动填「标题：“|”」。',
  '注入内容里的 {{char}} / {{user}} 注入时展开为当前角色名 / 人设名。',
  '条目可以置顶、分组，面板顶部用分组 chips 筛选；删除后 6 秒内且未做其他改动时可撤销。',
  '',
  '【两个池子】',
  '  · 本卡 —— 条目存在当前角色卡自己身上，切到哪张卡显示哪张卡的。',
  '           分享角色卡时条目一起带走；但更新/替换角色卡会被新卡内容覆盖。',
  '           酒馆助手 4.12+ 时自动备份默认开：通用池与本卡池条目、世界书导入记录、',
  '           设置会备份到酒馆存档 users/files/，冲掉后可在设置里「从备份恢复」；',
  '           低版本请更新卡前先导出备份。',
  '  · 通用 —— 条目存在酒馆全局变量里，跨角色卡通用（自己的人设、反复出现的 NPC）。',
  '           没有打开角色卡时（比如群聊）只能看到这个池子。',
  '',
  '【批量加条目】',
  '  · 预设库：内置一批常用格式（对话双引号、心里话星号、Markdown 粗体/标题/链接等），',
  '            勾选后加进通用池，不勾不加。',
  '  · 批量导入 → NPC列表：把世界书自带的、开场白里的、聊天中登场的 NPC 一起列出，',
  '            按出处和可信度打标签，高可信的自动勾选，确认后生成条目。',
  '  · 批量导入 → 从世界书导入：扫描当前角色卡绑定的世界书条目，列出来给你勾，',
  '            池里已有对应条目时下次不再列出，删掉该条目后会重新出现。',
  '  · 批量导入 → 批量粘贴：一行一个名字，一次生成一批条目。',
  '',
  '【AI 辅助 NPC 提取（可选，默认关）】',
  '设置里开启后，NPC列表里可让当前酒馆模型从开场白与近期聊天提取人名（只取未隐藏楼层）。',
  '会把文本发给当前模型，可能产生 API 费用；generateRaw 失败时自动降级 generate 重试，',
  '可能产生第二份费用，降级 generate 会带当前预设。结果默认不勾选。',
  '',
  '【导入导出】',
  '设置里可以导出/导入条目（可分别导出通用池、本卡池或两者），',
  '导入时若标题重名，会让你逐个选择保留哪一份。',
  '',
  '【版本要求】',
  'SillyTavern 1.18.0 以上 / 酒馆助手 4.0.0 以上（自动备份需 4.12.0 以上）。',
  '低于要求会提示升级并停止。',
].join('\n');

const scriptJson = {
  type: 'script',
  enabled: true,
  name: scriptName,
  id: scriptId,
  content: source,
  info,
  button: {
    enabled: true,
    buttons: [{ name: BUTTON_NAME, visible: true }],
  },
  data: {},
  export_with: { data: true, button: true },
};

const loaderInfo = [
  LOADER_NAME,
  '',
  '这是一个加载器：每次打开酒馆时从 CDN 下载并执行完整代码（远程代码与固定版同权限，',
  '能读写本脚本的条目与设置），更新不用重新导入，刷新酒馆即可。',
  '加载请求会让 CDN 与网络路径看到你的 IP 与浏览器 UA。介意远程代码或暴露 IP/UA，',
  '请改用固定版（企鹅提词板-v版本号.json），它不联网加载代码。',
  '加载地址不带 tag/版本号，实际取到哪一版由 CDN 的解析与缓存决定，不保证是最新版；',
  '新版本发布后可能一段时间仍加载到缓存的旧版。想让版本固定不变，也请改用固定版。',
  '',
  `加载地址：${LOADER_URL}`,
  '',
  '需要联网。加载超过 15 秒会先弹提示（迟到加载成功仍会生效）；加载失败时会在酒馆里',
  '弹出错误提示并在控制台记录原因，面板不会出现。这时请检查网络后刷新，或改用固定版。',
  '两个版本别同时启用。功能说明与固定版相同。',
].join('\n');

// 加载超时/失败降级：15 秒未完成先提示（只提示不取消，迟到成功仍生效，
// 双开接管保证不重复初始化）；失败在 catch 里记控制台 + 弹 toastr。
const loaderContent = [
  'let settled = false;',
  'const slowTimer = setTimeout(() => {',
  '  if (settled) return;',
  `  console.warn('[企鹅提词板] 自动更新版加载较慢（超过 15 秒），仍在等待；迟到加载成功仍会生效，也可改用固定版');`,
  '  try {',
  '    const host = window.parent && window.parent !== window ? window.parent : window;',
  '    const t = host.toastr || globalThis.toastr;',
  `    if (t && typeof t.warning === 'function') t.warning('企鹅提词板自动更新版加载较慢（超过 15 秒），仍在等待；也可改用固定版');`,
  '  } catch (_) { /* 提示失败不影响控制台日志 */ }',
  '}, 15000);',
  `import('${LOADER_URL}').then(() => {`,
  '  settled = true;',
  '  clearTimeout(slowTimer);',
  '}).catch((e) => {',
  '  settled = true;',
  '  clearTimeout(slowTimer);',
  `  console.error('[企鹅提词板] 自动更新版加载失败，请检查网络后刷新，或改用固定版', e);`,
  '  try {',
  '    const host = window.parent && window.parent !== window ? window.parent : window;',
  '    const t = host.toastr || globalThis.toastr;',
  `    if (t && typeof t.error === 'function') t.error('企鹅提词板自动更新版加载失败：请检查网络后刷新，或改用固定版');`,
  '  } catch (_) { /* 提示失败不影响控制台日志 */ }',
  '});',
  '',
].join('\n');

// loader 自身也做语法校验（动态 import 表达式可被 vm.Script 解析）
try {
  new vm.Script(loaderContent, { filename: '企鹅提词板-自动更新.loader.js' });
} catch (e) {
  fail(`自动更新加载器语法错误：${e.message}`);
}

const loaderJson = {
  type: 'script',
  enabled: true,
  name: LOADER_NAME,
  id: loaderId,
  content: loaderContent,
  info: loaderInfo,
  button: {
    enabled: true,
    buttons: [{ name: BUTTON_NAME, visible: true }],
  },
  data: {},
  export_with: { data: true, button: true },
};

/**
 * 原子写：先写同目录临时文件再 rename 覆盖，写一半失败不会留下残缺产物。
 * 失败时清掉临时文件并报中文错误。
 */
function writeAtomic(file, content, label) {
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* 临时文件可能还没建出来 */ }
    fail(`写入${label}失败（${path.relative(ROOT, file)}）：${e.message}`);
  }
}

try {
  fs.mkdirSync(DIST, { recursive: true });
} catch (e) {
  fail(`创建 dist 目录失败：${e.message}`);
}
const jsonPath = path.join(DIST, `企鹅提词板-v${version}.json`);
const jsPath = path.join(DIST, `企鹅提词板-v${version}.full.js`);
const loaderPath = path.join(DIST, '企鹅提词板-自动更新.json');
const outputs = new Set([jsonPath, jsPath, loaderPath].map((p) => path.basename(p)));

// 清理旧版本产物（只删本项目的版本化产物与残留临时文件，不动 dist 里其他文件）
let distEntries;
try {
  distEntries = fs.readdirSync(DIST);
} catch (e) {
  fail(`读取 dist 目录失败：${e.message}`);
}
for (const name of distEntries) {
  const isOldVersioned = /^企鹅提词板-v.+\.(?:json|full\.js)$/.test(name) && !outputs.has(name);
  const isStaleTmp = /^\..+\.tmp-\d+-[0-9a-f]+$/.test(name);
  if (!isOldVersioned && !isStaleTmp) continue;
  try {
    fs.unlinkSync(path.join(DIST, name));
    console.log(`已清理旧产物：dist/${name}`);
  } catch (e) {
    fail(`清理旧产物 dist/${name} 失败：${e.message}`);
  }
}

writeAtomic(jsonPath, `${JSON.stringify(scriptJson, null, 2)}\n`, '固定版 JSON');
writeAtomic(jsPath, source, '完整 JS');
writeAtomic(loaderPath, `${JSON.stringify(loaderJson, null, 2)}\n`, '自动更新版 JSON');
if (idRecordChanged) {
  writeAtomic(
    ID_FILE,
    `${JSON.stringify({ name: scriptName, id: scriptId, loaderId }, null, 2)}\n`,
    '.script-id',
  );
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`已构建 v${version}`);
for (const file of [jsonPath, jsPath, loaderPath]) {
  let size;
  try {
    size = fs.statSync(file).size;
  } catch (e) {
    fail(`读取构建产物大小失败（${path.relative(ROOT, file)}）：${e.message}`);
  }
  console.log(`  ${path.relative(ROOT, file)}  ${kb(size)}`);
}
