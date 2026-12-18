// Copyright (C) 2026 Civinar-Riley

/**
 * 注入路径的端到端测试（用假 DOM，不需要浏览器）。
 *
 * 用法：node test/test-inject.js
 *
 * 做法：从源码里切片出 findSendTextarea + injectToInputBox，在隔离作用域里
 * 注入假的 doc / host / toast / copyToClipboard，然后断言输入框的最终状态。
 * 覆盖的是真正的注入代码，不是复制的副本。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src', '企鹅提词板.js');
const source = fs.readFileSync(SRC, 'utf8');

function slice(startMark, endMark) {
  const a = source.indexOf(startMark);
  const b = source.indexOf(endMark);
  if (a < 0 || b < 0) throw new Error(`切片标记缺失：${startMark}`);
  return source.slice(a + startMark.length, b);
}

const pureCode = slice('/* __TEST_SLICE_START__ */', '/* __TEST_SLICE_END__ */');
const injectCode = slice('/* __INJECT_SLICE_START__ */', '/* __INJECT_SLICE_END__ */');

/* ---------- 假 DOM ---------- */

class FakeEvent {
  constructor(type, opts) {
    this.type = type;
    this.bubbles = !!(opts && opts.bubbles);
  }
}

function makeTextarea(value) {
  const listeners = {};
  return {
    tagName: 'TEXTAREA',
    value: value || '',
    selectionStart: (value || '').length,
    selectionEnd: (value || '').length,
    focused: false,
    isConnected: true,
    offsetParent: {},
    getClientRects() { return [{ width: 100, height: 20 }]; },
    selection: null,
    events: [],
    dispatchEvent(e) {
      this.events.push(e.type);
      (listeners[e.type] || []).forEach((fn) => fn(e));
      return true;
    },
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    focus() { this.focused = true; },
    setSelectionRange(s, e) { this.selection = [s, e]; },
  };
}

function makeEnv({ textarea, selectorMiss = false } = {}) {
  const toasts = [];
  const copies = [];
  let lastCreated = null;
  const doc = {
    querySelector(sel) {
      if (selectorMiss) return null;
      return sel === '#send_textarea' ? textarea : null;
    },
    querySelectorAll(sel) {
      if (selectorMiss) return [];
      return sel === '#send_textarea' ? [textarea] : [];
    },
    activeElement: null,
    // 供 copyToClipboard 的降级路径使用（createElement + execCommand('copy')）
    createElement() {
      lastCreated = {
        value: '',
        style: { cssText: '' },
        appendChild() {},
        remove() {},
        select() {},
      };
      return lastCreated;
    },
    body: { appendChild() {}, removeChild() {} },
    execCommand(cmd) {
      if (cmd === 'copy') {
        if (lastCreated) copies.push(lastCreated.value);
        return true;
      }
      return false;
    },
  };
  const host = { navigator: null };
  const logs = [];
  return {
    textarea,
    toasts,
    copies,
    logs,
    sandbox: {
      doc,
      host,
      TAG: '[test]',
      Event: FakeEvent,
      console,
      Math,
      String,
      Number,
      Array,
      Object,
      JSON,
      Set,
      Map,
      RegExp,
      Date,
      setTimeout,
      clearTimeout,
      toast: (msg, type) => toasts.push({ msg, type }),
      // 注入切片里会用这三个记日志，测试里收集起来供断言
      log: (msg) => logs.push({ level: 'info', msg }),
      logWarn: (msg) => logs.push({ level: 'warn', msg }),
      logError: (msg) => logs.push({ level: 'error', msg }),
    },
  };
}

function run({ textarea, selectorMiss, mode, text, cursor, quiet, prepare }) {
  const env = makeEnv({ textarea, selectorMiss });
  if (quiet) {
    // 故意触发异常的用例：把 console.error 静音，保持测试输出干净
    env.sandbox.console = { info() {}, log() {}, warn() {}, error() {} };
  }
  vm.createContext(env.sandbox);
  vm.runInContext(
    `${pureCode}\n${injectCode}\n;globalThis.__fns = { findSendTextarea, injectToInputBox, copyToClipboard };`,
    env.sandbox,
  );
  // 需要在注入前打桩的用例（如剪贴板失败）用 prepare 改 env
  if (prepare) prepare(env);
  const ok = env.sandbox.__fns.injectToInputBox(text, cursor, mode);
  return { ok, env };
}

/* ---------- 断言 ---------- */

let pass = 0;
let fail = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass++;
  else { fail++; failures.push(`${name}\n    期望: ${e}\n    实际: ${a}`); }
}

