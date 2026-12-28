import test from 'node:test';
import assert from 'node:assert/strict';
import { activity, chatStreak, csvText, currentPeriod, duration, longestRun, timelineRows, timelineFilter, weekStart } from '../../src/library/analyticsTools.ts';

test('共同旅程跨年连续记录并列取较早一段，零记录不生成日期', () => {
  assert.deepEqual(chatStreak(['2024-01-05','2024-01-01','2023-12-31','2024-01-04','2024-01-05']),
    {length:2,start:'2023-12-31',end:'2024-01-01'});
  assert.deepEqual(chatStreak([]), {length:0,start:'',end:''});
});

test('跨年、闰年连续聊天和本地日期按自然日计算', () => {
  assert.equal(longestRun(['2024-01-01', '2023-12-31', '2024-01-01', '2024-01-03']), 2);
  assert.equal(longestRun(['2024-02-28', '2024-02-29', '2024-03-01']), 3);
  assert.equal(longestRun([]), 0);
  const date = new Date(2024, 0, 1, 0, 1);
  assert.equal(weekStart(new Date(2024, 0, 7)), '2024-01-01');
  assert.deepEqual(currentPeriod('7', date), { from: '2023-12-26', to: '2024-01-01' });
  assert.deepEqual(currentPeriod('year', date), { from: '2024-01-01', to: '2024-01-01' });
  assert.equal(duration(0), '不到 1 秒');
  assert.equal(duration(null), '暂无');
});

test('联络时间线支持未回复、群点名和人名筛选，导出逐项对应', () => {
  const base = { groupId: 'one', name: '小南', sender: '小南', sent: 0, received: 1, mine: false, at: 1700000000, end: 1700000001, excerpt: '确认吗？', myWait: null, peerWait: null };
  const rows = [
    { ...base, id: 1, kind: 'session' as const },
    { ...base, id: 2, kind: 'session' as const, sent: 1, myWait: 0 },
    { ...base, id: 3, kind: 'mention' as const, name: '设计组', excerpt: '@小月 请确认' },
  ];
  assert.deepEqual(timelineFilter(rows, 'unanswered', '').map(r => r.id), [1]);
  assert.deepEqual(timelineFilter(rows, 'mention', '设计').map(r => r.id), [3]);
  assert.deepEqual(timelineFilter(rows, 'all', '请确').map(r => r.id), [3]);
  const data = timelineRows(rows);
  assert.equal(data.length, 4);
  assert.ok(data[2]?.includes(0));
  assert.ok(data[3]?.includes('@小月 请确认'));
  const extra = [...rows, { ...base, id: 4, kind: 'session' as const, received: 0, sent: 3, mine: true },
    { ...base, id: 5, kind: 'mentionAll' as const }];
  assert.deepEqual(timelineFilter(extra, 'outgoing', '').map(r => r.id), [4]);
  assert.deepEqual(timelineFilter(extra, 'direct', '').map(r => r.id), [3]);
  assert.deepEqual(timelineFilter(extra, 'broadcast', '').map(r => r.id), [5]);
});

test('趋势保留空白日期与月份，跨年数据按年月区分', () => {
  const days = { '2024-02-28': 1, '2024-03-01': 2 };
  assert.deepEqual(activity(days).values, [1, 0, 2]);
  assert.deepEqual(activity(days, '2024-02-27','2024-03-02').values, [0, 1, 0, 2, 0]);
  const months = activity({ ...days, '2025-02-12': 5 });
  assert.equal(months.unit, '月');
  assert.equal(months.values.length, 13);
  assert.deepEqual(months.values.slice(0, 3), [1, 2, 0]);
  assert.equal(months.values.at(-1), 5);
  assert.deepEqual(activity({}).values, []);
});

test('CSV 带 BOM、转义引号与换行，防止电子表格公式注入', () => {
  const csv = csvText([['=2+5', '@张三', '  +cmd', 'a,b', 'x"y', '两\n行', -2]]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.equal(csv.slice(1), '"\'=2+5","\'@张三","\'  +cmd","a,b","x""y","两\n行","-2"\r\n');
});
