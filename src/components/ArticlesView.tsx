import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { EVT, type ArticleView, type TodoDetail } from '../ipc/contract';
import { invokeCmd } from '../ipc/client';
import { listenEvent } from '../ipc/events';
import { toAppError } from '../lib/labels';

/** 只对「需要用户知道为什么没全文」的情况给一句安静解释，不刷彩色状态徽章。 */
function statusNote(article: ArticleView): string {
  switch (article.fetchStatus) {
    case 'blocked':
      return '原文需要微信里验证一下，这里先显示标题与摘要。';
    case 'failed':
      return '这次没抓到正文，可能是网络波动，可以重新抓一次。';
    case 'deleted':
      return '这篇原文已被发布者删除。';
    default:
      return article.errorNote || '';
  }
}

function ArticleCard({ article, linked = false }: { article: ArticleView; linked?: boolean }) {
  const [open, setOpen] = useState(linked);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(linked);
  const [feedback, setFeedback] = useState('');
  const { title, url, summary, fetchStatus } = article;
  const note = statusNote(article);
  const teaser = summary?.oneLiner || article.digest || note || '点开看看这篇文章讲了什么。';

  async function run(action: 'add' | 'refresh' | 'open') {
    setBusy(true);
    setFeedback('');
    try {
      if (action === 'add') {
        await invokeCmd('article_add_todo', { url, title });
        setAdded(true);
        setFeedback('已放进待办清单');
      } else if (action === 'refresh') {
        const updated = await invokeCmd('article_summarize', { url, force: true }, 120000);
        setFeedback(updated.errorNote || (updated.fetchStatus === 'summarized' ? '已重新抓取并整理好摘要' : '这次还是没抓到全文'));
      } else {
        await invokeCmd('open_external_url', { url });
      }
    } catch (e) { setFeedback(toAppError(e).userMessage); }
    finally { setBusy(false); }
  }

  return (
    <article className="wp-article" data-open={open} data-status={fetchStatus}>
      <div className="wp-article-byline">
        <span>{article.officialName || '公众号'}</span>
        <span className="wp-article-dot" aria-hidden="true">·</span>
        <span>{(article.publishedAt || article.createdAt).slice(0, 10)}</span>
      </div>
      <button
        type="button"
        className="wp-article-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="wp-article-title">{title}</span>
      </button>
      {!open && <p className="wp-article-teaser">{teaser}</p>}

      <div className="wp-article-reveal" data-open={open}>
        <div className="wp-article-reveal-inner">
          <div className="wp-article-body">
            {summary?.oneLiner && (
              <p className="wp-article-oneliner">{summary.oneLiner}</p>
            )}
            {summary && summary.keyPoints.length > 0 && (
              <ul className="wp-article-points">
                {summary.keyPoints.map((v, i) => <li key={i}>{v}</li>)}
              </ul>
            )}
            {summary && summary.actionItems.length > 0 && (
              <div className="wp-article-todo-list">
                <div className="wp-article-subhead">里面提到要做的事</div>
                <ul className="wp-article-points wp-article-points--action">
                  {summary.actionItems.map((v, i) => <li key={i}>{v}</li>)}
                </ul>
              </div>
            )}
            {note && <p className="wp-article-note">{note}</p>}
            <div className="wp-article-tools">
              {!linked && (
                <button
                  type="button"
                  className="wp-article-act wp-article-act--main"
                  disabled={busy || added}
                  onClick={() => void run('add')}
                >
                  {added ? '✓ 已加入待办' : '加入待办'}
                </button>
              )}
              <button type="button" className="wp-article-act" disabled={busy} onClick={() => void run('open')}>
                阅读原文 <ExternalLink aria-hidden="true" size={12} />
              </button>
              {(fetchStatus === 'failed' || fetchStatus === 'blocked') && (
                <button type="button" className="wp-article-act" disabled={busy} onClick={() => void run('refresh')}>
                  <RefreshCw aria-hidden="true" size={12} /> 重新抓取
                </button>
              )}
            {!linked && !added && (
              <span className="wp-sr-only">{busy ? '处理中' : ''}</span>
            )}
            </div>
          </div>
        </div>
      </div>
      {feedback && <p className="wp-article-feedback" role="status">{feedback}</p>}
    </article>
  );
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
  return (
    <section className={`wp-articles ${url ? 'wp-articles--linked' : ''}`} aria-label="公众号文章" aria-busy={loading}>
      {!url && (
        <p className="wp-articles-intro">群里分享的公众号文章，点开就能看要点。</p>
      )}
      {error
        ? <p className="wp-muted">{error} <button type="button" className="wp-article-act" onClick={() => refresh(n => n + 1)}>重试</button></p>
        : !items.length
          ? <p className="wp-articles-empty">{loading ? '正在整理文章…' : '勾选的会话里还没有分享过公众号文章。'}</p>
          : null}
      <div className="wp-articles-feed">
        {items.map(a => <ArticleCard article={a} key={a.url} linked={!!url} />)}
      </div>
      {items.length < total && (
        <button type="button" className="wp-articles-more" disabled={loading} onClick={() => setLimit(n => n + 20)}>
          再看几篇
        </button>
      )}
    </section>
  );
}

export function LinkedArticle({ detail }: { detail: TodoDetail }) {
  const source = [detail.actionText, detail.title, ...detail.sources.map(s => s.quoteText),
    ...detail.messageChain.map(m => m.text), ...detail.events.map(e => JSON.stringify(e.payload))].join(' ');
  const url = source.match(/https:\/\/mp\.weixin\.qq\.com\/[a-zA-Z0-9_?&=./%+#-]+/)?.[0];
  return url ? <ArticlesView url={url} key={url}/> : null;
}
