// Copyright (C) 2026 Civinar-Riley

/**
 * 纯函数单元测试。
 *
 * 用法：node test/test-parser.js
 *
 * 做法：从源码里切片出被标记的纯函数区段（__TEST_SLICE_START__ / __TEST_SLICE_END__），
 * 在一个隔离作用域里 eval 后逐项断言。这样不引入任何测试框架，也能保证核心逻辑正确。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src', '企鹅提词板.js');
const source = fs.readFileSync(SRC, 'utf8');

const START = '/* __TEST_SLICE_START__ */';
const END = '/* __TEST_SLICE_END__ */';
const startIdx = source.indexOf(START);
const endIdx = source.indexOf(END);
if (startIdx < 0 || endIdx < 0) {
  console.error('切片标记缺失，无法测试');
  process.exit(1);
}
const slice = source.slice(startIdx + START.length, endIdx);

// 切片里用到的外部常量
const sandbox = { CURSOR_MARK: '|', console, crypto: require('crypto').webcrypto, Date, Math, String, Number, Array, Object, JSON, Set, Map, RegExp };
vm.createContext(sandbox);
vm.runInContext(`${slice}\n;globalThis.__fns = { compareVersion, parseContent, buildInjectedValue, defaultContent, newId, normalizeEntry, filterEntries, sortEntries, entryGroups, filterByGroup, expandPlaceholders, sliceSafe, parseAiNpcNames, matchHotkey, utf8ToBase64, buildBackupPayload, parseBackupPayload, uniqueTitle, worldbookCandidates, normalizeNpcName, isLikelyPersonName, extractSpeakerNames, scanChatForNpcs, worldbookNpcCandidates, mergeNpcCandidates, npcDesc, clamp, LIBRARY, sanitizeSettings, parseImportPayload, dedupeEntryIds, sanitizeImportedWorldbookEntries, addImportedWorldbookEntry, validBackupFileName, isOwnBackupFileName, normalizeBackupFileName, backupFilePath, npcCompareKey, cleanNarrativeSpeaker, compareKey, searchKey, createTitleAllocator, LIMITS, withinWindow, entryOversized, countOversizedEntries, countGroupTruncatedEntries, utf8ByteLength, truncateForLog, formatLogArg, isEmptyStore, formatBackedUpAt, buildAiExcerpt, snapGraphemeBoundary, snapGraphemeBoundaryBack, stripInvisible, parsePasteNames };`, sandbox);
const F = sandbox.__fns;

let pass = 0;
let fail = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
  } else {
    fail++;
    failures.push(`${name}\n    期望: ${e}\n    实际: ${a}`);
  }
}

/* ---------- compareVersion ---------- */
check('版本: 相等', F.compareVersion('1.18.0', '1.18.0'), 0);
check('版本: 大于', F.compareVersion('1.19.0', '1.18.0'), 1);
check('版本: 小于', F.compareVersion('1.17.9', '1.18.0'), -1);
check('版本: 位数不同', F.compareVersion('4.0', '4.0.0'), 0);
check('版本: 补零比较', F.compareVersion('4.0.1', '4.0'), 1);
check('版本: 大版本差', F.compareVersion('5.0.0', '4.11.3'), 1);
check('版本: 空值兜底', F.compareVersion(null, '1.0.0'), -1);

/* ---------- parseContent ---------- */
check('标记: 引号中间', F.parseContent('徐渭：“|”'), { text: '徐渭：“”', cursor: 4 });
check('标记: 开头', F.parseContent('|abc'), { text: 'abc', cursor: 0 });
check('标记: 末尾', F.parseContent('abc|'), { text: 'abc', cursor: 3 });
check('标记: 无标记则光标在末尾', F.parseContent('徐渭：“”'), { text: '徐渭：“”', cursor: 5 });
check('标记: 空字符串', F.parseContent(''), { text: '', cursor: 0 });
check('标记: 只取第一个', F.parseContent('a|b|c'), { text: 'ab|c', cursor: 1 });
check('标记: 转义竖线', F.parseContent('a\\|b'), { text: 'a|b', cursor: 3 });
check('标记: 转义后再标记', F.parseContent('a\\|b|c'), { text: 'a|bc', cursor: 3 });
// 转义规则：源码里 `\\` → 一个反斜杠，`\|` → 一个字面竖线。
// 所以"光标紧跟反斜杠"要写成 反斜杠+反斜杠+竖线。
check('标记: 转义反斜杠', F.parseContent('a\\\\b'), { text: 'a\\b', cursor: 3 });
check('标记: 反斜杠加竖线 = 字面竖线', F.parseContent('C:\\|'), { text: 'C:|', cursor: 3 });
check('标记: 双反斜杠加竖线 = 反斜杠+光标', F.parseContent('C:\\\\|'), { text: 'C:\\', cursor: 3 });
check('标记: 路径 + 光标在末尾', F.parseContent('D:\\\\a|'), { text: 'D:\\a', cursor: 4 });
check('标记: 多行模板', F.parseContent('徐渭：“|”\n（他抬起头）'), { text: '徐渭：“”\n（他抬起头）', cursor: 4 });
check('标记: null 输入', F.parseContent(null), { text: '', cursor: 0 });

/* ---------- buildInjectedValue ---------- */
check('追加: 空输入框', F.buildInjectedValue('', 0, 0, '徐渭：“”', 4, 'append'), { value: '徐渭：“”', cursor: 4 });
check('追加: 非空输入框换行', F.buildInjectedValue('沈砚：“”', 5, 5, '徐渭：“”', 4, 'append'), { value: '沈砚：“”\n徐渭：“”', cursor: 10 });
check('追加: 尾随换行序列归一', F.buildInjectedValue('沈砚：“”   \n', 10, 10, '徐渭：“”', 4, 'append'), { value: '沈砚：“”\n徐渭：“”', cursor: 10 });
// v1.4.2：append 不吞尾空白，纯空白草稿保留（见下方回归）
check('替换: 覆盖全部', F.buildInjectedValue('旧内容很长', 3, 5, '新', 1, 'replace'), { value: '新', cursor: 1 });
check('插入: 光标处', F.buildInjectedValue('前后', 1, 1, '中间', 2, 'cursor'), { value: '前中间后', cursor: 3 });
check('插入: 替换选区', F.buildInjectedValue('前XX后', 1, 3, '中间', 2, 'cursor'), { value: '前中间后', cursor: 3 });
check('插入: 选区越界兜底', F.buildInjectedValue('abc', 99, 99, 'X', 1, 'cursor'), { value: 'abcX', cursor: 4 });
check('默认模式为追加', F.buildInjectedValue('a', 1, 1, 'b', 1, undefined), { value: 'a\nb', cursor: 3 });
check('光标越界兜底', F.buildInjectedValue('', 0, 0, 'ab', 99, 'replace'), { value: 'ab', cursor: 2 });

/* ---------- 追加模式的分隔符 ---------- */
check('分隔符: 换行（默认）', F.buildInjectedValue('a', 1, 1, 'b', 1, 'append', '\n'), { value: 'a\nb', cursor: 3 });
check('分隔符: 不传参数默认换行', F.buildInjectedValue('a', 1, 1, 'b', 1, 'append'), { value: 'a\nb', cursor: 3 });
check('分隔符: 空格', F.buildInjectedValue('a', 1, 1, 'b', 1, 'append', ' '), { value: 'a b', cursor: 3 });
check('分隔符: 不分隔', F.buildInjectedValue('a', 1, 1, 'b', 1, 'append', ''), { value: 'ab', cursor: 2 });
check('分隔符: 空输入框时不加分隔符', F.buildInjectedValue('', 0, 0, 'b', 1, 'append', '\n'), { value: 'b', cursor: 1 });
// v1.4.2：同上，纯空白 + newline 保留空白再换行
check('分隔符: 不影响替换模式', F.buildInjectedValue('a', 0, 1, 'b', 1, 'replace', '\n'), { value: 'b', cursor: 1 });
check('分隔符: 不影响插入模式', F.buildInjectedValue('ab', 1, 1, 'X', 1, 'cursor', '\n'), { value: 'aXb', cursor: 2 });

/* ---------- 预设库数据自检 ---------- */
{
  check('预设库: 总数精确为 18', F.LIBRARY.length, 18);
  check('预设库: 角色扮演 5 个', F.LIBRARY.filter((i) => i.group === '角色扮演').length, 5);
  check('预设库: Markdown 格式 13 个', F.LIBRARY.filter((i) => i.group === 'Markdown 格式').length, 13);
  const titles = F.LIBRARY.map((i) => i.title);
  check('预设库: 标题不重复', new Set(titles).size, titles.length);
  const badParse = F.LIBRARY.filter((i) => {
    const p = F.parseContent(i.content);
    // 解析后必须还有内容，且光标落在合法范围内
    return !p.text || p.cursor < 0 || p.cursor > p.text.length;
  });
  check('预设库: 每条都能正确解析', badParse.map((i) => i.title), []);
  const noMark = F.LIBRARY.filter((i) => F.parseContent(i.content).cursor === F.parseContent(i.content).text.length && !i.content.includes('|'));
  check('预设库: 都带光标标记', noMark.map((i) => i.title), []);
  check('预设库: 每条都有分组和描述', F.LIBRARY.filter((i) => !i.group || !i.desc).length, 0);
  check('预设库: 对话格式正确', F.parseContent(F.LIBRARY.find((i) => i.title === '对话').content).text, '“”');
  check('预设库: 心里话格式正确', F.parseContent(F.LIBRARY.find((i) => i.title === '心里话').content).text, '**');
  check('预设库: 代码块可解析', F.parseContent(F.LIBRARY.find((i) => i.title === '代码块').content).text, '```\n\n```');
}

/* ---------- defaultContent ---------- */
check('默认内容', F.defaultContent('徐渭'), '徐渭：“|”');
check('默认内容: 空标题', F.defaultContent(''), '：“|”');
check('默认内容: 标题含竖线要转义', F.defaultContent('A|B'), 'A\\|B：“|”');
check('默认内容: 转义后解析正确', F.parseContent(F.defaultContent('A|B')).text, 'A|B：“”');
check('默认内容: 标题含反斜杠', F.parseContent(F.defaultContent('C:\\x')).text, 'C:\\x：“”');
check('默认内容: 反斜杠+竖线都要转义', F.parseContent(F.defaultContent('a\\|b')).text, 'a\\|b：“”');

/* ---------- normalizeEntry ---------- */
const norm = F.normalizeEntry({ title: '徐渭' });
check('规整: 补全字段', [norm.title, norm.desc, norm.content, norm.useCount], ['徐渭', '', '', 0]);
check('规整: 生成 id', typeof norm.id === 'string' && norm.id.length > 0, true);
check('规整: null 输入不崩', typeof F.normalizeEntry(null).id, 'string');
check('规整: 保留已有 id', F.normalizeEntry({ id: 'keep-me', title: 'a' }).id, 'keep-me');
check('规整: 数字字段兜底', F.normalizeEntry({ useCount: 'x' }).useCount, 0);

