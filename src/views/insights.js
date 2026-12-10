/**
 * 视图 2 · 话题洞察 + 人物焦点（CONTRACT §5.2）
 *
 * 布局家族：左列表 + 右三栏（共识/分歧/风险），下方是人物 chips + 焦点分栏。
 * 覆盖命令：wp_list_topics / wp_list_persons / wp_get_person
 */

import { h, icon, clear, skeletonRows, emptyState, errorState } from '../lib/dom.js';
import { toast } from '../lib/toast.js';

export async function renderInsights(root, ctx) {
  const { api } = ctx;
  const state = {
    topics: [],
    persons: [],
    focus: null,
    selectedTopic: null,
    selectedPerson: null,
    loading: true,
    error: null,
    focusLoading: false,
    focusError: null,
  };

  clear(root);
  const page = h('div', { class: 'view' });
  root.appendChild(page);

  async function load() {
    state.loading = true;
    state.error = null;
    render();
    try {
      const [topics, persons] = await Promise.all([api.wp_list_topics(), api.wp_list_persons()]);
      state.topics = topics;
      state.persons = persons;
      state.selectedTopic = topics[0]?.id ?? null;
      state.selectedPerson = persons[0]?.wxid ?? null;
    } catch (err) {
      state.error = String(err?.message || err);
    } finally {
      state.loading = false;
      render();
    }
    if (state.selectedPerson) await loadFocus(state.selectedPerson);
  }

  async function loadFocus(wxid) {
    state.selectedPerson = wxid;
    state.focusLoading = true;
    state.focusError = null;
    render();
    try {
      state.focus = await api.wp_get_person({ wxid });
    } catch (err) {
      state.focusError = String(err?.message || err);
      state.focus = null;
    } finally {
      state.focusLoading = false;
      render();
    }
  }

  function currentTopic() {
    return state.topics.find((t) => t.id === state.selectedTopic) || state.topics[0] || null;
  }

  function renderHead() {
    return h(
      'header',
      { class: 'pagehead' },
      h('h1', { class: 'pagehead__title' }, '话题洞察'),
      h(
        'p',
        { class: 'pagehead__lead' },
        `把 ${state.topics.length} 个群里零散的讨论按主题归类，直接给出「达成了什么共识、还有哪些分歧没定、哪些风险要提前打招呼」。`,
      ),
    );
  }

  function renderTopicList() {
    if (state.loading) return h('div', { class: 'topiclist' }, skeletonRows(4, 72));
    if (state.error && !state.topics.length) return errorState({ message: state.error, onRetry: load });
    if (!state.topics.length) {
      return emptyState({ title: '这一轮没有聚出话题', hint: '话题聚合在有足够讨论量时才会产出' });
    }
    const cur = currentTopic();
    return h(
      'div',
      { class: 'topiclist', role: 'listbox', 'aria-label': '话题列表' },
      state.topics.map((t) =>
        h(
          'button',
          {
            type: 'button',
            class: 'topicitem',
            role: 'option',
            'aria-selected': String(cur?.id === t.id),
            onClick: () => {
              state.selectedTopic = t.id;
              render();
            },
          },
          h('span', { class: 'topicitem__title' }, t.title),
          h(
            'span',
            { class: 'topicitem__meta' },
            h('span', {}, t.group),
            h('span', { class: 'heatbar', 'aria-hidden': 'true' }, h('span', { class: 'heatbar__fill', style: { width: `${t.heat}%` } })),
            h('span', { class: 'num' }, `热度 ${t.heat}`),
          ),
        ),
      ),
    );
  }

  function renderTopicDetail() {
    if (state.loading) return h('div', { class: 'panel' }, h('div', { class: 'panel__body' }, skeletonRows(3, 96)));
    const t = currentTopic();
    if (!t) {
      return h('div', { class: 'panel' }, h('div', { class: 'panel__body' }, emptyState({ title: '没有选中话题' })));
    }

    const col = (cls, iconName, title, items) =>
      h(
        'div',
        { class: `tri__col ${cls}` },
        h('div', { class: 'tri__head' }, icon(iconName, { size: 16 }), h('span', {}, title), h('span', { class: 'muted num' }, `（${items.length}）`)),
        items.length
          ? h(
              'ol',
              { class: 'numlist' },
              items.map((x) => h('li', { class: 'numlist__item' }, h('span', { class: 'numlist__text' }, x))),
            )
          : h('p', { class: 'muted' }, '暂无'),
      );

    return h(
      'div',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel__head' },
        h('h3', { class: 'panel__title' }, t.title),
        h('span', { class: 'stat__label' }, `更新于 ${t.updated}`),
      ),
      h(
        'div',
        { class: 'panel__body stack' },
        h('div', { class: 'row' }, h('span', { class: 'tag' }, icon('MessagesSquare', { size: 12 }), t.group), h('span', { class: 'tag tag--accent' }, `热度 ${t.heat}`)),
        h(
          'div',
          { class: 'tri' },
          col('tri__col--ok', 'CircleCheck', '已达成共识', t.consensus),
          col('tri__col--warn', 'CircleAlert', '未决分歧', t.disagreements),
          col('tri__col--danger', 'Flame', '待跟进风险', t.risks),
        ),
      ),
    );
  }

  function renderPersons() {
    if (state.loading) return h('div', { class: 'panel' }, h('div', { class: 'panel__body' }, skeletonRows(3, 64)));

    const chips = h(
      'div',
      { class: 'chiprow', role: 'group', 'aria-label': '关键人物' },
      state.persons.map((p) =>
        h(
          'button',
          {
            type: 'button',
            class: 'chip',
            'aria-pressed': String(state.selectedPerson === p.wxid),
            onClick: () => loadFocus(p.wxid),
          },
          icon('Users', { size: 14 }),
          h('span', {}, p.name),
          h('span', { class: 'muted num' }, `${p.mentions}`),
        ),
      ),
    );

    let body;
    if (state.focusLoading) {
      body = skeletonRows(3, 64);
    } else if (state.focusError) {
      body = errorState({ message: state.focusError, onRetry: () => loadFocus(state.selectedPerson) });
    } else if (!state.focus) {
      body = emptyState({ title: '点一个人物查看跨群焦点', hint: '系统按 wxid 合并同一个人在不同群里的昵称与群备注' });
    } else {
      const f = state.focus;
      body = h(
        'div',
        { class: 'person__focus' },
        h(
          'div',
          { class: 'stack stack--sm' },
          h('h4', { class: 'card__title' }, `${f.name} 反复强调的事`),
          f.repeated.length
            ? h(
                'div',
                { class: 'repeat' },
                f.repeated.map((r) =>
                  h(
                    'div',
                    { class: 'repeat__item' },
                    h(
                      'div',
                      {},
                      h('p', { class: 'repeat__text' }, r.text),
                      h('p', { class: 'repeat__meta' }, r.group),
                    ),
                    h('span', { class: 'tag tag--accent num' }, `${r.count} 次`),
                  ),
                ),
              )
            : h('p', { class: 'muted' }, '最近没有反复出现的诉求'),
        ),
        h(
          'div',
          { class: 'stack stack--sm' },
          h('h4', { class: 'card__title' }, '关联待办'),
          f.todos.length
            ? h(
                'ul',
                { class: 'numlist' },
                f.todos.map((x) => h('li', { class: 'numlist__item' }, h('span', { class: 'numlist__text' }, x))),
              )
            : h('p', { class: 'muted' }, '没有关联待办'),
          h(
            'p',
            { class: 'field__hint' },
            '人物焦点按 wxid 统一主键聚合，跨群昵称与群备注自动合并。',
          ),
        ),
      );
    }

    return h(
      'div',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel__head' },
        h('h3', { class: 'panel__title' }, '关键人物焦点'),
        h('span', { class: 'stat__label' }, `${state.persons.length} 位 · 按提及次数排序`),
      ),
      h('div', { class: 'panel__body person' }, chips, body),
    );
  }

  function render() {
    clear(page);
    page.appendChild(renderHead());
    page.appendChild(
      h('section', { class: 'section' }, h('div', { class: 'topics' }, renderTopicList(), renderTopicDetail())),
    );
    page.appendChild(h('section', { class: 'section' }, renderPersons()));
  }

  await load();
}
