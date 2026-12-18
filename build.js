// Copyright (C) 2026 Civinar-Riley

/**
 * 构建脚本：把 src/企鹅提词板.js 打包成可导入酒馆助手的脚本 JSON。
 *
 * 用法：node build.js
 *
 * 产出（dist/）：
 *   企鹅提词板-v<版本>.json      固定版：完整代码打进 JSON，导入酒馆助手用
 *   企鹅提词板-v<版本>.full.js   完整 JS 源码（便于测试切片与排查）
 *   企鹅提词板-自动更新.json      自动更新版：加载器，每次打开酒馆从 CDN 拉最新发布版
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const SRC = path.join(ROOT, 'src', '企鹅提词板.js');
const DIST = path.join(ROOT, 'dist');
const ID_FILE = path.join(ROOT, '.script-id');
const BUTTON_NAME = '企鹅提词板';
// 自动更新版（加载器）从 CDN 拉代码：不带版本号 = jsdelivr 自动解析到最新的 GitHub Release
const LOADER_NAME = '企鹅提词板（自动更新）';
const CDN_BASE = 'https://testingcf.jsdelivr.net/gh/Civinar-Riley/st-penguin-cue-card';
const CDN_FILE = 'src/企鹅提词板.js';

// 源码统一成 LF 再打包：Windows 上 Git 默认 autocrlf=true，检出来是 CRLF，
// 不处理的话 dist 里嵌着源码的 JSON 会随检出方式变来变去（内容其实一个字没改）
const source = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');

// 版本号从源码里读，只维护一处
const versionMatch = source.match(/const SCRIPT_VERSION = '([^']+)'/);
if (!versionMatch) {
  console.error('构建失败：源码里找不到 SCRIPT_VERSION');
  process.exit(1);
}
const version = versionMatch[1];
const scriptName = `企鹅提词板 v${version}`;

/**
 * 脚本 id 跟着名称走：名称变了就换一个新 id。
 * 因为名称里带版本号，所以每次发版都是一个全新的脚本 —— 用户更新时需要
 * 到脚本库把旧版本停用/删掉（两个版本同时启用会被双开保护挡住，但界面上会提示）。
 *
 * 这个工具的数据不挂在脚本 id 上（条目存在全局变量和角色卡变量里），
 * 所以换 id 不会丢数据。
 */
let idRecord = { name: '', id: '' };
try {
  const raw = fs.readFileSync(ID_FILE, 'utf8').trim();
  if (raw.startsWith('{')) {
    idRecord = JSON.parse(raw);
  } else if (raw) {
    idRecord = { name: '', id: raw };   // 兼容只存 uuid 的旧格式
  }
} catch (e) { /* 首次构建 */ }

let scriptId = idRecord.id;
if (!scriptId || idRecord.name !== scriptName) {
  scriptId = crypto.randomUUID();
  if (idRecord.name) console.log(`名称已变更：${idRecord.name} → ${scriptName}`);
  console.log(`生成新脚本 id：${scriptId}`);
}

