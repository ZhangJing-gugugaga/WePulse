import { useEffect, useState } from 'react';
import { ChevronDown, ExternalLink, Plus, RefreshCw } from 'lucide-react';
import { EVT, type ArticleView, type TodoDetail } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { listenEvent } from '../ipc/events';
import { toAppError } from '../lib/labels';

const statuses = { summarized: '已摘要', blocked: '需验证', deleted: '已删除', failed: '抓取失败', fetched: '仅卡片', pending: '仅卡片' };
const statusTones: Record<ArticleView['fetchStatus'], string> = {
  summarized: 'wp-kind--ok',
  fetched: 'wp-kind--muted',
  pending: 'wp-kind--muted',
  blocked: 'wp-kind--warn',
  failed: 'wp-kind--danger',
  deleted: 'wp-kind--danger',
};

function ArticleCard({ article, linked = false }: { article: ArticleView; linked?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(linked);
  const [feedback, setFeedback] = useState('');
  const { title, url, summary, fetchStatus } = article;
  async function run(action: 'add' | 'refresh' | 'open') {
    setBusy(true);
    setFeedback('');
    try {
      if (action === 'add') {
        await invokeCmd('article_add_todo', { url, title });
        setAdded(true);
        setFeedback('已加入待办');
      } else if (action === 'refresh') {
        const updated = await invokeCmd('article_summarize', { url, force: true }, 120000);
        setFeedback(updated.errorNote || statuses[updated.fetchStatus]);
      } else {
        await invokeCmd('open_external_url', { url });
      }
    } catch (e) { setFeedback(toAppError(e).userMessage); }
    finally { setBusy(false); }
  }
  return <article className="wp-article">
    <div className="wp-article-meta">{article.officialName || '公众号'} · {(article.publishedAt || article.createdAt).slice(0, 10)}
      <small className={`wp-kind ${statusTones[fetchStatus]}`}>{statuses[fetchStatus]}</small></div>
    <details>
      <summary>
        <span className="wp-article-title">{title}</span>
        <ChevronDown aria-hidden="true" size={15} />
        <span>{summary?.oneLiner || article.digest || article.errorNote || '暂无摘要'}</span>
      </summary>
      {article.errorNote && <p>{article.errorNote}</p>}
      {summary && <>
        <ul>{summary.keyPoints.map((v, i) => <li key={i}>{v}</li>)}</ul>
        {!!summary.actionItems.length && <strong>建议行动</strong>}
        <ul>{summary.actionItems.map((v, i) => <li key={i}>{v}</li>)}</ul>
      </>}
    </details>
    <div className="wp-article-tools">
      {!linked && <button type="button" className="wp-btn wp-article-primary" disabled={busy || added} onClick={() => void run('add')}><Plus aria-hidden="true" size={13}/>{added ? '已加入' : '加入待办'}</button>}
      <button type="button" className="wp-btn wp-article-secondary" disabled={busy} onClick={() => void run('refresh')}><RefreshCw aria-hidden="true" size={12}/>重新抓取</button>
      <button type="button" className="wp-btn wp-article-secondary" disabled={busy} onClick={() => void run('open')}><ExternalLink aria-hidden="true" size={12}/>打开原文</button>
    </div>
    {feedback && <small role="status">{feedback}</small>}
  </article>;
}

export function ArticlesView({ url }: { url?: string }) {
  const [items, setItems] = useState<ArticleView[]>([]);
  const [total, setTotal] = useState(0);
  const [limit, setLimit] = useState(20);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, refresh] = useState(0);
  useEffect(() => listenEvent(EVT.articlesChanged, () => refresh(n => n + 1)), []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const request = url
      ? invokeCmd('article_get', { url }).then(item => ({ items: [item], total: 1 }))
      : invokeCmd('articles_list', { limit });
    void request.then(page => {
      if (!active) return;
      setItems(page.items);
      setTotal(page.total);
    }).catch(e => { if (active) setError(toAppError(e).userMessage); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [url, limit, revision]);
  if (url && error) return null;
  return <section className="wp-articles" aria-label="公众号文章" aria-busy={loading}>
    {error ? <button type="button" className="wp-btn" onClick={() => refresh(n => n + 1)}>{error} · 重试</button>
      : !items.length && <p>{loading ? '正在读取文章…' : '所选会话中还没有公众号文章'}</p>}
    {items.map(a => <ArticleCard article={a} key={a.url} linked={!!url}/>)}
    {items.length < total && <button type="button" className="wp-btn" disabled={loading} onClick={() => setLimit(n => n + 20)}>加载更多</button>}
  </section>;
}

export function LinkedArticle({ detail }: { detail: TodoDetail }) {
  const source = [detail.actionText, detail.title, ...detail.sources.map(s => s.quoteText),
    ...detail.messageChain.map(m => m.text), ...detail.events.map(e => JSON.stringify(e.payload))].join(' ');
  const url = source.match(/https:\/\/mp\.weixin\.qq\.com\/[a-zA-Z0-9_?&=./%+#-]+/)?.[0];
  return url ? <ArticlesView url={url} key={url}/> : null;
}
