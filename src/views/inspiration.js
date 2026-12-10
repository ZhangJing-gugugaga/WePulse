/**
 * 视图 3 · 灵感墙 + 知识库（CONTRACT §5.3）
 *
 * 布局家族：卡片墙 + 右侧目录树（知识库自组织归档）。
 * 覆盖命令：wp_list_inspirations / wp_archive_inspiration
 */

import { h, icon, clear, skeletonRows, emptyState, errorState } from '../lib/dom.js';
import { toast } from '../lib/toast.js';

const PLATFORMS = ['全部', '公众号', 'B站', '新闻', '研报'];

const PLATFORM_ICON = {
  公众号: 'BookOpen',
  B站: 'Layers',
  新闻: 'Radar',
  研报: 'FileText',
};

/** 把 "交付管理/验收与签字" 这样的路径建成两级目录树 */
function buildTree(items) {
  const root = new Map();
  for (const it of items) {
    const [top, leaf = '未分类'] = it.topic_dir.split('/');
    if (!root.has(top)) root.set(top, new Map());
    const bucket = root.get(top);
    bucket.set(leaf, (bucket.get(leaf) || 0) + 1);
  }
  return [...root.entries()].map(([top, bucket]) => ({
    top,
    total: [...bucket.values()].reduce((a, b) => a + b, 0),
    leaves: [...bucket.entries()].map(([name, count]) => ({ name, count })),
  }));
}