/* ---------- filterEntries ---------- */
const entries = [
  { title: '徐渭', desc: '冷漠剑客' },
  { title: '沈砚', desc: '话痨书生' },
  { title: '柳娘', desc: '客栈老板娘' },
];
check('搜索: 空关键词返回全部', F.filterEntries(entries, '').length, 3);
check('搜索: 匹配标题', F.filterEntries(entries, '徐').map((e) => e.title), ['徐渭']);
check('搜索: 匹配描述', F.filterEntries(entries, '书生').map((e) => e.title), ['沈砚']);
check('搜索: 忽略大小写', F.filterEntries([{ title: 'Alice', desc: '' }], 'alice').length, 1);
check('搜索: 无匹配', F.filterEntries(entries, '不存在').length, 0);
check('搜索: 不修改原数组', (() => { F.filterEntries(entries, ''); return entries.length; })(), 3);

/* ---------- uniqueTitle ---------- */
check('去重: 无冲突', F.uniqueTitle('徐渭', ['沈砚']), '徐渭');
check('去重: 一次冲突', F.uniqueTitle('徐渭', ['徐渭']), '徐渭 2');
check('去重: 多次冲突', F.uniqueTitle('徐渭', ['徐渭', '徐渭 2', '徐渭 3']), '徐渭 4');
check('去重: 空标题兜底', F.uniqueTitle('', []), '未命名');
check('去重: 空标题冲突', F.uniqueTitle('  ', ['未命名']), '未命名 2');

/* ---------- worldbookCandidates ---------- */
const wbEntries = [
  { name: '徐渭', content: '冷漠剑客，佩剑「霜白」。', enabled: true },
  { name: '沈砚', content: '话痨书生。', enabled: true },
  { name: '', content: '没有名字的条目' },
  { name: '柳娘', content: '客栈老板娘。', enabled: false },
];
check('世界书: 跳过无名条目', F.worldbookCandidates(wbEntries, [], '').length, 3);
check('世界书: 跳过已导入', F.worldbookCandidates(wbEntries, ['徐渭'], '').map((c) => c.name).sort(), ['沈砚', '柳娘'].sort());
check('世界书: 关键词匹配名字', F.worldbookCandidates(wbEntries, [], '沈').map((c) => c.name), ['沈砚']);
check('世界书: 关键词匹配内容', F.worldbookCandidates(wbEntries, [], '佩剑').map((c) => c.name), ['徐渭']);
check('世界书: 摘要截断', F.worldbookCandidates([{ name: 'x', content: 'a'.repeat(200) }], [], '')[0].preview.length, 60);
check('世界书: 摘要压缩空白', F.worldbookCandidates([{ name: 'x', content: 'a\n\n  b' }], [], '')[0].preview, 'a b');
check('世界书: 保留禁用标记', F.worldbookCandidates(wbEntries, [], '').find((c) => c.name === '柳娘').enabled, false);
check('世界书: 中文排序', F.worldbookCandidates(wbEntries, [], '').map((c) => c.name).length, 3);
check('世界书: 空输入', F.worldbookCandidates(null, null, null).length, 0);

/* ---------- NPC 名字规整与判定 ---------- */
check('NPC名: 去括号', F.normalizeNpcName('【徐渭】'), '徐渭');
check('NPC名: 去 NPC 前缀', F.normalizeNpcName('NPC-沈砚'), '沈砚');
check('NPC名: 去角色前缀', F.normalizeNpcName('角色：柳娘'), '柳娘');
check('NPC判定: 正常人名', F.isLikelyPersonName('徐渭', false), true);
check('NPC判定: 停用词', F.isLikelyPersonName('时间', false), false);
check('NPC判定: 代词', F.isLikelyPersonName('他', true), false);
check('NPC判定: 弱标签单字拒绝', F.isLikelyPersonName('燕', false), false);
check('NPC判定: 强标签单字放行', F.isLikelyPersonName('燕', true), true);
check('NPC判定: 虚词结尾拒绝', F.isLikelyPersonName('众人就', false), false);
check('NPC判定: 英文名', F.isLikelyPersonName('Alice', false), true);
check('NPC判定: 过长拒绝', F.isLikelyPersonName('这是一个非常非常长的条目标题啊', false), false);

/* ---------- 台词标签提取 ---------- */
check('台词: 名字加引号', F.extractSpeakerNames('徐渭：“走吧。”').map((s) => s.name), ['徐渭']);
check('台词: 方括号标签', F.extractSpeakerNames('【沈砚】你来了。').map((s) => s.name), ['沈砚']);
check('台词: 粗体标签', F.extractSpeakerNames('**柳娘**：客官里边请。').map((s) => s.name), ['柳娘']);
check('台词: 说道式', F.extractSpeakerNames('徐渭说道：“好。”').map((s) => s.name), ['徐渭']);
check('台词: 笑道式', F.extractSpeakerNames('沈砚笑道：“妙。”').map((s) => s.name), ['沈砚']);
check('台词: 带动作括号', F.extractSpeakerNames('柳娘（擦着桌子）：“来了。”').map((s) => s.name), ['柳娘']);
check('台词: 多行多人', F.extractSpeakerNames('徐渭：“走。”\n沈砚：“等等我。”').map((s) => s.name), ['徐渭', '沈砚']);
check('台词: 同人计数', F.extractSpeakerNames('徐渭：“走。”\n徐渭：“快点。”')[0].count, 2);
check('台词: 停用词不算人', F.extractSpeakerNames('时间：“夜里三更。”').length, 0);
check('台词: 代词不算人', F.extractSpeakerNames('他说道：“好。”').length, 0);
check('台词: 叙事句不误报', F.extractSpeakerNames('徐渭走进院子，看了看天色。').length, 0);
check('台词: 句中说话不猜', F.extractSpeakerNames('徐渭走进院子，说道：“好。”').length, 0);

/* ---------- 聊天记录扫描 ---------- */
const chatMsgs = [
  { message_id: 0, name: '旁白', role: 'assistant', message: '【徐渭】你来了。' },
  { message_id: 1, name: '徐渭', role: 'assistant', message: '沈砚：“等等我。”' },
  { message_id: 2, name: '用户', role: 'user', message: '柳娘：“客官里边请。”' },
  { message_id: 3, name: '徐渭', role: 'assistant', message: '徐渭看了沈砚一眼，没有说话。' },
];
const chatScan = F.scanChatForNpcs(chatMsgs, { excludeNames: ['徐渭'], dictionary: [{ name: '沈砚', aliases: ['砚哥'] }] });
check('聊天扫描: 排除主角色', chatScan.some((c) => c.name === '徐渭'), false);
check('聊天扫描: 台词发现新NPC', chatScan.some((c) => c.name === '柳娘'), true);
check('聊天扫描: 首次登场楼层', chatScan.find((c) => c.name === '柳娘').firstMessageId, 2);
check('聊天扫描: 词典提及计数', chatScan.find((c) => c.name === '沈砚').mentionCount, 1);
check('聊天扫描: 台词优先排序', chatScan[0].speakerCount > 0, true);
const groupScan = F.scanChatForNpcs([
  { message_id: 5, name: '沈砚', role: 'assistant', message: '（他笑了笑）' },
], {});
check('聊天扫描: 群聊发言人', groupScan[0].fromMessageName, true);
check('聊天扫描: 空输入', F.scanChatForNpcs(null, null).length, 0);

/* ---------- 世界书 NPC 分类 ---------- */
const npcWb = [
  { name: '徐渭', content: '徐渭，二十七岁，冷漠剑客。性格孤僻，外貌清瘦，佩剑霜白。', enabled: true, strategy: { keys: ['徐渭', '渭哥'] } },
  { name: '青云城', content: '青云城位于大陆东部，人口三万，建筑多为青砖，街道宽阔。', enabled: true, strategy: { keys: ['青云城'] } },
  { name: 'NPC-柳娘', content: '柳娘是客栈老板娘，性格爽利，声音清脆，穿着素色衣裙。', enabled: true, strategy: { keys: ['柳娘'] } },
  { name: '世界规则', content: '本世界灵气复苏，修炼分九境。', enabled: true, strategy: { keys: ['灵气', '修炼'] } },
];
const npcCands = F.worldbookNpcCandidates(npcWb, '江湖书');
check('NPC分类: 人物高分', npcCands.find((c) => c.name === '徐渭').score >= 4, true);
check('NPC分类: 地点低分', npcCands.find((c) => c.name === '青云城').score < 1, true);
check('NPC分类: 前缀剥离', npcCands.some((c) => c.name === '柳娘'), true);
check('NPC分类: 别名收集', npcCands.find((c) => c.name === '徐渭').aliases, ['渭哥']);
check('NPC分类: 高分排前', npcCands[0].score >= npcCands[npcCands.length - 1].score, true);
check('NPC分类: 空输入', F.worldbookNpcCandidates(null, '').length, 0);

/* ---------- 合并去重与描述 ---------- */
const merged = F.mergeNpcCandidates([
  { name: '徐渭', aliases: ['渭哥'], score: 6, worldbook: '江湖书', entryName: '徐渭', preview: '冷漠剑客' },
  { name: '渭哥', aliases: [], score: 4, count: 3, firstMessageId: 4, lastMessageId: 9, sources: ['chat'] },
  { name: '沈砚', aliases: [], score: 5, count: 1, firstMessageId: 2, sources: ['chat'] },
  { name: '柳娘', aliases: [], score: 5, sources: ['greeting'] },
], { existingTitles: ['柳娘'], excludeNames: [] });
check('合并: 别名归并', merged.candidates.length, 2);
check('合并: 已有条目排除', merged.excludedCount, 1);
check('合并: 来源叠加', merged.candidates.find((c) => c.name === '徐渭').sources.includes('chat'), true);
check('合并: 世界书出处保留', merged.candidates.find((c) => c.name === '徐渭').worldbookEntries[0].worldbook, '江湖书');
check('描述: 含来源与登场', F.npcDesc(merged.candidates.find((c) => c.name === '徐渭')), 'NPC · 世界书「江湖书」 · 第4楼登场 · 出现3次 · 别名：渭哥');
check('描述: 最简', F.npcDesc({ name: '沈砚' }), 'NPC');

