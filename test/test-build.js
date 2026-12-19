// Copyright (C) 2026 Civinar-Riley

/**
 * 构建一致性测试。
 *
 * 用法：node test/test-build.js
 *
 * 做法：把 build 所需文件（build.js / package.json / .script-id / src）
 * 复制到临时目录，在那里真跑一遍构建，再断言产物与源码、版本、id 的一致性。
 * 不碰仓库的 dist/ 与 .script-id，也不硬编码版本号——升版前后都应通过。
 * 另含负例：.script-id 损坏/类型异常/id 与 loaderId 相同、版本不一致、
 * 非 semver、源码语法错误时，构建必须报错退出且不改动原文件。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

let pass = 0;
let failCount = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
  } else {
    failCount++;
    failures.push(`${name}\n    期望: ${e}\n    实际: ${a}`);
  }
}

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'penguin-cue-card-build-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'build.js'), path.join(dir, 'build.js'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  fs.copyFileSync(path.join(ROOT, '.script-id'), path.join(dir, '.script-id'));
  fs.copyFileSync(
    path.join(ROOT, 'src', '企鹅提词板.js'),
    path.join(dir, 'src', '企鹅提词板.js'),
  );
  return dir;
}

function runBuild(dir) {
  return spawnSync(process.execPath, ['build.js'], { cwd: dir, encoding: 'utf8' });
}

const workspaces = [];
function workspace() {
  const dir = makeWorkspace();
  workspaces.push(dir);
  return dir;
}

try {
  /* ---------- 正例：真构建一遍 ---------- */
  const dir = workspace();
  const source = fs.readFileSync(path.join(dir, 'src', '企鹅提词板.js'), 'utf8')
    .replace(/\r\n/g, '\n');
  const versionMatch = source.match(/const SCRIPT_VERSION = '([^']+)'/);
  check('构建: 源码里有 SCRIPT_VERSION', !!versionMatch, true);
  const version = versionMatch ? versionMatch[1] : '';
  check('构建: SCRIPT_VERSION 是 semver', SEMVER_RE.test(version), true);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  check('构建: package.json 版本与 src 一致', pkg.version, version);

  const idBefore = JSON.parse(fs.readFileSync(path.join(dir, '.script-id'), 'utf8'));

  // 预置旧版本产物与无关文件：旧产物应被清理，无关文件应保留
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dist', '企鹅提词板-v0.0.0.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(dir, 'dist', '企鹅提词板-v0.0.0.full.js'), '', 'utf8');
  fs.writeFileSync(path.join(dir, 'dist', 'keep.txt'), 'keep', 'utf8');

  const built = runBuild(dir);
  check('构建: 退出码为 0', built.status, 0);

  const jsonName = `企鹅提词板-v${version}.json`;
  const jsName = `企鹅提词板-v${version}.full.js`;
  const loaderName = '企鹅提词板-自动更新.json';
  const distFiles = fs.readdirSync(path.join(dir, 'dist')).sort();
  check('构建: dist 只剩当版产物与无关文件（旧版本已清理）',
    distFiles, [jsonName, jsName, loaderName, 'keep.txt'].sort());
  check('构建: 无临时文件残留', distFiles.filter((n) => n.includes('.tmp-')), []);

  const fullJs = fs.readFileSync(path.join(dir, 'dist', jsName), 'utf8');
  check('构建: full.js 与 src 内容精确一致', fullJs, source);

  const scriptJson = JSON.parse(fs.readFileSync(path.join(dir, 'dist', jsonName), 'utf8'));
  check('构建: 固定版 JSON content 与 src 精确一致', scriptJson.content, source);
  check('构建: 固定版信封字段', {
    type: scriptJson.type,
    enabled: scriptJson.enabled,
    name: scriptJson.name,
    button: scriptJson.button,
    data: scriptJson.data,
    export_with: scriptJson.export_with,
  }, {
    type: 'script',
    enabled: true,
    name: `企鹅提词板 v${version}`,
    button: { enabled: true, buttons: [{ name: '企鹅提词板', visible: true }] },
    data: {},
    export_with: { data: true, button: true },
  });
  check('构建: 固定版 info 带版本号', scriptJson.info.includes(`企鹅提词板 v${version}`), true);

  const loaderJson = JSON.parse(fs.readFileSync(path.join(dir, 'dist', loaderName), 'utf8'));
  check('构建: 自动更新版信封字段', {
    type: loaderJson.type,
    enabled: loaderJson.enabled,
    name: loaderJson.name,
    button: loaderJson.button,
    data: loaderJson.data,
    export_with: loaderJson.export_with,
  }, {
    type: 'script',
    enabled: true,
    name: '企鹅提词板（自动更新）',
    button: { enabled: true, buttons: [{ name: '企鹅提词板', visible: true }] },
    data: {},
    export_with: { data: true, button: true },
  });

  // id 一致性：与构建后的 .script-id 对齐，loaderId 跨版本不变
  const idAfter = JSON.parse(fs.readFileSync(path.join(dir, '.script-id'), 'utf8'));
  check('构建: .script-id name 与版本一致', idAfter.name, `企鹅提词板 v${version}`);
  check('构建: id 是 UUID', UUID_RE.test(idAfter.id), true);
  check('构建: loaderId 是 UUID', UUID_RE.test(idAfter.loaderId), true);
  check('构建: id 与 loaderId 不同', idAfter.id !== idAfter.loaderId, true);
  check('构建: 固定版 id 与 .script-id 一致', scriptJson.id, idAfter.id);
  check('构建: 自动更新版 id 与 .script-id loaderId 一致', loaderJson.id, idAfter.loaderId);
  check('构建: loaderId 构建前后不变', idAfter.loaderId, idBefore.loaderId);
  if (idBefore.name === `企鹅提词板 v${version}`) {
    check('构建: 名称未变时 id 复用', idAfter.id, idBefore.id);
  } else {
    check('构建: 名称变更时换新 id', idAfter.id !== idBefore.id, true);
  }

  // 自动更新 loader：encodeURI 后的 URL + 失败降级
  const expectedUrl = encodeURI(
    'https://testingcf.jsdelivr.net/gh/Civinar-Riley/st-penguin-cue-card/src/企鹅提词板.js',
  );
  check('loader: 含 encodeURI 后的 URL', loaderJson.content.includes(expectedUrl), true);
  check('loader: 不含未编码的中文路径', loaderJson.content.includes('src/企鹅提词板.js'), false);
  check('loader: 动态 import', loaderJson.content.includes(`import('${expectedUrl}')`), true);
  check('loader: 有失败降级 catch', loaderJson.content.includes('.catch('), true);
  check('loader: 失败有控制台日志标记',
    loaderJson.content.includes('console.error') && loaderJson.content.includes('自动更新版加载失败'),
    true);
  check('loader: 失败有 toastr 提示', loaderJson.content.includes('toastr'), true);
  check('loader: info 说明缓存与固定版',
    loaderJson.info.includes('缓存') && loaderJson.info.includes('固定版'), true);
  check('loader: info 不声称最新发布版', loaderJson.info.includes('最新发布'), false);
  // v1.4.4：15 秒超时提示（只提示不取消，迟到成功仍生效）
  check('v144loader: 含 15000ms 超时', loaderJson.content.includes('15000'), true);
  check('v144loader: setTimeout/clearTimeout 成对',
    loaderJson.content.includes('setTimeout') && loaderJson.content.includes('clearTimeout'), true);
  check('v144loader: 加载较慢提示', loaderJson.content.includes('加载较慢'), true);
  check('v144loader: 成功也清超时（迟到成功仍生效）',
    loaderJson.content.includes('.then(') && loaderJson.content.includes('settled = true'), true);
  check('v144loader: info 明示远程代码权限', loaderJson.info.includes('远程代码'), true);
  check('v144loader: info 明示 IP/UA 暴露',
    loaderJson.info.includes('IP') && loaderJson.info.includes('UA'), true);
  check('v144info: desc 不注入口径', scriptJson.info.includes('随本卡分享/导出/备份带走'), true);
  check('v144info: 世界书实际口径', scriptJson.info.includes('删掉该条目后会重新出现'), true);
  check('v144info: 撤销文案', scriptJson.info.includes('6 秒内且未做其他改动'), true);
  check('v144info: 自动备份默认开', scriptJson.info.includes('自动备份默认开'), true);
  check('v144info: AI 降级费用告知', scriptJson.info.includes('第二份费用'), true);

  // 重复构建幂等：id 不变、产物不变
  const jsonBefore = fs.readFileSync(path.join(dir, 'dist', jsonName), 'utf8');
  const loaderBefore = fs.readFileSync(path.join(dir, 'dist', loaderName), 'utf8');
  const rebuilt = runBuild(dir);
  check('构建: 重复构建退出码为 0', rebuilt.status, 0);
  const idAgain = JSON.parse(fs.readFileSync(path.join(dir, '.script-id'), 'utf8'));
  check('构建: 重复构建 id 不变', [idAgain.id, idAgain.loaderId], [idAfter.id, idAfter.loaderId]);
  check('构建: 重复构建产物不变',
    [fs.readFileSync(path.join(dir, 'dist', jsonName), 'utf8'),
      fs.readFileSync(path.join(dir, 'dist', loaderName), 'utf8')],
    [jsonBefore, loaderBefore]);

  /* ---------- 负例：校验失败必须报错且不改文件 ---------- */
  function expectBuildFailure(name, mutate) {
    const d = workspace();
    fs.mkdirSync(path.join(d, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(d, 'dist', '企鹅提词板-v0.0.0.json'), '{}', 'utf8');
    mutate(d);
    const idSnapshot = fs.readFileSync(path.join(d, '.script-id'), 'utf8');
    const result = runBuild(d);
    check(`${name}: 退出码非 0`, result.status !== 0, true);
    check(`${name}: 中文报错`, /构建失败/.test(result.stderr || ''), true);
    check(`${name}: .script-id 未被改动`,
      fs.readFileSync(path.join(d, '.script-id'), 'utf8'), idSnapshot);
    check(`${name}: dist 未被清理`,
      fs.existsSync(path.join(d, 'dist', '企鹅提词板-v0.0.0.json')), true);
    return result;
  }

  expectBuildFailure('负例 .script-id 损坏', (d) => {
    fs.writeFileSync(path.join(d, '.script-id'), '{不是 JSON', 'utf8');
  });
  expectBuildFailure('负例 .script-id 类型异常', (d) => {
    fs.writeFileSync(path.join(d, '.script-id'),
      JSON.stringify({ name: '企鹅提词板 v1.0.0', id: 123, loaderId: 'x' }), 'utf8');
  });
  expectBuildFailure('负例 .script-id 非 UUID', (d) => {
    const rec = JSON.parse(fs.readFileSync(path.join(d, '.script-id'), 'utf8'));
    rec.id = 'not-a-uuid';
    fs.writeFileSync(path.join(d, '.script-id'), JSON.stringify(rec), 'utf8');
  });
  expectBuildFailure('负例 id 与 loaderId 相同', (d) => {
    const rec = JSON.parse(fs.readFileSync(path.join(d, '.script-id'), 'utf8'));
    rec.loaderId = rec.id;
    fs.writeFileSync(path.join(d, '.script-id'), JSON.stringify(rec), 'utf8');
  });
  expectBuildFailure('负例 版本不一致', (d) => {
    const p = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
    p.version = '9.9.9';
    fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify(p, null, 2), 'utf8');
  });
  expectBuildFailure('负例 非 semver', (d) => {
    const srcPath = path.join(d, 'src', '企鹅提词板.js');
    const src = fs.readFileSync(srcPath, 'utf8')
      .replace(/const SCRIPT_VERSION = '[^']+'/, "const SCRIPT_VERSION = '1.4'");
    fs.writeFileSync(srcPath, src, 'utf8');
    const p = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
    p.version = '1.4';
    fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify(p, null, 2), 'utf8');
  });
  expectBuildFailure('负例 源码语法错误', (d) => {
    fs.appendFileSync(path.join(d, 'src', '企鹅提词板.js'), '\nconst = ;\n', 'utf8');
  });
} finally {
  for (const dir of workspaces) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n通过 ${pass} 项，失败 ${failCount} 项`);
if (failCount) {
  console.log('\n失败详情：');
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log('全部通过 ✓');