/* ---- 1. 基本注入：光标停在引号中间 ---- */
{
  const ta = makeTextarea('');
  const { ok, env } = run({ textarea: ta, mode: 'append', text: '徐渭：“”', cursor: 4 });
  check('注入: 返回成功', ok, true);
  check('注入: 输入框文本', ta.value, '徐渭：“”');
  check('注入: 光标位置', ta.selection, [4, 4]);
  check('注入: 输入框获得焦点', ta.focused, true);
  check('注入: 派发了 input 事件', ta.events.includes('input'), true);
  check('注入: 无错误提示', env.toasts.length, 0);
}

/* ---- 2. 追加模式 ---- */
{
  const ta = makeTextarea('沈砚：“”');
  ta.selectionStart = 5;
  ta.selectionEnd = 5;
  run({ textarea: ta, mode: 'append', text: '徐渭：“”', cursor: 4 });
  check('追加: 换行拼接', ta.value, '沈砚：“”\n徐渭：“”');
  check('追加: 光标落在新条目', ta.selection, [10, 10]);
}

/* ---- 3. 替换模式 ---- */
{
  const ta = makeTextarea('要被清掉的内容');
  ta.selectionStart = 2;
  ta.selectionEnd = 4;
  run({ textarea: ta, mode: 'replace', text: '新内容', cursor: 3 });
  check('替换: 覆盖全部', ta.value, '新内容');
  check('替换: 光标位置', ta.selection, [3, 3]);
}

/* ---- 4. 插入光标处模式 ---- */
{
  const ta = makeTextarea('前XX后');
  ta.focused = true; // v1.4.2：cursor 模式需有聚焦历史，否则退化末尾
  ta.selectionStart = 1;
  ta.selectionEnd = 3;
  run({ textarea: ta, mode: 'cursor', text: '中间', cursor: 2 });
  check('插入: 替换选区', ta.value, '前中间后');
  check('插入: 光标位置', ta.selection, [3, 3]);
}