/* ---------- 审查回归（v1.3.0 发布前审查修复） ---------- */
// 名字规整
check('规整: 括号段前缀', F.normalizeNpcName('【NPC】徐渭'), '徐渭');
check('规整: 括号注释后缀', F.normalizeNpcName('徐渭（剑客）'), '徐渭');
check('规整: 设定后缀', F.normalizeNpcName('徐渭的详细设定'), '徐渭');
check('规整: 敬称后缀', F.normalizeNpcName('徐渭大人'), '徐渭');
check('规整: 角色卡不削', F.normalizeNpcName('角色卡'), '角色卡');
check('规整: NPC贴名', F.normalizeNpcName('NPC徐渭'), '徐渭');
// 人名判定
check('NPC判定: 角色不是人名', F.isLikelyPersonName('角色', false), false);
check('NPC判定: 内心标签拒绝', F.isLikelyPersonName('徐渭的内心', true), false);
check('NPC判定: 缩略语拒绝', F.isLikelyPersonName('NPC', true), false);
check('NPC判定: 英文长名放行', F.isLikelyPersonName('Mary Jane Watson', false), true);
check('NPC判定: 正则残片拒绝', F.isLikelyPersonName('/徐渭|渭哥/', false), false);
// 台词提取
check('台词: 同行第二说话人', F.extractSpeakerNames('徐渭：“走。”沈砚：“等等。”').map((s) => s.name), ['徐渭', '沈砚']);
check('台词: 无引号冒号式', F.extractSpeakerNames('柳娘：客官里边请。').map((s) => s.name), ['柳娘']);
check('台词: 粗体无冒号', F.extractSpeakerNames('**徐渭**“走。”').map((s) => s.name), ['徐渭']);
check('台词: 列表标记行', F.extractSpeakerNames('- 徐渭：“走。”').map((s) => s.name), ['徐渭']);
check('台词: HTML包裹', F.extractSpeakerNames('<div>徐渭：“走。”</div>').map((s) => s.name), ['徐渭']);
check('台词: 代码块忽略', F.extractSpeakerNames('```\n徐渭：“走。”\n```').length, 0);
check('台词: 系统提示不算人', F.extractSpeakerNames('系统提示：“任务完成。”').length, 0);
check('台词: 状态栏不算人', F.extractSpeakerNames('好感度：+5').length, 0);
check('台词: 强标签掌柜放行', F.extractSpeakerNames('【掌柜】客官请。').map((s) => s.name), ['掌柜']);
check('台词: 弱标签掌柜拦截', F.extractSpeakerNames('掌柜：“客官请。”').length, 0);
check('台词: 信上写道不误报', F.extractSpeakerNames('信上写道：“速归。”').length, 0);
check('台词: 副词不粘名', F.extractSpeakerNames('徐渭缓缓说道：“好。”').map((s) => s.name), ['徐渭']);
check('台词: 轻声说道', F.extractSpeakerNames('徐渭轻声说道：“好。”').map((s) => s.name), ['徐渭']);
check('台词: 章节标记不算人', F.extractSpeakerNames('第一章：风起').length, 0);
check('台词: 金币状态不算人', F.extractSpeakerNames('金币：100').length, 0);
// 聊天扫描
const sysScan = F.scanChatForNpcs([
  { message_id: 0, name: '旁白', role: 'system', message: '徐渭：“走。”' },
], {});
check('聊天扫描: 旁白楼层台词照扫', sysScan.length, 1);
check('聊天扫描: 旁白楼层不计发言人', sysScan[0].fromMessageName, false);
const dupDictScan = F.scanChatForNpcs([
  { message_id: 1, name: '旁白', role: 'assistant', message: '徐渭走进院子。' },
], { dictionary: [{ name: '徐渭', aliases: [] }, { name: '徐渭', aliases: ['渭哥'] }] });
check('聊天扫描: 词典去重不翻倍', dupDictScan.find((c) => c.name === '徐渭').mentionCount, 1);
const oneCharDict = F.scanChatForNpcs([
  { message_id: 1, name: '旁白', role: 'assistant', message: '燕子飞过屋檐。' },
], { dictionary: [{ name: '燕', aliases: [] }] });
check('聊天扫描: 单字词条不匹配', oneCharDict.length, 0);
// 世界书分类
const regexKeyCands = F.worldbookNpcCandidates([
  { name: '徐渭', content: '徐渭，性格孤僻。', enabled: true, use_regex: true, strategy: { keys: ['/徐渭|渭哥/'] } },
], '江湖书');
check('NPC分类: 正则触发词不当别名', regexKeyCands[0].aliases, []);
const regexpObjCands = F.worldbookNpcCandidates([
  { name: '顾长风', content: '顾长风，性格豪爽，外貌粗犷。', enabled: true, strategy: { keys: [/顾长风|长风/] } },
], '江湖书');
check('NPC分类: RegExp触发词滤掉', regexpObjCands[0].aliases, []);
const laozhouCands = F.worldbookNpcCandidates([
  { name: '老周', content: '老周是云来客栈的掌柜，年龄五十，性格圆滑。', enabled: true, strategy: { keys: ['老周', '掌柜'] } },
], '聊天书');
check('NPC分类: 称呼触发词留作别名', laozhouCands[0].aliases, ['掌柜']);
const laozhouMerged = F.mergeNpcCandidates([
  { ...laozhouCands[0], sources: ['worldbook'] },
  { name: '掌柜', aliases: [], score: 4, count: 1, firstMessageId: 3, sources: ['chat'] },
], { excludeNames: [], existingTitles: [] });
check('NPC合并: 聊天掌柜并入老周', laozhouMerged.candidates.length, 1);
check('NPC合并: 老周带聊天来源', laozhouMerged.candidates[0].sources.includes('chat'), true);
const enCands = F.worldbookNpcCandidates([
  { name: 'Alice', content: 'name: Alice\nage: 20\ngender: female\npersonality: cheerful\nappearance: blonde hair', enabled: true, strategy: { keys: ['Alice'] } },
], 'EN');
check('NPC分类: 英文字段识别', enCands[0].score >= 3, true);
const ruleCands = F.worldbookNpcCandidates([
  { name: '角色扮演规则', content: '扮演时注意性格与关系变化。', enabled: true, strategy: { keys: ['规则'] } },
], '江湖书');
check('NPC分类: 规则条目低分', ruleCands.length === 0 || ruleCands[0].score < 1, true);
const noNameCands = F.worldbookNpcCandidates([
  { name: '', content: '柳娘，性格爽利，声音清脆。', enabled: true, strategy: { keys: ['柳娘'] } },
], '江湖书');
check('NPC分类: 空条目名兜底', noNameCands[0].entryName, '柳娘');
// 合并
const aliasExclude = F.mergeNpcCandidates([
  { name: '渭哥', aliases: ['徐渭'], score: 5, sources: ['chat'] },
], { excludeNames: ['徐渭'] });
check('合并: 别名命中排除名单', aliasExclude.candidates.length, 0);
const dupExclude = F.mergeNpcCandidates([
  { name: '柳娘', aliases: [], score: 5, sources: ['greeting'] },
  { name: '柳娘', aliases: [], score: 4, sources: ['chat'] },
], { existingTitles: ['柳娘'] });
check('合并: 跳过计数按人头', dupExclude.excludedCount, 1);

/* ---------- v1.3.3 回归：别名复扫重现 / 群成员排除 ---------- */
// 已导入老周后复扫：聊天侧以别名「掌柜」出现的同一人不能再以独立候选重现
const aliasRescan = F.mergeNpcCandidates([
  { name: '老周', aliases: ['掌柜'], score: 5, sources: ['worldbook'] },
  { name: '掌柜', aliases: [], score: 4, count: 1, firstMessageId: 3, sources: ['chat'] },
], { existingTitles: ['老周'] });
check('复扫去重: 别名不重现', aliasRescan.candidates.length, 0);
check('复扫去重: 主名别名只计一人', aliasRescan.excludedCount, 1);
// 顺序颠倒（别名候选在前）结果相同
const aliasRescanRev = F.mergeNpcCandidates([
  { name: '掌柜', aliases: [], score: 4, count: 1, firstMessageId: 3, sources: ['chat'] },
  { name: '老周', aliases: ['掌柜'], score: 5, sources: ['worldbook'] },
], { existingTitles: ['老周'] });
check('复扫去重: 顺序无关', aliasRescanRev.candidates.length, 0);
check('复扫去重: 顺序无关计数', aliasRescanRev.excludedCount, 1);
// 排除名单命中主名时，其别名同样被拦；别名链隔一层也拦得住
const aliasChain = F.mergeNpcCandidates([
  { name: '老周', aliases: ['掌柜'], score: 5, sources: ['worldbook'] },
  { name: '掌柜', aliases: ['周掌柜'], score: 4, sources: ['chat'] },
  { name: '周掌柜', aliases: [], score: 3, sources: ['chat'] },
  { name: '柳娘', aliases: [], score: 5, sources: ['chat'] },
], { excludeNames: ['老周'] });
check('复扫去重: 别名链全拦', aliasChain.candidates.map((c) => c.name), ['柳娘']);
check('复扫去重: 别名链计一人', aliasChain.excludedCount, 1);
// 未导入时正常别名合并不能被误伤
const aliasMergeOk = F.mergeNpcCandidates([
  { name: '老周', aliases: ['掌柜'], score: 5, sources: ['worldbook'] },
  { name: '掌柜', aliases: [], score: 4, count: 1, firstMessageId: 3, sources: ['chat'] },
], { existingTitles: [], excludeNames: [] });
check('复扫去重: 正常合并保留', aliasMergeOk.candidates.length, 1);
check('复扫去重: 正常合并零跳过', aliasMergeOk.excludedCount, 0);
// 群聊成员排除（纯函数层）：成员与其别名被排除，非成员说话人保留
const groupExclude = F.mergeNpcCandidates([
  { name: '林澈', aliases: [], score: 5, sources: ['chat'] },
  { name: '沈砚', aliases: ['砚哥'], score: 5, sources: ['worldbook'] },
  { name: '砚哥', aliases: [], score: 4, sources: ['chat'] },
  { name: '阿棠', aliases: [], score: 4, sources: ['chat'] },
  { name: '徐渭', aliases: [], score: 4, sources: ['chat'] },
], { excludeNames: ['林澈', '沈砚'] });
check('群成员排除: 只剩非成员', groupExclude.candidates.map((c) => c.name).sort(), ['徐渭', '阿棠']);
check('群成员排除: 按人头计数', groupExclude.excludedCount, 2);

/* ---------- 审查回归（NPC 扫描误报） ---------- */
// 句号后面紧跟的代词台词：「他说：“”」不是人名。单字动词前的单字代词要剥掉，
// 否则整个「他说」会被当成 NPC，还因为算作发言人而被自动勾选
check('台词: 句后他说不算人', F.extractSpeakerNames('沈砚看了他一眼。他说：“好。”').length, 0);
check('台词: 句后我说不算人', F.extractSpeakerNames('徐渭点头。我说：“走吧。”').length, 0);
check('台词: 句后她答不算人', F.extractSpeakerNames('徐渭点头。她答：“好。”').length, 0);
check('台词: 行首他说不算人', F.extractSpeakerNames('他说：“好。”').length, 0);
check('台词: 单字动词不削真名', F.extractSpeakerNames('王道：“且慢。”').map((s) => s.name), ['王道']);
check('台词: 张问仍是人名', F.extractSpeakerNames('张问：“你是谁？”').map((s) => s.name), ['张问']);
check('台词: 有人不算人名', F.extractSpeakerNames('门口传来脚步声。有人说道：“来了。”').length, 0);
check('台词: 此人不算人名', F.extractSpeakerNames('来客落座。此人说：“请用茶。”').length, 0);
// 资料卡/状态表的字段标签（年龄：二十一）不是说话人
check('台词: 资料卡标签不算人', F.extractSpeakerNames('姓名：徐渭\n年龄：二十一\n性别：男\n身份：剑客\n性格：冷漠').length, 0);
check('台词: 装备栏标签不算人', F.extractSpeakerNames('武器：霜白\n称号：剑客\n种族：人类').length, 0);
check('NPC判定: 年龄不是人名', F.isLikelyPersonName('年龄', false), false);
check('NPC判定: 有人不是人名', F.isLikelyPersonName('有人', false), false);
const pronounScan = F.scanChatForNpcs([
  { message_id: 0, name: '林澈', role: 'assistant', message: '林澈推门进去。他说：“你来了。”' },
], { excludeNames: ['林澈'], dictionary: [] });
check('聊天扫描: 他说不进候选', pronounScan.map((c) => c.name), []);


/* ---------- clamp ---------- */
check('夹取: 正常', F.clamp(5, 0, 10), 5);
check('夹取: 下界', F.clamp(-5, 0, 10), 0);
check('夹取: 上界', F.clamp(50, 0, 10), 10);
check('夹取: NaN 兜底', F.clamp('x', 3, 10), 3);

