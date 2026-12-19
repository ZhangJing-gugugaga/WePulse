import type { ArticleView, CommandArgs } from './contract';

export function articleSamples(now: string): ArticleView[] {
  const base = {
    groupId: 'g-project', groupName: '项目推进群', author: null,
    publishedAt: now, createdAt: now, fetchedAt: null, summarizedAt: null,
    summary: null, errorNote: null,
  };
  return [
    { ...base, url: 'https://mp.weixin.qq.com/s/demo-design', msgId: 701,
      title: '产品评审前，先把这三件事写清楚', officialName: '设计周刊',
      digest: '从需求到验收的评审清单', fetchStatus: 'summarized', fetchedAt: now, summarizedAt: now,
      summary: { oneLiner: '明确用户场景、取舍依据和可验证的验收条件。',
        keyPoints: ['先写出用户遇到的具体问题', '用一条完整流程验证方案'],
        actionItems: ['周五前补齐新版原型的验收清单'], tags: ['产品', '设计'] } },
    { ...base, url: 'https://mp.weixin.qq.com/s/demo-city', msgId: 702,
      title: '城市观察计划开放报名', officialName: '城市漫游指南',
      digest: '本周六沿江步行，记录街区的变化。', fetchStatus: 'pending' },
    { ...base, url: 'https://mp.weixin.qq.com/s/demo-workshop', msgId: 703,
      title: '冬季工作坊 · 材料与日程', officialName: '造物社',
      digest: '请在微信中完成验证后阅读。', fetchStatus: 'blocked', errorNote: '原文需要验证' },
  ];
}

export function listArticles(items: ArticleView[], args: CommandArgs<'articles_list'>) {
  const keyword = args.keyword?.trim().toLowerCase() ?? '';
  const matches = items.filter(a => (!args.groupId || a.groupId === args.groupId)
    && (!args.status || a.fetchStatus === args.status)
    && [a.title, a.officialName, a.digest, a.summary?.oneLiner].some(t => t?.toLowerCase().includes(keyword)));
  const start = args.offset ?? 0;
  return { items: matches.slice(start, start + (args.limit ?? 50)), total: matches.length };
}
