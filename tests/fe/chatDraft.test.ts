import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestTasks, suggestFileTasks } from '../../src/lib/chatDraft.ts';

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