/* ---------- v1.4.0：置顶/分组/排序 ---------- */
const oldEntry = F.normalizeEntry({ id: 'x1', title: '旧条目', desc: '', content: '甲：“|”' });
check('兼容: 旧条目 pinned 缺省 false', oldEntry.pinned, false);
check('兼容: 旧条目 group 缺省空', oldEntry.group, '');
check('兼容: 新字段规整', [F.normalizeEntry({ pinned: true, group: ' NPC ' }).pinned, F.normalizeEntry({ pinned: 'yes', group: 42 }).group], [true, '']);

const sortPool = [
  { id: 'a', title: '甲', useCount: 1, lastUsedAt: 100, pinned: false, group: 'NPC' },
  { id: 'b', title: '乙', useCount: 9, lastUsedAt: 50, pinned: false, group: '' },
  { id: 'c', title: '丙', useCount: 0, lastUsedAt: 0, pinned: true, group: '预设' },
  { id: 'd', title: '丁', useCount: 9, lastUsedAt: 200, pinned: false, group: 'NPC' },
];
check('排序: 添加顺序置顶在前', F.sortEntries(sortPool, 'created').map((e) => e.id), ['c', 'a', 'b', 'd']);
check('排序: 最近使用置顶在前', F.sortEntries(sortPool, 'recent').map((e) => e.id), ['c', 'd', 'a', 'b']);
check('排序: 最常用同频看最近', F.sortEntries(sortPool, 'frequent').map((e) => e.id), ['c', 'd', 'b', 'a']);
check('排序: 不改原数组顺序', sortPool.map((e) => e.id), ['a', 'b', 'c', 'd']);
check('分组: 列出分组名', F.entryGroups(sortPool), ['预设', 'NPC']);
check('分组: 按分组筛', F.filterByGroup(sortPool, 'NPC').map((e) => e.id), ['a', 'd']);
check('分组: 未分组', F.filterByGroup(sortPool, '').map((e) => e.id), ['b']);
check('分组: 全部', F.filterByGroup(sortPool, null).length, 4);
check('搜索: 能搜分组名', F.filterEntries(sortPool, '预设').map((e) => e.id), ['c']);

/* ---------- v1.4.0：占位符展开 ---------- */
check('占位符: char 展开光标修正',
  F.expandPlaceholders('{{char}}：“”', 10, { char: '徐渭', user: '阿宁' }),
  { text: '徐渭：“”', cursor: 4, missing: [] });
check('占位符: user 展开',
  F.expandPlaceholders('{{user}}说：“”', 10, { char: '徐渭', user: '阿宁' }).text,
  '阿宁说：“”');
check('占位符: 光标在占位符前不受影响',
  F.expandPlaceholders('“”{{char}}', 1, { char: '徐渭' }).cursor, 1);
check('占位符: 光标在占位符内停到替换末尾',
  F.expandPlaceholders('{{char}}：“”', 3, { char: '徐渭' }).cursor, 2);
check('占位符: 取不到名字原样保留',
  F.expandPlaceholders('{{char}}：“”', 9, { char: '', user: '阿宁' }),
  { text: '{{char}}：“”', cursor: 9, missing: ['char'] });
check('占位符: 大小写与空格容忍',
  F.expandPlaceholders('{{ Char }}', 10, { char: '徐渭' }).text, '徐渭');
check('占位符: 未知宏不展开',
  F.expandPlaceholders('{{time}}', 8, { char: '徐渭' }).text, '{{time}}');

/* ---------- v1.4.0：AI 名字解析 ---------- */
check('AI解析: 纯 JSON 数组', F.parseAiNpcNames('["徐渭","沈砚"]'), ['徐渭', '沈砚']);
check('AI解析: 带围栏与解释', F.parseAiNpcNames('提取结果如下：\n```json\n["徐渭", "柳娘"]\n```'), ['徐渭', '柳娘']);
check('AI解析: 逐行兜底', F.parseAiNpcNames('徐渭\n沈砚\n柳娘'), ['徐渭', '沈砚', '柳娘']);
check('AI解析: 去重与停用词', F.parseAiNpcNames('["徐渭","徐渭","他","青云城","NPC"]'), ['徐渭', '青云城']);
check('AI解析: 空返回', F.parseAiNpcNames(''), []);
check('AI解析: 非字符串元素跳过', F.parseAiNpcNames('[123, "徐渭", null]'), ['徐渭']);

/* ---------- v1.4.0：快捷键匹配 ---------- */
check('快捷键: Alt+P 命中', F.matchHotkey({ key: 'p', altKey: true }, 'alt+p'), true);
check('快捷键: 单按 P 不命中', F.matchHotkey({ key: 'p' }, 'alt+p'), false);
check('快捷键: Ctrl+Shift+P 命中', F.matchHotkey({ key: 'P', ctrlKey: true, shiftKey: true }, 'ctrl+shift+p'), true);
check('快捷键: Ctrl+P 不冒充 Ctrl+Shift+P', F.matchHotkey({ key: 'p', ctrlKey: true }, 'ctrl+shift+p'), false);
check('快捷键: Ctrl+. 命中', F.matchHotkey({ key: '.', ctrlKey: true }, 'ctrl+.'), true);
check('快捷键: 关闭时永不命中', F.matchHotkey({ key: 'p', altKey: true }, 'off'), false);
check('快捷键: 带 Meta 不命中', F.matchHotkey({ key: 'p', altKey: true, metaKey: true }, 'alt+p'), false);

/* ---------- v1.4.0：备份 payload 与 base64 ---------- */
check('base64: 中文 UTF-8', F.utf8ToBase64('企鹅'), Buffer.from('企鹅', 'utf8').toString('base64'));
check('base64: JSON 往返', Buffer.from(F.utf8ToBase64('{"a":"徐渭"}'), 'base64').toString('utf8'), '{"a":"徐渭"}');
check('base64: 空串', F.utf8ToBase64(''), '');

const backupPayload = F.buildBackupPayload({
  scriptVersion: '1.4.0',
  cardName: '林澈',
  globalEntries: [{ id: 'g1', title: '通用条目', desc: '', content: '甲：“|”', group: '预设', pinned: true }],
  cardEntries: [{ id: 'c1', title: '本卡条目', desc: '', content: '乙：“|”' }],
  globalImported: {},
  cardImported: { '江湖书': ['NPC-徐渭'] },
  settings: { sortMode: 'recent' },
});
check('备份: 带来源标记', [backupPayload.__企鹅提词板备份__, backupPayload.source], [true, 'auto-backup']);
const parsedBackup = F.parseBackupPayload(JSON.parse(JSON.stringify(backupPayload)));
check('备份: 解析回两池', [parsedBackup.global.map((e) => e.title), parsedBackup.card.map((e) => e.title)], [['通用条目'], ['本卡条目']]);
check('备份: 新字段往返保留', [parsedBackup.global[0].group, parsedBackup.global[0].pinned], ['预设', true]);
check('备份: 设置往返保留', parsedBackup.settings.sortMode, 'recent');
check('备份: 非提词板 JSON 拒绝', F.parseBackupPayload({ foo: 'bar' }), null);
check('备份: 无卡时 card 为 null', F.buildBackupPayload({ globalEntries: [], cardEntries: null }).card, null);

/* ---------- v1.4.1：bug 修复回归 ---------- */
// 多占位符：前一个展开的位移不能污染后一个的光标判断
check('占位符: 双占位符光标在末尾',
  F.expandPlaceholders('{{char}}和{{user}}说话', 19, { char: '徐', user: '阿宁宁宁' }),
  { text: '徐和阿宁宁宁说话', cursor: 8, missing: [] });
check('占位符: 双占位符光标在第二个内部',
  F.expandPlaceholders('{{char}}和{{user}}说话', 12, { char: '徐', user: '阿宁宁宁' }).cursor, 6);
check('占位符: 双占位符光标在两者之间',
  F.expandPlaceholders('{{char}}和{{user}}说话', 9, { char: '徐', user: '阿宁宁宁' }).cursor, 2);
check('占位符: 名字含 $ 特殊字符不被替换语义吞掉',
  F.expandPlaceholders('{{char}}：“|”'.replace('|', ''), 11, { char: "A$&B$'C" }).text,
  "A$&B$'C：“”");
check('占位符: 未闭合不展开',
  F.expandPlaceholders('{{char}：“”', 9, { char: '徐渭' }).text, '{{char}：“”');
check('截断: 不切坏代理对', F.sliceSafe('甲🐧乙', 2), '甲');
check('截断: 正常截断', F.sliceSafe('甲乙丙', 2), '甲乙');
check('AI解析: 对象数组取 name', F.parseAiNpcNames('[{"name":"徐渭"},{"name":"沈砚"}]'), ['徐渭', '沈砚']);
check('AI解析: 解释里再有方括号不吞结果', F.parseAiNpcNames('结果：["徐渭"] （共1人）[注]'), ['徐渭']);
check('AI解析: 尾随逗号容忍', F.parseAiNpcNames('["徐渭","沈砚",]'), ['徐渭', '沈砚']);
check('快捷键: 按住连发不命中', F.matchHotkey({ key: 'p', altKey: true, repeat: true }, 'alt+p'), false);
check('base64: 落单代理按 U+FFFD 编码',
  F.utf8ToBase64('a\ud800b'), Buffer.from('a\ufffdb', 'utf8').toString('base64'));
check('兼容: 负数次数夹回 0', F.normalizeEntry({ useCount: -5 }).useCount, 0);
check('兼容: 离谱 lastUsedAt 夹到 now 不清零', Math.abs(F.normalizeEntry({ lastUsedAt: 1e20 }).lastUsedAt - Date.now()) < 5000, true);
check('兼容: 超长分组名截断', F.normalizeEntry({ group: '组'.repeat(80) }).group.length, 30);
check('备份: 普通导出 JSON 无导入记录时返回 null 不清记录',
  F.parseBackupPayload({ __企鹅提词板__: true, global: [], card: [] }).importedWorldbookEntries, null);
check('备份: settings 是数组时拒绝', F.parseBackupPayload({ __企鹅提词板备份__: true, global: [], settings: [1] }).settings, null);
check('备份: 导入记录是数组时按缺失处理',
  F.parseBackupPayload({ __企鹅提词板备份__: true, global: [], importedWorldbookEntries: { global: [], card: {} } }).importedWorldbookEntries.global, null);

