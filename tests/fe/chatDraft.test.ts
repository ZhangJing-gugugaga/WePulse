import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestTasks, suggestFileTasks, suggestPastedTasks } from '../../src/lib/chatDraft.ts';
import { draftKey } from '../../src/lib/format.ts';

test('电脑微信多选粘贴按发言时间跨年推算，同名日报可以分日保存', () => {
  const result = suggestPastedTasks(
    '甲：\r\n2026年12月31日 23:58:09\r\n明天上午十点前提交日报\r\n\r\n乙\r\n2027年01月01日 0:03\r\n明天上午十点前提交日报',
    new Date(2027, 4, 10));
  assert.equal(result.error, '');
  assert.equal(result.days, 2);
  assert.equal(result.stamped, 2);
  const [a,b] = result.rows;
  assert.deepEqual(result.rows.map(i=>[i.title,i.day,i.time]),
    [['提交日报','2027-01-01','10:00'],['提交日报','2027-01-02','10:00']]);
  assert.match(a!.evidence, /2026-12-31 23:58 · 甲 · 明天/);
  assert.notEqual(draftKey(a!), draftKey(b!));
  assert.equal(draftKey(a!), draftKey({...a!, title:'提交 日报。'}));
});

test('混合单行表头和旧文本保留默认日期，附件卡片和结束语不生成事项', () => {
  const p = suggestPastedTasks('明天提交文档\n小 陈 2026/12/01 15:05\n明天下午三点前核对清单\n收到\n·丙\n2026年12月2日 12:03\n[文件] 请提交新版材料',
    new Date(2026,11,10));
  assert.equal(p.stamped, 2);
  assert.deepEqual(p.rows.map(r=>r.day), ['2026-12-11','2026-12-02']);
  assert.match(p.rows[1]!.evidence, /小 陈/);
});

test('无效表头日期或时间须核对，不把相对截止日默默移到别的日期', () => {
  for (const date of ['2026年2月29日 19:06', '2026-03-01 24:01', '2026/2/2 18:30:60']) {
    const result = suggestPastedTasks('甲\n'+date+'\n请明天交材料', new Date());
    assert.match(result.error, /第 2 行/);
    assert.deepEqual(result.rows, []);
  }
});

test('凌晨发出的明天与后天按发言日历推算，文件和粘贴用相同基准', () => {
  const text = '明天提交文档；后天整理报价；后天下午三点前填写问卷';
  const expected = [['2027-01-01',''],['2027-01-02',''],['2027-01-02','15:00']];
  const pasted = suggestPastedTasks('小周\n2026年12月31日 00:03\n'+text,new Date()).rows;
  const file = suggestFileTasks([{id:'qa',sender:'小周',sent:'2026-12-31 00:03',text}]);
  for (const rows of [pasted,file]) {
    assert.deepEqual(rows.map(r=>[r.day,r.time]),expected);
    assert.ok(rows[1]!.evidence.includes('后天'));
  }
});

test('单群记录按每条的原始发言时间解析，跨日同文和同条多事项可分别核对', () => {
  const entries = suggestFileTasks([
    {id:'first',sender:'甲',sent:'2026-12-31 23:59',text:'明天上午十点前发新版报价；请整理表格'},
    {id:'second',sender:'乙',sent:'2027-01-01 00:01',text:'明天上午十点前发新版报价'},
  ]);
  assert.deepEqual(entries.map(r=>r.day),['2027-01-01','','2027-01-02']);
  assert.deepEqual(entries.map(r=>r.chatKey),['first','first-1','second']);
  assert.match(entries[0]!.evidence,/23:59 · 甲/);
});

const parse = (text: string) => suggestTasks(text, new Date(2026, 11, 12, 16, 0));

test('按发言日推算隔夜截止并保留原话，不把被提到的人当成已确认的自己', () => {
  const source = '小陈：@你，明天上午十点前发新版报价';
  assert.deepEqual(parse(source), [{title:'发新版报价', day:'2026-12-13', time:'10:00', evidence:source, reason:'请核对收件人'}]);
});

test('统计行、已完成确认、取消、文件名和聊天时间戳不能当指派', () => {
  assert.deepEqual(parse('待处理任务 3 项\n已完成 2 项\n收到！\n报价.pdf\n不要再提交了\n小李 昨天 12:20\n已经提交了\nhttps://example.test/'), []);
});

test('同批重复行只出现一次，日期与模糊时间不虚构钟点', () => {
  const rows = parse('明天下午开会\n明天下午开会\n12月24日前提交清单');
  assert.deepEqual(rows.map(r => [r.title,r.day,r.time]), [['明天下午开会','2026-12-13',''],['提交清单','2026-12-24','']]);
});

test('多个时间请人核对，保留可见的时间语义', () => {
  const [row] = parse('今天16:00通知，明天10:00发新版报价');
  assert.equal(row?.reason,'请核对多个时间');
  assert.equal(row?.day,'');
  assert.ok(row?.title.includes('10:00'));
});

test('不同事项分别列出，给他人的请求也须确认', () => {
  const rows = parse('请在明天上午十点前发新版报价；帮我安排参会名单\n对方：我来整理表格');
  assert.equal(rows.length, 3);
  assert.equal(rows[0]?.title,'发新版报价');
  assert.equal(rows[2]?.reason,'请核对归属');
});