/* ---- 5. 找不到输入框 → 复制到剪贴板 ---- */
/* 复制结果要等 Promise 确认，提示与日志在微任务后才出现，所以这段是异步的（在文件末尾统一跑） */
async function fallbackTests() {
  {
    const ta = makeTextarea('');
    const { ok, env } = run({ textarea: ta, selectorMiss: true, mode: 'append', text: '徐渭：“”', cursor: 4 });
    check('降级: 返回失败', ok, false);
    check('降级: 复制了文本', env.copies, ['徐渭：“”']);
    check('降级: 没有动输入框', ta.value, '');
    await new Promise((r) => setTimeout(r, 0));
    check('降级: 给了提示', env.toasts.length, 1);
    check('降级: 提示类型', env.toasts[0].type, 'warning');
    check('降级: 记了一条错误日志', env.logs.filter((l) => l.level === 'error').length, 1);
    check('降级: 日志说明了试过哪些选择器', /#send_textarea/.test(env.logs[0].msg), true);
  }
  {
    // 找不到输入框且复制也失败（异步拒绝 + execCommand 失败）：只能报注入失败，不能说"已复制"
    const ta = makeTextarea('');
    const { ok, env } = run({
      textarea: ta, selectorMiss: true, mode: 'append', text: '徐渭：“”', cursor: 4,
      prepare: (e) => {
        e.sandbox.host.navigator = { clipboard: { writeText: () => Promise.reject(new Error('denied')) } };
        e.sandbox.doc.execCommand = () => false;
      },
    });
    check('降级失败: 返回失败', ok, false);
    await new Promise((r) => setTimeout(r, 0));
    check('降级失败: 只报一次注入失败', env.toasts.map((t) => [t.msg, t.type]), [['未找到输入框，注入失败', 'error']]);
    check('降级失败: 日志如实说复制也失败', /复制也失败/.test(env.logs[0].msg), true);
  }
}

/* ---- 6. setSelectionRange 抛错时不崩（预期会打一条 console.error，已静音） ---- */
{
  const ta = makeTextarea('');
  ta.setSelectionRange = () => { throw new Error('boom'); };
  const { ok } = run({ textarea: ta, mode: 'append', text: 'abc', cursor: 1, quiet: true });
  check('异常: setSelectionRange 失败不改变成功判定', ok, true);
  check('异常: 文本已写入', ta.value, 'abc');
}

/* ---- 7. 无光标标记（光标在末尾） ---- */
{
  const ta = makeTextarea('');
  run({ textarea: ta, mode: 'append', text: '徐渭：“”', cursor: 5 });
  check('无标记: 光标在末尾', ta.selection, [5, 5]);
}

/* ---- 8. 多行模板 ---- */
{
  const ta = makeTextarea('');
  run({ textarea: ta, mode: 'append', text: '徐渭：“”\n（他抬起头）', cursor: 4 });
  check('多行: 完整注入', ta.value, '徐渭：“”\n（他抬起头）');
  check('多行: 光标位置', ta.selection, [4, 4]);
}

/* ---- 9. 复制契约：Promise 只在确认成功后 resolve(true)（调用方会显示"已复制"，不能被骗） ---- */
/*        旧契约异步通道同步返回 true，导致失败时成功提示已发出撤不回；新契约一律等结果 */

async function copyFailureTests() {
  {
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    env.sandbox.doc.execCommand = () => false;
    let failed = 0;
    const ok = await env.sandbox.__fns.copyToClipboard('日志', () => { failed++; });
    check('复制失败: 同步通道 resolve false', ok, false);
    check('复制失败: 同步通道通知了调用方', failed, 1);
    check('复制失败: 传了回调就不再弹默认提示', env.toasts.length, 0);
  }
  {
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    env.sandbox.doc.execCommand = () => false;
    const ok = await env.sandbox.__fns.copyToClipboard('日志');
    check('复制失败: 不传回调时弹默认错误提示', [ok, env.toasts.map((t) => t.type)], [false, ['error']]);
  }
  {
    // 核心回归：异步拒绝 + execCommand 失败，Promise 必须 resolve false，
    // 且在落定前不能给调用方任何"成功"信号（旧实现同步返回 true 就是这里出的事）
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    env.sandbox.host.navigator = { clipboard: { writeText: () => Promise.reject(new Error('denied')) } };
    env.sandbox.doc.execCommand = () => false;
    let failed = 0;
    let settled = null;
    const p = env.sandbox.__fns.copyToClipboard('日志', () => { failed++; });
    p.then((v) => { settled = v; });
    check('复制失败: 异步未落定前不报成功也不报失败', [settled, failed], [null, 0]);
    const ok = await p;
    check('复制失败: 异步两条都失败 resolve false', ok, false);
    check('复制失败: 异步两条都失败后通知调用方', failed, 1);
  }
  {
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    env.sandbox.host.navigator = { clipboard: { writeText: () => Promise.resolve() } };
    let failed = 0;
    const ok = await env.sandbox.__fns.copyToClipboard('日志', () => { failed++; });
    check('复制成功: 异步通道 resolve true', [ok, failed, env.toasts.length], [true, 0, 0]);
  }
  {
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    env.sandbox.host.navigator = { clipboard: { writeText: () => Promise.reject(new Error('denied')) } };
    // execCommand 保持默认成功：异步失败后兜底成功也算成功
    let failed = 0;
    const ok = await env.sandbox.__fns.copyToClipboard('日志', () => { failed++; });
    check('复制成功: 异步失败但 execCommand 兜底成功', [ok, failed], [true, 0]);
  }
  {
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    // 无 clipboard 接口（host.navigator 为 null）：execCommand 成功即确认成功
    const ok = await env.sandbox.__fns.copyToClipboard('日志');
    check('复制成功: 同步通道 resolve true', [ok, env.copies], [true, ['日志']]);
  }
  {
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    env.sandbox.host.navigator = { clipboard: { writeText: () => { throw new Error('no gesture'); } } };
    const ok = await env.sandbox.__fns.copyToClipboard('日志');
    check('复制成功: writeText 同步抛错时落到 execCommand', ok, true);
  }
}

/* ---------- v1.4.2：注入修复回归 ---------- */
async function v142Tests() {
  {
    // insertText 路径保 undo：浏览器自带 input，不手动派发
    const ta = makeTextarea('甲');
    const { ok, env } = run({
      textarea: ta, mode: 'append', text: '乙', cursor: 1,
      prepare: (e) => {
        e.sandbox.doc.execCommand = (cmd, _ui, value) => {
          if (cmd !== 'insertText') return false;
          const s = ta.selection[0];
          const en = ta.selection[1];
          ta.value = ta.value.slice(0, s) + value + ta.value.slice(en);
          ta.events.push('input'); // 浏览器 insertText 自带
          return true;
        };
      },
    });
    check('v142注入: insertText 成功', [ok, ta.value], [true, '甲\n乙']);
    check('v142注入: insertText 不双发 input', ta.events.filter((x) => x === 'input').length, 1);
    check('v142注入: insertText 光标', ta.selection, [3, 3]);
  }
  {
    // 禁用/隐藏的 #send_textarea 跳过，落到下一级
    const bad = makeTextarea('坏');
    bad.disabled = true;
    const good = makeTextarea('');
    const { ok } = run({
      textarea: bad, mode: 'append', text: '好', cursor: 1,
      prepare: (e) => {
        e.sandbox.doc.querySelectorAll = (sel) => (sel === '#send_textarea' ? [bad]
          : sel === '#send_form textarea' ? [good] : []);
      },
    });
    check('v142注入: 禁用输入框跳过', [ok, good.value, bad.value], [true, '好', '坏']);
  }
  {
    const hidden = makeTextarea('');
    hidden.offsetParent = null;
    hidden.getClientRects = () => [];
    const { ok, env } = run({ textarea: hidden, mode: 'append', text: 'x', cursor: 1 });
    check('v142注入: 隐藏输入框走剪贴板', [ok, env.copies], [false, ['x']]);
    await new Promise((r) => setTimeout(r, 0));
  }
  {
    // cursor 模式从未聚焦过退化末尾
    const ta = makeTextarea('abcd');
    ta.selectionStart = 1;
    ta.selectionEnd = 1;
    run({ textarea: ta, mode: 'cursor', text: 'X', cursor: 1 });
    check('v142注入: 未聚焦 cursor 退化末尾', ta.value, 'abcdX');
  }
  {
    // CRLF 归一后算光标
    const ta = makeTextarea('');
    run({ textarea: ta, mode: 'replace', text: '甲\r\n乙', cursor: 4 });
    check('v142注入: CRLF 归一', [ta.value, ta.selection], ['甲\n乙', [3, 3]]);
  }
  {
    // focus 抛错不改变成功判定
    const ta = makeTextarea('');
    ta.focus = () => { throw new Error('no focus'); };
    const { ok } = run({ textarea: ta, mode: 'append', text: 'abc', cursor: 1, quiet: true });
    check('v142注入: focus 失败仍成功', [ok, ta.value], [true, 'abc']);
  }
  {
    // input 后 value 被改写：光标夹紧仍成功
    const ta = makeTextarea('');
    ta.addEventListener('input', () => { ta.value = '短'; });
    const { ok } = run({ textarea: ta, mode: 'append', text: '长长长长', cursor: 4 });
    check('v142注入: value 改写光标夹紧', [ok, ta.selection], [true, [1, 1]]);
  }
  {
    // 剪贴板降级只有最新一次 toast
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, selectorMiss: true, mode: 'append', text: '一', cursor: 1 });
    env.sandbox.__fns.injectToInputBox('二', 1, 'append');
    await new Promise((r) => setTimeout(r, 0));
    check('v142注入: 剪贴板只报最新一次', env.toasts.length, 1);
  }
  {
    // legacy 复制恢复原焦点/选区并移除临时节点
    const ta = makeTextarea('原文');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    let removed = false;
    const origCreate = env.sandbox.doc.createElement;
    env.sandbox.doc.createElement = () => {
      const node = origCreate();
      node.remove = () => { removed = true; };
      return node;
    };
    env.sandbox.doc.activeElement = ta;
    ta.selectionStart = 1;
    ta.selectionEnd = 2;
    const ok = await env.sandbox.__fns.copyToClipboard('日志');
    check('v142复制: legacy 成功并清理', [ok, removed], [true, true]);
    check('v142复制: 恢复选区', ta.selection, [1, 2]);
  }
}