/* ---------- v1.4.2 第一批：版本/注入纯逻辑 ---------- */
check('版本: 剥 v 前缀', F.compareVersion('v1.18.0', '1.18.0'), 0);
check('版本: 预发布小于正式', F.compareVersion('1.18.0-beta', '1.18.0'), -1);
check('版本: 正式大于预发布', F.compareVersion('1.18.0', '1.18.0-beta'), 1);
check('版本: 预发布序号', F.compareVersion('1.18.0-beta.2', '1.18.0-beta.10'), -1);
// append 不吞尾空白（v1.4.2 行为变更，旧预期「只有空白视为空」作废）
check('追加: 纯空白保留并换行', F.buildInjectedValue('   ', 3, 3, 'b', 1, 'append', '\n'), { value: '   \nb', cursor: 5 });
check('追加: none 原样接尾空白', F.buildInjectedValue('a  ', 3, 3, 'b', 1, 'append', ''), { value: 'a  b', cursor: 4 });
check('追加: space 已有尾空白不补', F.buildInjectedValue('a ', 2, 2, 'b', 1, 'append', ' '), { value: 'a b', cursor: 3 });
check('追加: space 无尾空白补一格', F.buildInjectedValue('a', 1, 1, 'b', 1, 'append', ' '), { value: 'a b', cursor: 3 });
check('追加: newline 归一尾随换行序列', F.buildInjectedValue('a\n\n\n', 4, 4, 'b', 1, 'append', '\n'), { value: 'a\nb', cursor: 3 });
check('追加: newline 保留非换行尾空白', F.buildInjectedValue('a   ', 4, 4, 'b', 1, 'append', '\n'), { value: 'a   \nb', cursor: 6 });
check('注入拼装: 光标夹到片段内', F.buildInjectedValue('abcd', 2, 2, 'XY', -5, 'cursor'), { value: 'abXYcd', cursor: 2 });
check('注入拼装: 选区取整', F.buildInjectedValue('abcd', 1.9, 2.9, 'X', 1, 'cursor'), { value: 'aXcd', cursor: 2 });
check('注入拼装: NaN 选区按末尾', F.buildInjectedValue('abc', NaN, NaN, 'X', 1, 'cursor'), { value: 'abcX', cursor: 4 });
check('注入拼装: NaN 光标按片段末尾', F.buildInjectedValue('a', 1, 1, 'bc', NaN, 'append', ''), { value: 'abc', cursor: 3 });
check('标记: CRLF 归一', F.parseContent('甲\r\n乙|丙'), { text: '甲\n乙丙', cursor: 3 });
check('标记: CR 归一', F.parseContent('甲\r乙|'), { text: '甲\n乙', cursor: 3 });
check('占位符: 转义注入字面量', F.expandPlaceholders('\\{{char}}：“”', 12, { char: '徐渭' }).text, '{{char}}：“”');
check('占位符: 转义不记 missing', F.expandPlaceholders('\\{{user}}', 9, {}).missing, []);
check('默认内容: 标题占位符转义', F.defaultContent('{{char}}'), '\\{{char}}：“|”');
check('默认内容: 转义后注入字面量',
  F.expandPlaceholders(F.parseContent(F.defaultContent('{{user}}')).text, 99, { user: '阿宁' }).text,
  '{{user}}：“”');

/* ---------- v1.4.2：settings/source 白名单与危险键 ---------- */
{
  const s = F.sanitizeSettings({
    injectMode: 'cursor', autoCloseAfterInject: 'false', aiNpcExtract: 'true',
    unknownKey: 1, __proto__: { polluted: true }, lastBackupAt: 1e20,
    ballPosition: { x: 1, y: 2, z: 3 }, backupFileName: '../evil.json',
  });
  check('设置: 未知键不保留', 'unknownKey' in s, false);
  check('设置: 字符串 false 不算布尔', s.autoCloseAfterInject, true);
  check('设置: 字符串 true 不开启 AI', s.aiNpcExtract, false);
  check('设置: 原型不被 __proto__ 污染', !('polluted' in s) && Object.getPrototypeOf(s) !== null, true);
  check('设置: lastBackupAt 未来夹到 now 不清零', Math.abs(s.lastBackupAt - Date.now()) < 5000, true);
  check('设置: 位置只留 xy', s.ballPosition, { x: 1, y: 2 });
  check('设置: 危险备份名拒绝', s.backupFileName, '');
  check('设置: 合法枚举保留', s.injectMode, 'cursor');
}
{
  const e = F.normalizeEntry({
    title: '甲', createdAt: 1e20, updatedAt: -5, group: '组'.repeat(28) + '🐧🐧🐧',
    source: { type: 'worldbook', worldbook: '书', entryName: '甲', evil: 1, npcSources: ['chat', 'hack'] },
  });
  check('条目: createdAt 上限回退', e.createdAt <= Date.now() + 1000, true);
  check('条目: source 白名单', e.source, { type: 'worldbook', worldbook: '书', entryName: '甲', npcSources: ['chat'] });
  check('条目: 分组截断不切代理对', e.group.endsWith('🐧') && !/[\ud800-\udbff]$/.test(e.group), true);
  const src = { type: 'npc', npcSources: ['ai'] };
  const e2 = F.normalizeEntry({ source: src });
  src.npcSources.push('chat');
  check('条目: source 深拷贝', e2.source.npcSources, ['ai']);
}
{
  const imp = F.sanitizeImportedWorldbookEntries(JSON.parse(
    '{"__proto__":["甲"],"constructor":["乙"],"toString":"bad","江湖书":["徐渭",123,"徐渭"]}'));
  check('导入记录: __proto__ 世界书名安全', imp['__proto__'], ['甲']);
  check('导入记录: constructor 安全', imp.constructor, ['乙']);
  check('导入记录: 非字符串数组丢弃', 'toString' in imp, false);
  check('导入记录: 值过滤去重', imp['江湖书'], ['徐渭']);
  check('导入记录: 不污染原型', ({}).polluted, undefined);
  const store = { importedWorldbookEntries: {} };
  F.addImportedWorldbookEntry(store, '__proto__', '丙');
  check('导入记录: 写入危险键', store.importedWorldbookEntries['__proto__'], ['丙']);
  check('备份名: 合法', F.validBackupFileName('penguin-cue-card-backup.json'), true);
  check('备份名: 路径拒绝', F.validBackupFileName('../x.json'), false);
  check('备份名: 只认本脚本命名', [F.isOwnBackupFileName('penguin-cue-card-backup-1.json'),
    F.isOwnBackupFileName('other.json')], [true, false]);
  // v1.4.5 实机：uploadTavernFile 返回 /user/files/<文件名> 路径而非裸文件名
  check('v1.4.5备份名: 实机路径剥成裸文件名',
    F.normalizeBackupFileName('/user/files/penguin-cue-card-backup.json'),
    'penguin-cue-card-backup.json');
  check('v1.4.5备份名: users/files 前缀同样剥',
    F.normalizeBackupFileName('users/files/penguin-cue-card-backup-prerestore.json'),
    'penguin-cue-card-backup-prerestore.json');
  check('v1.4.5备份名: 裸文件名原样',
    F.normalizeBackupFileName('penguin-cue-card-backup.json'),
    'penguin-cue-card-backup.json');
  check('v1.4.5备份名: 未知目录路径拒绝',
    F.normalizeBackupFileName('/etc/penguin-cue-card-backup.json'), '');
  check('v1.4.5备份名: files 下再嵌子目录拒绝',
    F.normalizeBackupFileName('/user/files/sub/penguin-cue-card-backup.json'), '');
  check('v1.4.5备份名: 穿越路径拒绝',
    F.normalizeBackupFileName('../penguin-cue-card-backup.json'), '');
  check('v1.4.5备份名: 非字符串拒绝',
    [F.normalizeBackupFileName(undefined), F.normalizeBackupFileName({ ok: true })], ['', '']);
  check('v1.4.5设置: 带路径的 backupFileName 归一化落盘',
    F.sanitizeSettings({ backupFileName: '/user/files/penguin-cue-card-backup.json' }).backupFileName,
    'penguin-cue-card-backup.json');
  // v1.4.6 实机：跨 realm Error 过不了 instanceof，JSON.stringify 只剩 {}
  const crossRealmError = {};
  Object.defineProperty(crossRealmError, 'name', { value: 'Error' });
  Object.defineProperty(crossRealmError, 'message', { value: 'character save failed' });
  check('v1.4.6日志: 跨 realm Error 取到 message',
    F.formatLogArg(crossRealmError), 'Error: character save failed');
  check('v1.4.6日志: 带 status/code 一并显示',
    F.formatLogArg({ name: 'HttpError', message: 'bad', status: 400, code: 'E1' }),
    'HttpError: bad（status=400，code=E1）');
  check('v1.4.6日志: 普通对象仍 JSON',
    [F.formatLogArg({}), F.formatLogArg('文本'), F.formatLogArg(null), F.formatLogArg(undefined)],
    ['{}', '文本', 'null', 'undefined']);
  check('v1.4.6空池: 无条目无记录算空',
    F.isEmptyStore({ entries: [], importedWorldbookEntries: {} }), true);
  check('v1.4.6空池: 有条目不算空',
    F.isEmptyStore({ entries: [{ id: 'a' }], importedWorldbookEntries: {} }), false);
  check('v1.4.6空池: 有导入记录不算空',
    F.isEmptyStore({ entries: [], importedWorldbookEntries: { 江湖书: ['徐渭'] } }), false);
  check('v1.4.7备份路径: 裸文件名拼 /user/files/',
    F.backupFilePath('penguin-cue-card-backup.json'), '/user/files/penguin-cue-card-backup.json');
  check('v1.4.7备份路径: 带路径输入先归一化',
    F.backupFilePath('/user/files/penguin-cue-card-backup.json'), '/user/files/penguin-cue-card-backup.json');
  check('v1.4.7备份路径: 非法名返回空',
    [F.backupFilePath('../evil.json'), F.backupFilePath('a/b.json'), F.backupFilePath(null)],
    ['', '', '']);
  check('v1.4.6空池: 导入记录全空数组算空',
    F.isEmptyStore({ entries: [], importedWorldbookEntries: { 江湖书: [] } }), true);
}
{
  const entries = [{ id: 'a', title: '甲' }, { id: 'a', title: '乙' }, { id: 'b', title: '丙' }];
  F.dedupeEntryIds(entries);
  check('去重 id: 后出现重新生成', entries[0].id === 'a' && entries[1].id !== 'a' && entries[2].id === 'b', true);
  const parsed = F.parseImportPayload({
    global: [], card: 'bad', settings: {}, importedWorldbookEntries: {}, mystery: 1,
  });
  check('导入解析: 忽略池警告', parsed.warnings.some((w) => w.includes('card')), true);
  check('导入解析: 忽略字段警告', parsed.warnings.some((w) => w.includes('settings')), true);
  check('导入解析: 未知字段警告', parsed.warnings.some((w) => w.includes('mystery')), true);
}

/* ---------- v1.4.2：NPC 扫描 ---------- */
check('NPC名: 粗体加括号注释', F.normalizeNpcName('**徐渭**（剑客）'), '徐渭');
check('NPC名: 括号注释加敬称', F.normalizeNpcName('徐渭（剑客）大人'), '徐渭');
check('NPC名: 分类括号段删除', F.normalizeNpcName('【NPC】徐渭'), '徐渭');
check('NPC名: 职业在外取括号内', F.normalizeNpcName('【徐渭】剑客'), '徐渭');
check('NPC判定: 状态字段大小写不敏感', [F.isLikelyPersonName('npc', true),
  F.isLikelyPersonName('Age', false), F.isLikelyPersonName('Hp', false),
  F.isLikelyPersonName('Narrator', true), F.isLikelyPersonName('叙述者', true)], [false, false, false, false, false]);