export async function renderInspiration(root, ctx) {
  const { api } = ctx;
  const state = {
    items: [],
    platform: '全部',
    showArchived: true,
    loading: true,
    error: null,
    busyId: null,
  };

  clear(root);
  const page = h('div', { class: 'view' });
  root.appendChild(page);

  async function load() {
    state.loading = true;
    state.error = null;
    render();
    try {
      state.items = await api.wp_list_inspirations();
    } catch (err) {
      state.error = String(err?.message || err);
    } finally {
      state.loading = false;
      render();
    }
  }

  async function archive(id) {
    state.busyId = id;
    render();
    try {
      await api.wp_archive_inspiration({ id });
      toast('已归档到本地知识库', 'ok');
      await load();
    } catch (err) {
      toast(String(err?.message || err), 'error');
    } finally {
      state.busyId = null;
      render();
    }
  }

  function visible() {
    return state.items.filter((i) => {
      if (state.platform !== '全部' && i.platform !== state.platform) return false;
      if (!state.showArchived && i.archived) return false;
      return true;
    });
  }

  function renderHead() {
    const archived = state.items.filter((i) => i.archived).length;
    return h(
      'header',
      { class: 'pagehead' },
      h('h1', { class: 'pagehead__title' }, '灵感墙'),
      h(
        'p',
        { class: 'pagehead__lead' },
        `没有紧急任务的小时里，把群里分享的高价值链接连同前后 1 分钟的推荐语一起抓下来。共 ${state.items.length} 条，已归档 ${archived} 条。`,
      ),
    );
  }

  function renderToolbar() {
    return h(
      'div',
      { class: 'toolbar' },
      h(
        'div',
        { class: 'chiprow', role: 'group', 'aria-label': '平台筛选' },
        PLATFORMS.map((p) =>
          h(
            'button',
            {
              type: 'button',
              class: 'chip',
              'aria-pressed': String(state.platform === p),
              onClick: () => {
                state.platform = p;
                render();
              },
            },
            p,
          ),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'switch',
          style: { width: 'auto', marginLeft: 'auto', padding: '0 12px' },
          role: 'switch',
          'aria-checked': String(state.showArchived),
          onClick: () => {
            state.showArchived = !state.showArchived;
            render();
          },
        },
        h('span', { class: 'switch__text' }, h('span', { class: 'switch__title' }, '显示已归档')),
        h('span', { class: 'switch__track', 'aria-hidden': 'true' }, h('span', { class: 'switch__thumb' })),
      ),
    );
  }

  function renderCard(item) {
    const busy = state.busyId === item.id;
    return h(
      'article',
      { class: 'insp' },
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'tag' }, icon(PLATFORM_ICON[item.platform] || 'Link2', { size: 12 }), item.platform),
        h('span', { class: 'tag' }, icon('Folder', { size: 12 }), item.topic_dir),
        item.archived ? h('span', { class: 'tag tag--ok' }, icon('Check', { size: 12 }), '已归档') : null,
      ),
      h('h3', { class: 'insp__title' }, item.title),
      h(
        'p',
        { class: 'insp__quote' },
        icon('Quote', { size: 14 }),
        h('span', {}, `${item.recommend_by}：${item.recommend_quote}`),
      ),
      h('p', { class: 'insp__insight' }, item.insight),
      h(
        'div',
        { class: 'insp__foot' },
        h('span', { class: 'score' }, h('span', { class: 'score__num' }, String(item.score)), '分 / 10'),
        h(
          'div',
          { class: 'row' },
          h(
            'a',
            { class: 'linkbtn', href: item.url, target: '_blank', rel: 'noreferrer noopener' },
            '原文 ',
            icon('ArrowUpRight', { size: 14, className: 'icon--inline' }),
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn--sm',
              disabled: busy || item.archived,
              onClick: () => archive(item.id),
            },
            icon('Archive', { size: 14 }),
            item.archived ? '已在知识库' : '归档',
          ),
        ),
      ),
    );
  }

  function renderWall() {
    if (state.loading) {
      return h('div', { class: 'wall__cards' }, skeletonRows(3, 180), skeletonRows(3, 180));
    }
    if (state.error && !state.items.length) return errorState({ message: state.error, onRetry: load });
    const list = visible();
    if (!list.length) {
      return emptyState({
        title: '这个筛选条件下没有灵感',
        hint: '换一个平台，或者把「显示已归档」打开',
        action: h(
          'button',
          {
            type: 'button',
            class: 'btn btn--sm',
            onClick: () => {
              state.platform = '全部';
              state.showArchived = true;
              render();
            },
          },
          '重置筛选',
        ),
      });
    }
    return h('div', { class: 'wall__cards' }, list.map(renderCard));
  }

  function renderDirTree() {
    if (state.loading) return h('div', { class: 'panel' }, h('div', { class: 'panel__body' }, skeletonRows(3, 40)));
    const archived = state.items.filter((i) => i.archived);
    const tree = buildTree(archived);
    return h(
      'div',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel__head' },
        h('h3', { class: 'panel__title' }, '本地知识库'),
        h('span', { class: 'stat__label num' }, `${archived.length} 篇`),
      ),
      h(
        'div',
        { class: 'panel__body' },
        tree.length
          ? h(
              'div',
              { class: 'dir' },
              tree.map((node) =>
                h(
                  'div',
                  { class: 'dir__node' },
                  h(
                    'div',
                    { class: 'dir__label' },
                    icon('FolderTree', { size: 14 }),
                    h('span', {}, node.top),
                    h('span', { class: 'muted num' }, String(node.total)),
                  ),
                  h(
                    'div',
                    { class: 'dir__children' },
                    node.leaves.map((leaf) =>
                      h(
                        'div',
                        { class: 'dir__leaf' },
                        h('span', {}, leaf.name),
                        h('span', { class: 'muted num' }, String(leaf.count)),
                      ),
                    ),
                  ),
                ),
              ),
            )
          : emptyState({ title: '知识库还是空的', hint: '在左侧把一条灵感归档，它会按主题目录写进本地 Markdown' }),
        h(
          'p',
          { class: 'field__hint', style: { marginTop: '16px' } },
          '归档目录天然兼容 Obsidian：按主题自动建层级，追加写入本地 Markdown。',
        ),
      ),
    );
  }

  function render() {
    clear(page);
    page.appendChild(renderHead());
    page.appendChild(
      h('section', { class: 'section' }, renderToolbar(), h('div', { class: 'wall' }, renderWall(), renderDirTree())),
    );
  }

  await load();
}