// 自动更新版的名称与 id 永远不变：用户导入一次，之后每次打开酒馆都从 CDN 拉最新发布版
if (!idRecord.loaderId) {
  idRecord.loaderId = crypto.randomUUID();
  console.log(`生成自动更新版脚本 id：${idRecord.loaderId}`);
}
fs.writeFileSync(ID_FILE, JSON.stringify({ name: scriptName, id: scriptId, loaderId: idRecord.loaderId }, null, 2), 'utf8');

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
  '   面板打开时也可以用 ↑↓ 选条目、Enter 注入、Esc 关闭。',
  '',
  '【条目是什么】',
  '每个条目三段：',
  '  · 标题   —— 给你自己看的名字，比如「徐渭」',
  '  · 描述   —— 给你自己看的备注，不会注入，比如「{{user}}，冷漠剑客」',
  '  · 注入内容 —— 真正进输入框的东西，比如 徐渭：“|”',
  '',
  '注入内容里的 | 是光标标记：注入后光标停在那里，标记本身不会出现。',
  '想注入一个真正的竖线就写 \\|。不写标记时光标停在末尾。',
  '注入内容里的 {{char}} / {{user}} 注入时展开为当前角色名 / 人设名。',
  '条目可以置顶、分组，面板顶部用分组 chips 筛选；删除后 6 秒内可撤销。',
  '',
  '【两个池子】',
  '  · 本卡 —— 条目存在当前角色卡自己身上，切到哪张卡显示哪张卡的。',
  '           分享角色卡时条目一起带走；但更新/替换角色卡会被新卡内容覆盖。',
  '           酒馆助手 4.12+ 时条目与设置会自动备份到酒馆存档 users/files/，',
  '           冲掉后可在设置里「从备份恢复」；低版本请更新卡前先导出备份。',
  '  · 通用 —— 条目存在酒馆全局变量里，跨角色卡通用（自己的人设、反复出现的 NPC）。',
  '           没有打开角色卡时（比如群聊）只能看到这个池子。',
  '',
  '【批量加条目】',
  '  · 预设库：内置一批常用格式（对话双引号、心里话星号、Markdown 粗体/标题/链接等），',
  '            勾选后加进通用池，不勾不加。',
  '  · 批量导入 → NPC列表：把世界书自带的、开场白里的、聊天中登场的 NPC 一起列出，',
  '            按出处和可信度打标签，高可信的自动勾选，确认后生成条目。',
  '  · 批量导入 → 从世界书导入：扫描当前角色卡绑定的世界书条目，列出来给你勾，',
  '            勾过的会记住，下次不再重复列出。',
  '  · 批量导入 → 批量粘贴：一行一个名字，一次生成一批条目。',
  '',
  '【AI 辅助 NPC 提取（可选，默认关）】',
  '设置里开启后，NPC列表里可让当前酒馆模型从开场白与近期聊天提取人名。',
  '会把文本发给当前模型，可能产生 API 费用；结果默认不勾选。',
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
  '这是一个加载器：脚本内容只有一行，每次打开酒馆时从 CDN 加载最新发布版的完整代码。',
  '以后更新不用重新导入，刷新酒馆即可（CDN 有缓存，新版本发布后可能要等一会儿才生效）。',
  '',
  `加载地址：${CDN_BASE}/${CDN_FILE}`,
  '',
  '需要联网。想让版本固定不变，请改用固定版的导入文件（企鹅提词板-v版本号.json）。',
  '两个版本别同时启用。功能说明与固定版相同。',
].join('\n');

const loaderJson = {
  type: 'script',
  enabled: true,
  name: LOADER_NAME,
  id: idRecord.loaderId,
  content: `import '${CDN_BASE}/${CDN_FILE}'`,
  info: loaderInfo,
  button: {
    enabled: true,
    buttons: [{ name: BUTTON_NAME, visible: true }],
  },
  data: {},
  export_with: { data: true, button: true },
};

fs.mkdirSync(DIST, { recursive: true });
const jsonPath = path.join(DIST, `企鹅提词板-v${version}.json`);
const jsPath = path.join(DIST, `企鹅提词板-v${version}.full.js`);
const loaderPath = path.join(DIST, '企鹅提词板-自动更新.json');

fs.writeFileSync(jsonPath, JSON.stringify(scriptJson, null, 2), 'utf8');
fs.writeFileSync(jsPath, source, 'utf8');
fs.writeFileSync(loaderPath, JSON.stringify(loaderJson, null, 2), 'utf8');

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
console.log(`已构建 v${version}`);
console.log(`  ${path.relative(ROOT, jsonPath)}  ${kb(fs.statSync(jsonPath).size)}`);
console.log(`  ${path.relative(ROOT, jsPath)}  ${kb(fs.statSync(jsPath).size)}`);
console.log(`  ${path.relative(ROOT, loaderPath)}  ${kb(fs.statSync(loaderPath).size)}`);