check('NPC判定: 人名加字段后缀拒绝', F.isLikelyPersonName('徐渭好感度', false), false);
check('NPC判定: 攻击力不是人名', F.isLikelyPersonName('攻击力', false), false);
check('台词: 英文空格名', F.extractSpeakerNames('Mary Jane Watson: "Hi."').map((x) => x.name), ['Mary Jane Watson']);
check('台词: 撇号名', F.extractSpeakerNames('O\'Brien: "Hi."').map((x) => x.name), ['O\'Brien']);
check('台词: 无冒号引号式', F.extractSpeakerNames('徐渭「走吧。」').map((x) => x.name), ['徐渭']);
check('台词: 无冒号弱标签计数', F.extractSpeakerNames('徐渭「走吧。」')[0].weakCount, 1);
check('台词: 内联方括号与分号', F.extractSpeakerNames('徐渭：“走。”；【沈砚】等等。').map((x) => x.name), ['徐渭', '沈砚']);
check('台词: 分号后说话人', F.extractSpeakerNames('徐渭：“走。”；沈砚：“等等。”').map((x) => x.name), ['徐渭', '沈砚']);
check('台词: 同行计数不重复', F.extractSpeakerNames('徐渭：“走。”沈砚：“等。”徐渭：“快。”')
  .find((x) => x.name === '徐渭').count, 2);
check('台词: 叙事动作名规整', F.extractSpeakerNames('徐渭转头笑着说道：“好。”').map((x) => x.name), ['徐渭']);
check('台词: 与此同时规整', F.extractSpeakerNames('与此同时，徐渭说道：“好。”').map((x) => x.name), ['徐渭']);
check('台词: 看着他人规整主语', F.extractSpeakerNames('徐渭看着沈砚说道：“好。”').map((x) => x.name), ['徐渭']);
check('台词: 纯叙事不误报', F.extractSpeakerNames('片刻之后，话音刚落。').length, 0);
check('台词: 状态栏英文不误报', F.extractSpeakerNames('Age: 20\nName: Alice\nLevel: 5\nHp: 100').length, 0);
check('台词: HTML 已知标签剥离不吞台词',
  F.extractSpeakerNames('<div class="x">徐渭：“走。”</div>').map((x) => x.name), ['徐渭']);
check('台词: 尖括号台词保留', F.extractSpeakerNames('徐渭：“<走>”').map((x) => x.name), ['徐渭']);
{
  const weakOnce = F.scanChatForNpcs([
    { message_id: 1, name: '旁白', role: 'assistant', message: '徐渭说道：“好。”' },
  ], {});
  check('聊天扫描: 弱标签单次降分', weakOnce[0].score, 3);
  const weakTwice = F.scanChatForNpcs([
    { message_id: 1, name: '旁白', role: 'assistant', message: '徐渭说道：“好。”' },
    { message_id: 2, name: '旁白', role: 'assistant', message: '徐渭说道：“走。”' },
  ], {});
  check('聊天扫描: 弱标签重复达标', weakTwice[0].score, 4);
  const latin = F.scanChatForNpcs([
    { message_id: 1, name: '旁白', role: 'assistant', message: 'Always remember this.' },
  ], { dictionary: [{ name: 'Al', aliases: [] }] });
  check('聊天扫描: 拉丁词边界', latin.length, 0);
  const common = F.scanChatForNpcs([
    { message_id: 1, name: '旁白', role: 'assistant', message: '祝你平安幸福。' },
  ], { dictionary: [{ name: '平安', aliases: [] }] });
  check('聊天扫描: 常见词名提及不计', common.length, 0);
  const aliasSpeaker = F.scanChatForNpcs([
    { message_id: 1, name: '旁白', role: 'assistant', message: '【掌柜】客官请。老周也在。' },
  ], { dictionary: [{ name: '老周', aliases: ['掌柜'] }] });
  check('聊天扫描: 别名说话人不重复提及',
    aliasSpeaker.find((c) => c.name === '老周') === undefined
      && aliasSpeaker.find((c) => c.name === '掌柜').count === 1, true);
}
{
  const wb = F.worldbookNpcCandidates([
    { name: '老周', content: '老周是云来客栈的掌柜。年龄：五十。性格：圆滑。', enabled: true, strategy: { keys: ['老周', '掌柜', '周掌柜', '老周头', '周伯', '阿周'] } },
    { name: '徐渭', content: '徐渭是青云宗弟子，位于青云城。性格：孤僻。外貌：清瘦。', enabled: true, strategy: { keys: ['徐渭'], keys_secondary: { keys: ['渭哥'] } } },
    { name: '沈砚/柳娘', content: '性格：各异。', enabled: true, strategy: { keys: ['沈砚', '柳娘'] } },
  ], '江湖书');
  check('世界书: 触发词多于4仍给分', wb.find((c) => c.name === '老周').score >= 4, true);
  check('世界书: 人物隶属不重扣', wb.find((c) => c.name === '徐渭').score >= 4, true);
  check('世界书: keys_secondary 弱别名', wb.find((c) => c.name === '徐渭').aliases.includes('渭哥'), true);
  check('世界书: 双人条目拆分', wb.filter((c) => ['沈砚', '柳娘'].includes(c.name)).length, 2);
  const aliasDedupe = F.worldbookNpcCandidates([
    { name: '徐渭', content: '性格：孤僻。', enabled: true, strategy: { keys: ['徐渭', '渭哥哥', '渭哥', '渭哥', '渭'] } },
  ], '书');
  check('世界书: 别名去重优先短称呼', aliasDedupe[0].aliases[0], '渭');
  check('世界书: 单字别名保留', aliasDedupe[0].aliases.includes('渭'), true);
}
{
  const shared = F.mergeNpcCandidates([
    { name: '老周', aliases: ['掌柜'], score: 5, sources: ['worldbook'], worldbook: '甲书', entryName: '老周' },
    { name: '老李', aliases: ['掌柜'], score: 5, sources: ['worldbook'], worldbook: '乙书', entryName: '老李' },
    { name: '掌柜', aliases: [], score: 4, count: 1, sources: ['chat'] },
  ], {});
  check('合并: 共享别名不合并两人', shared.candidates.length, 3);
  const sharedExclude = F.mergeNpcCandidates([
    { name: '老周', aliases: ['掌柜'], score: 5, sources: ['worldbook'], worldbook: '甲书', entryName: '老周' },
    { name: '老李', aliases: ['掌柜'], score: 5, sources: ['worldbook'], worldbook: '乙书', entryName: '老李' },
  ], { existingTitles: ['老周'] });
  check('合并: 共享别名不连带排除', sharedExclude.candidates.map((c) => c.name), ['老李']);
  const aiKeep = F.mergeNpcCandidates([
    { name: '徐渭', aliases: ['渭哥'], score: 6, sources: ['worldbook'], worldbookEntries: [{ worldbook: '江湖书', entryName: 'NPC-徐渭' }] },
    { name: '渭哥', aliases: [], score: 2, sources: ['ai'] },
  ], {});
  check('合并: AI二次合并保留世界书出处', aiKeep.candidates[0].worldbookEntries,
    [{ worldbook: '江湖书', entryName: 'NPC-徐渭' }]);
  check('合并: 显示名按可信度', aiKeep.candidates[0].name, '徐渭');
  const enabledAny = F.mergeNpcCandidates([
    { name: '杜衡', aliases: [], score: 5, enabled: false, sources: ['worldbook'], worldbook: '书', entryName: '杜衡' },
    { name: '杜衡', aliases: [], score: 4, enabled: true, sources: ['chat'], count: 1 },
  ], {});
  check('合并: 任一启用即启用', enabledAny.candidates[0].enabled, true);
  const titleSeq = F.mergeNpcCandidates([
    { name: '徐渭', aliases: [], score: 5, sources: ['chat'] },
  ], { existingTitles: ['徐渭 2'] });
  check('合并: 已有标题剥序号排除', titleSeq.candidates.length, 0);
  const caseFold = F.mergeNpcCandidates([
    { name: 'Alice', aliases: [], score: 5, sources: ['worldbook'], worldbook: '书', entryName: 'Alice' },
    { name: 'alice', aliases: [], score: 4, sources: ['chat'], count: 1 },
  ], {});
  check('合并: 拉丁 case-fold', caseFold.candidates.length, 1);
  check('合并: 显示名保留原文', caseFold.candidates[0].name, 'Alice');
  const greetingCount = F.mergeNpcCandidates([
    { name: '沈砚', aliases: [], score: 3, count: 1, firstMessageId: 0, sources: ['greeting'] },
    { name: '沈砚', aliases: [], score: 5, count: 2, firstMessageId: 0, sources: ['chat'] },
  ], {});
  check('合并: 开场白与第0楼不叠加计数', greetingCount.candidates[0].count, 2);
  const many = F.mergeNpcCandidates(
    Array.from({ length: 510 }, (_, i) => ({ name: `人物${i}号`, aliases: [], score: 1, sources: ['chat'] })), {});
  check('合并: 候选上限500', [many.candidates.length, many.truncatedCount], [500, 10]);
}
{
  // HTML 清理性能探针：80k 字符不应 O(n²)
  const probe = '<' + 'a'.repeat(80000);
  const t0 = Date.now();
  F.extractSpeakerNames(probe);
  check('台词: HTML清理不卡死', Date.now() - t0 < 1000, true);
}