async function v143Tests() {
  {
    // writeText 返回非 Promise/假值不当成功，走 execCommand
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    env.sandbox.host.navigator = { clipboard: { writeText: () => false } };
    const ok = await env.sandbox.__fns.copyToClipboard('日志甲');
    check('v143复制: writeText 返回 false 走兜底', [ok, env.copies], [true, ['日志甲']]);
    env.sandbox.host.navigator = { clipboard: { writeText: () => undefined } };
    const ok2 = await env.sandbox.__fns.copyToClipboard('日志乙');
    check('v143复制: writeText 返回 undefined 走兜底', [ok2, env.copies.length], [true, 2]);
  }
  {
    // writeText 挂死 3 秒超时走兜底
    const ta = makeTextarea('');
    const { env } = run({ textarea: ta, mode: 'append', text: 'x', cursor: 1 });
    env.sandbox.host.navigator = { clipboard: { writeText: () => new Promise(() => {}) } };
    const t0 = Date.now();
    const ok = await env.sandbox.__fns.copyToClipboard('日志丙');
    check('v143复制: writeText 超时走兜底', [ok, env.copies, Date.now() - t0 >= 2900], [true, ['日志丙'], true]);
  }
}

function report() {
  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
  if (fail) {
    console.log('\n失败详情：');
    for (const f of failures) console.log(`  ✗ ${f}`);
    process.exit(1);
  }
  console.log('全部通过 ✓');
}

fallbackTests()
  .then(copyFailureTests)
  .then(v142Tests)
  .then(v143Tests)
  .then(report)
  .catch((e) => {
    console.error('测试驱动出错：', e && e.stack ? e.stack : e);
    process.exit(1);
  });