/* ---------- v1.4.3 第一批：数据安全与解析 ---------- */
{
  const t0 = Date.now();
  const longLatin = F.extractSpeakerNames('word '.repeat(500));
  check('v143英文长行: 不误报', longLatin.length, 0);
  check('v143英文长行: 500词不回溯卡死', Date.now() - t0 < 500, true);
  check('v143台词: 带重音拉丁名', F.extractSpeakerNames('José García: "Hola."').map((x) => x.name), ['José García']);
  check('v143台词: 五词英文名', F.extractSpeakerNames('Mary Jane Watson Parker Smith: "Hi."').map((x) => x.name),
    ['Mary Jane Watson Parker Smith']);
}
check('v143名字: 剥 bidi 与控制符', F.normalizeNpcName('徐\u202e渭\u0007'), '徐渭');
check('v143名字: 剥零宽与 BOM', F.normalizeNpcName('\ufeff徐\u200b渭\u2060'), '徐渭');
check('v143名字: 保留 ZWNJ', F.normalizeNpcName('می\u200cخواهم'), 'می\u200cخواهم');
check('v143名字: 保留 ZWJ', F.normalizeNpcName('a\u200db'), 'a\u200db');
check('v143名字: 内部空白折叠', F.normalizeNpcName('Mary   Jane'), 'Mary Jane');
check('v143比较键: 空白折叠与 case-fold', F.npcCompareKey('  Mary   JANE '), 'mary jane');
check('v143判定: 纯标点拒绝', F.isLikelyPersonName('!!!', true), false);
check('v143判定: 纯 emoji 拒绝', F.isLikelyPersonName('🐧🐧', true), false);
check('v143判定: 阿拉伯多词名', F.isLikelyPersonName('محمد بن سلمان', false), true);
check('v143判定: 希伯来多词名', F.isLikelyPersonName('דוד כהן', false), true);
check('v143判定: 带重音拉丁多词名', F.isLikelyPersonName('José García', false), true);
check('v143判定: 波兰名', F.isLikelyPersonName('Łukasz Żółwik', false), true);
check('v143判定: 英文叙事句拒绝', F.isLikelyPersonName('the man said', false), false);
check('v143判定: 汉字多词叙事拒绝', F.isLikelyPersonName('他 转头 看向 窗外', false), false);
check('v143判定: 状态字段仍拒绝', F.isLikelyPersonName('徐渭好感度', false), false);
{
  const e = F.normalizeEntry({ title: '徐\u202e渭', desc: 'a\u0001b', content: '甲\n乙\t丙\u202e丁\u0007' });
  check('v143条目: 标题剥 bidi', e.title, '徐渭');
  check('v143条目: 描述剥控制符', e.desc, 'ab');
  check('v143条目: 内容保留换行制表剥其余', e.content, '甲\n乙\t丙丁');
  check('v143条目: 纯零宽标题视为空', F.normalizeEntry({ title: '\u200b\u2060\ufeff' }).title, '');
}
check('v143AI: 解释里 [2] 不抢结果', F.parseAiNpcNames('共[2]人，结果：["徐渭","沈砚"]'), ['徐渭', '沈砚']);
check('v143AI: 思考段假名不优先', F.parseAiNpcNames('思考：["甲某","乙某"]\n最终：["徐渭","沈砚"]'), ['徐渭', '沈砚']);
check('v143AI: 对象数组不取 aliases', F.parseAiNpcNames('[{"name":"徐渭","aliases":["渭哥"]},{"title":"沈砚","aliases":["阿砚"]}]'), ['徐渭', '沈砚']);
check('v143AI: 嵌套数组', F.parseAiNpcNames('[["徐渭"],["沈砚"]]'), ['徐渭', '沈砚']);
check('v143AI: 字符串内括号不截断', F.parseAiNpcNames('["徐]渭","沈砚"]'), ['沈砚']);
check('v143AI: 去重走比较键', F.parseAiNpcNames('["Alice","alice","ALICE"]'), ['Alice']);
{
  const t0 = Date.now();
  check('v143AI: 左括号洪水快速返回', F.parseAiNpcNames('['.repeat(100000)), []);
  check('v143AI: 左括号洪水不卡死', Date.now() - t0 < 500, true);
}
check('v143光标: 组合符中间吸附', F.parseContent('e|\u0301x').cursor, 2);
check('v143光标: ZWJ 中间吸附', F.snapGraphemeBoundary('👩\u200d💻x', 3) >= 5, true);
check('v143光标: 选区起点向后吸附', F.snapGraphemeBoundaryBack('e\u0301x', 1), 0);
check('v143搜索键: 全角折叠', F.searchKey('Ａｌｉｃｅ'), 'alice');
check('v143搜索: 全角关键词命中', F.filterEntries([{ title: 'Alice', desc: '', group: '' }], 'ＡＬＩ').length, 1);
check('v143去重键: case-fold 冲突', F.uniqueTitle('alice', ['Alice']), 'alice 2');
check('v143分组: 比较键归一', F.entryGroups([{ group: 'NPC' }, { group: 'npc ' }, { group: '预设' }]), ['预设', 'NPC']);

/* ---------- 汇总 ---------- */
/* ---------- v1.4.3 第三批：性能与上限 ---------- */
{
  const allocate = F.createTitleAllocator(['徐渭', '徐渭 2']);
  check('v143分配器: 同名递增', [allocate('徐渭'), allocate('徐渭'), allocate('新名')], ['徐渭 3', '徐渭 4', '新名']);
  const t0 = Date.now();
  const alloc2 = F.createTitleAllocator([]);
  let last = '';
  for (let i = 0; i < 5000; i++) last = alloc2('同名');
  check('v143分配器: 5000 同名毫秒级', [last, Date.now() - t0 < 500], ['同名 5000', true]);
  check('v143上限: 常量', [F.LIMITS.importEntries, F.LIMITS.pasteNames, F.LIMITS.entryTitle], [20000, 5000, 200]);
  const big = '条目内容'.repeat(2000);
  const b64 = F.utf8ToBase64(JSON.stringify({ entries: [{ title: '甲', content: big }] }));
  check('v143备份: 紧凑 JSON 可往返', JSON.parse(Buffer.from(b64, 'base64').toString('utf8')).entries[0].content, big);
  check('v143备份: 落单代理变替换符', Buffer.from(F.utf8ToBase64('a\ud800b'), 'base64').toString('utf8'), 'a\ufffdb');
  const san = F.sanitizeImportedWorldbookEntries({ 书: ['徐渭', '徐\u200b渭', '沈砚'] });
  check('v143世界书已导入: 比较键去重保首个', san, { 书: ['徐渭', '沈砚'] });
}

/* ---------- v1.4.4 第四轮：纯函数与存活变异回归 ---------- */
{
  // compareKey 不折全角（去重口径），searchKey 折全角（搜索口径）
  check('v145键: compareKey 与 searchKey 统一 NFKC（全角=半角，有意变更）', F.compareKey('Ａｌｉｃｅ') === F.compareKey('Alice'), true);
  check('v144键: searchKey 全角=半角', F.searchKey('Ａｌｉｃｅ'), F.searchKey('Alice'));
  check('v144标记: |a|b', F.parseContent('|a|b'), { text: 'a|b', cursor: 0 });
  check('v144条目: pinned 字符串 false', F.normalizeEntry({ pinned: 'false' }).pinned, false);
  check('v144条目: pinned 数字 1', F.normalizeEntry({ pinned: 1 }).pinned, false);
  // 光标恰在占位符起点：展开不推动光标；missing 去重
  const atStart = F.expandPlaceholders('{{char}}：“”', 0, { char: '徐渭' });
  check('v144占位符: 光标在起点不移', [atStart.text, atStart.cursor], ['徐渭：“”', 0]);
  check('v144占位符: missing 去重',
    F.expandPlaceholders('{{char}}与{{char}}和{{user}}', 99, {}).missing, ['char', 'user']);
  // AI 名字上限恰好 50；围栏段优先于围栏外竞争数组
  const names51 = Array.from({ length: 51 }, (_, i) => '甲' + String.fromCharCode(0x4e00 + i));
  check('v144AI: 51 个恰好截 50', F.parseAiNpcNames(JSON.stringify(names51)).length, 50);
  check('v144AI: 围栏段优先竞争',
    F.parseAiNpcNames('["甲某","乙某"]\n```json\n["徐渭","沈砚"]\n```'), ['徐渭', '沈砚']);
  // merge 别名保留 8 个
  const manyAliases = F.mergeNpcCandidates([{
    name: '徐渭', score: 6, sources: ['chat'],
    aliases: ['渭一', '渭二', '渭三', '渭四', '渭五', '渭六', '渭七', '渭八', '渭九', '渭十'],
  }], {});
  check('v144合并: 别名保留 8', manyAliases.candidates[0].aliases.length, 8);
  check('v144描述: count=1 无出现1次', F.npcDesc({ name: '沈砚', count: 1 }).includes('出现1次'), false);
  check('v144备份名: a..json 拒绝', F.validBackupFileName('a..json'), false);
  const unknown = F.parseImportPayload({
    global: [], u1: 1, u2: 2, u3: 3, u4: 4, u5: 5, u6: 6, u7: 7,
  });
  check('v144导入: 未知字段警告只列满 5 个',
    unknown.warnings.filter((w) => w.includes('未知字段')).length, 1);
  check('v144导入: 未知字段列名恰 5 个',
    (unknown.warnings.find((w) => w.includes('未知字段')) || '').split('、').length, 5);
  // 防重窗口边界（假时钟）：299ms 内算防重，300ms 不算，负差不算
  check('v144窗口: 299ms 内', F.withinWindow(1000, 1299, 300), true);
  check('v144窗口: 300ms 边界外', F.withinWindow(1000, 1300, 300), false);
  check('v144窗口: 负差不封锁', F.withinWindow(2000, 1000, 300), false);
  check('v144窗口: 撤销 6s 边界', [F.withinWindow(0, 5999, 6000), F.withinWindow(0, 6000, 6000)], [true, false]);
  // base64 大文本往返精确
  const bigAscii = 'a'.repeat(40000);
  check('v144base64: 40000 字节往返',
    Buffer.from(F.utf8ToBase64(bigAscii), 'base64').toString('utf8'), bigAscii);
  const bigZh = '企鹅提词板'.repeat(4000);   // 20000 字
  check('v144base64: 中文 20000 字往返',
    Buffer.from(F.utf8ToBase64(bigZh), 'base64').toString('utf8'), bigZh);
  // parseBackupPayload 先判非 null 再断言字段（防崩溃掩盖）
  const bp = F.parseBackupPayload({
    __企鹅提词板备份__: true, version: 1,
    global: [{ title: '甲', content: 'x' }, { title: '长'.repeat(201), content: 'x', group: '组'.repeat(31) }],
    card: [], settings: { autoBackup: false },
  });
  check('v144备份解析: 非 null', bp !== null, true);
  check('v144备份解析: 超限计数', bp && bp.oversizedCount, 1);
  check('v144备份解析: 分组截断计数', bp && bp.groupTruncatedCount, 1);
  check('v144备份解析: 不丢条目（恢复流程再过滤）', bp && bp.global.length, 2);
  // 分组截断幂等：截断后 trim，再规整不变
  const g1 = F.normalizeEntry({ group: '组'.repeat(29) + ' 尾巴' }).group;
  check('v144分组: 截断后无尾空白', g1.endsWith(' '), false);
  check('v144分组: 截断幂等', F.normalizeEntry({ group: g1 }).group, g1);
  // 标题分配器：超长基名截到上限、重名后缀留位且唯一
  const allocLong = F.createTitleAllocator([]);
  const t1 = allocLong('长'.repeat(250));
  const t2 = allocLong('长'.repeat(250));
  check('v144分配器: 超长截到 200', t1.length, 200);
  check('v144分配器: 重名后缀不超 200 且不同', [t2.length <= 200, t2 !== t1], [true, true]);
  // 粗体说话人不双计，与等价形式 count 一致
  const bold = F.extractSpeakerNames('**徐渭**：“走吧。”');
  const plain = F.extractSpeakerNames('徐渭：“走吧。”');
  check('v144台词: 粗体不双计', bold.length && bold[0].count, 1);
  check('v144台词: 粗体与普通 count 一致', bold[0].count, plain[0].count);
  const bold2 = F.extractSpeakerNames('他推门进来。**徐渭**：“走吧。”');
  check('v144台词: 叙事后粗体不双计', bold2.length && bold2[0].count, 1);
  // 别名平局与输入顺序无关（localeCompare 定序）
  const aliasA = F.mergeNpcCandidates([{ name: '徐渭', score: 6, sources: ['chat'], aliases: ['乙哥', '甲哥', '丙哥'] }], {});
  const aliasB = F.mergeNpcCandidates([{ name: '徐渭', score: 6, sources: ['chat'], aliases: ['丙哥', '甲哥', '乙哥'] }], {});
  check('v144别名: 平局定序与输入顺序无关',
    aliasA.candidates[0].aliases, aliasB.candidates[0].aliases);
  // AI 摘录：最新楼优先保留、预算不超、顺序恢复
  const lines = Array.from({ length: 30 }, (_, i) => `第${i}楼` + '字'.repeat(1000));
  const excerpt = F.buildAiExcerpt('开场白', lines);
  check('v144摘录: 含最新楼', excerpt.includes('第29楼'), true);
  check('v144摘录: 不含被挤掉的最旧楼', excerpt.includes('第0楼'), false);
  check('v144摘录: 顺序恢复（28 在 29 前）',
    excerpt.indexOf('第28楼') < excerpt.indexOf('第29楼'), true);
  const hugeLatest = F.buildAiExcerpt('', ['旧楼', '新'.repeat(9000)]);
  check('v144摘录: 最新单行超预算截该行保留', hugeLatest.includes('新'.repeat(100)), true);
  // 时间戳夹取策略
  const nowTs = Date.now();
  const futureEntry = F.normalizeEntry({
    createdAt: nowTs + 3600000, updatedAt: nowTs + 7200000, lastUsedAt: nowTs + 86400000 * 30,
  });
  check('v144时间: 一年内未来 createdAt 保留', futureEntry.createdAt, nowTs + 3600000);
  check('v144时间: updatedAt>=createdAt', futureEntry.updatedAt >= futureEntry.createdAt, true);
  check('v144时间: lastUsedAt 未来夹到 now', Math.abs(futureEntry.lastUsedAt - nowTs) < 5000, true);
  const ancient = F.normalizeEntry({ createdAt: nowTs + 86400000 * 400 });
  check('v144时间: 超一年未来 createdAt 回退 now', Math.abs(ancient.createdAt - nowTs) < 5000, true);
  // 排序未来时间不霸占：两条都未来夹到 now 后保持原序
  const sorted = F.sortEntries([
    { title: '甲', lastUsedAt: nowTs + 86400000 * 10 },
    { title: '乙', lastUsedAt: nowTs + 86400000 * 20 },
  ], 'recent');
  check('v144排序: 未来 lastUsedAt 不霸占', sorted.map((e) => e.title), ['甲', '乙']);
  // utf8 字节数
  check('v144字节: 中文 3 字节', F.utf8ByteLength('企鹅'), 6);
  check('v144字节: emoji 4 字节', F.utf8ByteLength('🐧'), 4);
  check('v144字节: 落单代理 3 字节', F.utf8ByteLength('a\ud800b'), 5);
  check('v144字节: 空串', F.utf8ByteLength(''), 0);
  // 日志截断省略标记
  check('v144日志截断: 带省略号', F.truncateForLog('字'.repeat(600), 500).endsWith('…'), true);
  check('v144日志截断: 短串原样', F.truncateForLog('短', 500), '短');
  // backedUpAt 校验
  check('v144备份时间: 非法为空', F.formatBackedUpAt('not-a-date'), '');
  check('v144备份时间: 远未来为空',
    F.formatBackedUpAt(new Date(nowTs + 86400000 * 30).toISOString()), '');
  check('v144备份时间: 正常非空',
    F.formatBackedUpAt(new Date(nowTs - 3600000).toISOString()).length > 0, true);
  // 超限口径共享
  check('v144超限: 标题超限', F.entryOversized({ title: '长'.repeat(201) }), true);
  check('v144超限: 正常不超', F.entryOversized({ title: '甲', desc: '', content: 'x' }), false);
  check('v144超限: 计数', F.countOversizedEntries([{ title: '甲' }, { title: '长'.repeat(201) }]), 1);
  check('v144分组截断计数', F.countGroupTruncatedEntries([{ group: '组'.repeat(31) }, { group: '短' }]), 1);
  // B8：折叠光标在字素簇内不替换整簇
  const grapheme = 'e\u0301x';   // e + 组合符 = 一个字素簇（2 码元）
  const collapsed = F.buildInjectedValue(grapheme, 1, 1, 'Y', 1, 'cursor');
  check('v144字素: 折叠光标不吞组合符', collapsed.value, 'e\u0301Yx');
  const selected = F.buildInjectedValue(grapheme, 0, 1, 'Y', 1, 'cursor');
  check('v144字素: 非折叠选区仍吸附整簇', selected.value, 'Yx');
}


/* ---------- 第五轮回归 ---------- */
{
  // A2 变异契约钉住
  check('v145契约: sliceSafe 落单代理原样', F.sliceSafe('\uD83D', 1), '\uD83D');
  check('v145契约: clamp max<min 取 min', F.clamp(5, 10, 0), 10);
  check('v145契约: filterByGroup undefined=全部',
    F.filterByGroup([{ title: '甲', group: 'A' }, { title: '乙', group: '' }], undefined).length, 2);
  // A1 NPC 负分
  const wbScore = (name, content, keys) => {
    const c = F.worldbookNpcCandidates([{ name, content, enabled: true, strategy: { keys: keys || [name] } }], '书');
    return c.length ? c[0].score : null;
  };
  check('v145NPC: 青云宗弟子三千低分', wbScore('青云宗', '青云宗弟子三千，威震江湖。') < 0, true);
  check('v145NPC: 临渊阁成员遍布低分', wbScore('临渊阁', '临渊阁成员遍布各地，消息灵通。') < 0, true);
  check('v145NPC: 青云城住在低分', wbScore('青云城', '青云城，住在城里的人多以经商为生。') < 3, true);
  check('v145NPC: 学府学生众多低分', wbScore('青云学府', '青云学府学生众多，藏书万卷。') < 3, true);
  check('v145NPC: 逗号式负信号轻扣', wbScore('霜白剑', '霜白剑，神兵利器，商店有售。') < 3, true);
  check('v145NPC: 非主语式负信号轻扣', wbScore('青云城', '大陆东部有一座青云城。') < 3, true);
  check('v145NPC: 林晚帝国公主不误伤', wbScore('林晚', '林晚是帝国公主。') >= 3, true);
  check('v145NPC: 沈砚王国骑士不误伤', wbScore('沈砚', '沈砚是王国骑士。') >= 3, true);
  check('v145NPC: 柳娘商店老板娘不误伤', wbScore('柳娘', '柳娘是商店老板娘。') >= 3, true);
  check('v145NPC: 有人物字段保自动勾选',
    wbScore('林晚', '林晚是帝国公主。性格：骄矜。外貌：明艳。') >= 4, true);
  check('v145NPC: 王大陆有人物字段对冲',
    wbScore('王大陆', '王大陆，性格：沉稳。外貌：高大。') >= 4, true);
  check('v145NPC: 李森林是猎户不误伤', wbScore('李森林', '李森林是猎户。') >= 3, true);
  check('v145NPC: 英文组织低分',
    wbScore('Shadow Guild', 'The Shadow Guild is a guild in the kingdom.', ['Shadow Guild']) < 3, true);
  check('v145NPC: 英文人物不误伤',
    wbScore('Alice', 'Alice is a knight of the kingdom. Personality: brave. Appearance: tall.', ['Alice']) >= 4, true);
  const dbl = F.worldbookNpcCandidates([
    { name: '沈砚/柳娘', content: '沈砚是帝国骑士。柳娘性格：爽利。', enabled: true, strategy: { keys: ['沈砚', '柳娘'] } },
  ], '书');
  check('v145NPC: 双人分段不双扣', dbl.every((c) => c.score >= 4), true);
  const polluted = F.mergeNpcCandidates([
    { name: '青云城', aliases: ['徐渭'], score: -1, sources: ['worldbook'], worldbook: '书', entryName: '青云城' },
    { name: '徐渭', aliases: [], score: 5, count: 2, sources: ['chat'] },
  ], {});
  check('v145合并: 低分地点别名不污染真人', polluted.candidates.length, 2);
  check('v145合并: 真人别名无地点',
    polluted.candidates.find((c) => c.name === '徐渭').aliases.includes('青云城'), false);
  // A3P4 顶层 keys / disable
  const topKeys = F.worldbookNpcCandidates([
    { name: '徐渭', content: '性格：孤僻。外貌：清瘦。', keys: ['徐渭', '渭哥'], disable: true },
  ], '书');
  check('v145世界书: 顶层 keys 兼容', topKeys[0].aliases.includes('渭哥'), true);
  check('v145世界书: disable 兼容', topKeys[0].enabled, false);
  check('v145世界书导入: disable 兼容',
    F.worldbookCandidates([{ name: '甲', content: 'x', disable: true }], [], '')[0].enabled, false);
  // B2 bidi / 搜索键 / 快捷键
  check('v145bidi: 标题剥 LRM/ALM/206A',
    F.normalizeEntry({ title: '甲\u200e乙\u061c丙\u206a丁' }).title, '甲乙丙丁');
  check('v145bidi: 内容保留 LRM 剥 ALM',
    F.normalizeEntry({ content: '甲\u200e乙\u061c丙' }).content, '甲\u200e乙丙');
  check('v145bidi: 展开名剥不可见',
    F.expandPlaceholders('{{char}}：“”', 9, { char: '徐\u202e渭' }).text, '徐渭：“”');
  check('v145搜索: 阿拉伯元音可搜', F.searchKey('مُحَمَّد'), F.searchKey('محمد'));
  check('v145搜索: 希伯来元音可搜', F.searchKey('שָׁלוֹם'), F.searchKey('שלום'));
  check('v145搜索: 土耳其 İ', F.searchKey('İstanbul').includes('istanbul'), true);
  check('v145快捷键: macOS Alt+P π/code',
    F.matchHotkey({ key: 'π', code: 'KeyP', altKey: true }, 'alt+p'), true);
  check('v145快捷键: Ctrl+Shift+. 放宽',
    F.matchHotkey({ key: '>', code: 'Period', ctrlKey: true, shiftKey: true }, 'ctrl+.'), true);
  // B2-23 粘贴解析
  const paste = F.parsePasteNames('1. 徐渭\n2、沈砚\t柳娘,徐渭;赵六\n- 王五');
  check('v145粘贴: 编号/tab/逗号/分号分隔', paste.names, ['徐渭', '沈砚', '柳娘', '赵六', '王五']);
  check('v145粘贴: 重名去重报数', paste.duplicates, 1);
  check('v145标题: tab 折叠为空格', F.normalizeEntry({ title: '甲\t乙' }).title, '甲 乙');
  // B4-41 尾空白 O(n)
  check('v145追加: 尾换行序列归一', F.buildInjectedValue('a \n  \n  ', 0, 0, 'b', 1, 'append').value, 'a\nb');
  const t0 = Date.now();
  const tailSpace = F.buildInjectedValue('a' + ' '.repeat(40000), 0, 0, 'b', 1, 'append');
  check('v145追加: 40k 尾空格不回溯', Date.now() - t0 < 500 && tailSpace.value.endsWith(' \nb'), true);
  // B4 上限/缓存/排序
  const bigBackup = F.parseBackupPayload({
    __企鹅提词板备份__: true,
    global: Array.from({ length: 20001 }, (_, i) => ({ title: `条目${i}` })),
    card: null,
  });
  check('v145备份: 条数上限截断报数', [bigBackup.global.length, bigBackup.truncatedCount], [20000, 1]);
  check('v145导入记录: 名字截断',
    Object.values(F.sanitizeImportedWorldbookEntries({ 书: ['名'.repeat(300)] }))[0][0].length, 200);
  check('v145条目: id 截断', F.normalizeEntry({ id: 'x'.repeat(300), title: '甲' }).id.length, 200);
  check('v145分组: numeric 排序',
    F.entryGroups([{ group: '第10组' }, { group: '第2组' }]), ['第2组', '第10组']);
  const cacheEntry = { title: '徐渭', desc: '', group: '' };
  F.filterEntries([cacheEntry], '徐');
  cacheEntry.title = '沈砚';
  check('v145搜索缓存: 字段变更失效', F.filterEntries([cacheEntry], '沈').length, 1);
}


console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
if (fail) {
  console.log('\n失败详情：');
  for (const f of failures) 
console.log(`  ✗ ${f}`);
  process.exit(1);
}
console.log('全部通过 ✓');
