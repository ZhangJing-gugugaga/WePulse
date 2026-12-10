/**
 * 视图 1 · 待办看板 + 桌面浮层（CONTRACT §5.1）
 *
 * 布局家族：任务树 + 详情分栏（master-detail），下方是桌面浮层预览舞台。
 * 覆盖命令：wp_list_todos / wp_update_todo / wp_add_todo / wp_export / wp_get_settings / wp_update_settings
 */

import { h, icon, clear, skeletonRows, emptyState, errorState } from '../lib/dom.js';
import { toast } from '../lib/toast.js';
import { createOverlay } from '../components/overlay.js';

const STATUS_ORDER = ['待我处理', '需跟进', '疑似完成', '已归档'];

const STATUS_TAG = {
  待我处理: 'tag--accent',
  需跟进: 'tag--warn',
  疑似完成: 'tag--ok',
  已归档: 'tag--sleep',
};

const PRIORITY_LABEL = { high: '高优', normal: '常规', low: '低' };

export async function renderDashboard(root, ctx) {
  const { api } = ctx;
  const state = {
    todos: [],
    selectedId: null,
    filterGroup: 'all',
    filterPriority: 'all',
    loading: true,
    error: null,
    busyId: null,
    settings: null,
  };

  clear(root);
  const page = h('div', { class: 'view' });
  root.appendChild(page);

  function visibleTodos() {
    return state.todos.filter((t) => {
      if (state.filterGroup !== 'all' && t.source_group !== state.filterGroup) return false;
      if (state.filterPriority !== 'all' && t.priority !== state.filterPriority) return false;
      return true;
    });
  }

  function selected() {
    const list = visibleTodos();
    return list.find((t) => t.id === state.selectedId) || list[0] || null;
  }

  async function load() {
    state.loading = true;
    state.error = null;
    render();
    try {
      state.todos = await api.wp_list_todos();
      if (!state.todos.some((t) => t.id === state.selectedId)) {
        state.selectedId = state.todos[0]?.id ?? null;
      }
    } catch (err) {
      state.error = String(err?.message || err);
    } finally {
      state.loading = false;
      render();
    }
  }

  async function act(id, action, okText) {
    state.busyId = id;
    render();
    try {
      await api.wp_update_todo({ id, action });
      toast(okText, 'ok');
      await load();
    } catch (err) {
      // 失败时数据不许消失：只弹提示，列表保持原样
      toast(String(err?.message || err), 'error');
    } finally {
      state.busyId = null;
      render();
    }
  }

  async function addTodo(text) {
    try {
      const t = await api.wp_add_todo({ text });
      state.selectedId = t.id;
      toast('已加入待办看板', 'ok');
      await load();
    } catch (err) {
      toast(String(err?.message || err), 'error');
    }
  }

  async function exportContext(todo) {
    try {
      const res = await api.wp_export({ ids: [], format: 'md' });
      const blob = new Blob([`# ${todo.title}\n\n${todo.detail}\n\n${res.content}`], {
        type: 'text/markdown;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = h('a', { href: url, download: `wepulse-${todo.id}.md` });
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast(`已导出 ${todo.id}.md`, 'ok');
    } catch (err) {
      toast(String(err?.message || err), 'error');
    }
  }

  // ── 片段 ────────────────────────────────────────────────────────────

  function renderHead() {
    const open = state.todos.filter((t) => t.status === '待我处理').length;
    const follow = state.todos.filter((t) => t.status === '需跟进').length;
    return h(
      'header',
      { class: 'pagehead' },
      h('h1', { class: 'pagehead__title' }, '待办看板'),
      h(
        'p',
        { class: 'pagehead__lead' },
        `本轮巡检从 6 个白名单群里提取出 ${state.todos.length} 条任务：${open} 条待我处理，${follow} 条需跟进。`,
      ),
    );
  }

  function renderToolbar() {
    const groups = [...new Set(state.todos.map((t) => t.source_group))];
    return h(
      'div',
      { class: 'toolbar' },
      h(
        'div',
        { class: 'row' },
        icon('Filter', { size: 14 }),
        h('label', { class: 'stat__label', for: 'f-group' }, '来源群'),
        h(
          'select',
          {
            class: 'select',
            id: 'f-group',
            style: { width: 'auto' },
            onChange: (e) => {
              state.filterGroup = e.target.value;
              render();
            },
          },
          h('option', { value: 'all' }, '全部群'),
          groups.map((g) => h('option', { value: g, selected: state.filterGroup === g }, g)),
        ),
      ),
      h(
        'div',
        { class: 'row' },
        h('label', { class: 'stat__label', for: 'f-prio' }, '优先级'),
        h(
          'select',
          {
            class: 'select',
            id: 'f-prio',
            style: { width: 'auto' },
            onChange: (e) => {
              state.filterPriority = e.target.value;
              render();
            },
          },
          h('option', { value: 'all' }, '全部'),
          Object.entries(PRIORITY_LABEL).map(([k, v]) =>
            h('option', { value: k, selected: state.filterPriority === k }, v),
          ),
        ),
      ),
      h(
        'form',
        {
          class: 'row',
          style: { marginLeft: 'auto' },
          onSubmit: async (e) => {
            e.preventDefault();
            const input = e.currentTarget.querySelector('input');
            const text = input.value.trim();
            if (!text) return;
            input.value = '';
            await addTodo(text);
          },
        },
        h('input', {
          class: 'input',
          type: 'text',
          placeholder: '手动新增一条待办',
          'aria-label': '新增待办',
          style: { width: '220px' },
        }),
        h('button', { type: 'submit', class: 'btn' }, icon('Plus', { size: 14 }), '新增'),
      ),
    );
  }

  function renderTree() {
    if (state.loading) return h('div', { class: 'tree' }, skeletonRows(5, 64));
    if (state.error && !state.todos.length) {
      return errorState({ message: state.error, onRetry: load });
    }

    const list = visibleTodos();
    if (!list.length) {
      return emptyState({
        title: '当前筛选条件下没有待办',
        hint: '换一个来源群或优先级，或者直接新增一条',
        action: h(
          'button',
          {
            type: 'button',
            class: 'btn btn--sm',
            onClick: () => {
              state.filterGroup = 'all';
              state.filterPriority = 'all';
              render();
            },
          },
          '清除筛选',
        ),
      });
    }

    const cur = selected();
    return h(
      'div',
      { class: 'tree' },
      STATUS_ORDER.map((status) => {
        const items = list.filter((t) => t.status === status);
        if (!items.length) return null;
        return h(
          'div',
          { class: 'tree__group' },
          h(
            'div',
            { class: 'tree__label' },
            h('span', {}, status),
            h('span', { class: 'num' }, String(items.length)),
          ),
          h(
            'div',
            { class: 'tree__items', role: 'listbox', 'aria-label': status },
            items.map((t) =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'todoitem',
                  role: 'option',
                  'aria-selected': String(cur?.id === t.id),
                  onClick: () => {
                    state.selectedId = t.id;
                    render();
                  },
                },
                h(
                  'span',
                  { class: 'todoitem__title' },
                  t.pinned ? icon('Pin', { size: 12, className: 'icon--inline' }) : null,
                  t.title,
                ),
                h(
                  'span',
                  { class: 'todoitem__meta' },
                  h('span', { class: `prio prio--${t.priority}`, 'aria-hidden': 'true' }),
                  h('span', {}, PRIORITY_LABEL[t.priority]),
                  h('span', {}, '·'),
                  h('span', {}, t.source_sender),
                  t.ddl ? h('span', {}, `· ${t.ddl} 截止`) : null,
                ),
              ),
            ),
          ),
        );
      }),
    );
  }

  function renderDetail() {
    if (state.loading) return h('div', { class: 'panel' }, h('div', { class: 'panel__body' }, skeletonRows(4, 48)));
    const t = selected();
    if (!t) {
      return h(
        'div',
        { class: 'panel' },
        h(
          'div',
          { class: 'panel__body' },
          emptyState({ title: '没有选中任何待办', hint: '在左侧任务树里点一条，右侧会显示原始上下文' }),
        ),
      );
    }

    const busy = state.busyId === t.id;
    const archived = t.status === '已归档';

    return h(
      'div',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel__head' },
        h('h3', { class: 'panel__title' }, '任务详情'),
        h(
          'div',
          { class: 'row' },
          h('span', { class: `tag ${STATUS_TAG[t.status]}` }, t.status),
          h('span', { class: 'tag' }, PRIORITY_LABEL[t.priority]),
        ),
      ),
      h(
        'div',
        { class: 'panel__body detail' },
        h('h4', { class: 'detail__title' }, t.title),
        h(
          'div',
          { class: 'detail__meta' },
          h('span', { class: 'tag' }, icon('MessagesSquare', { size: 12 }), t.source_group),
          h('span', { class: 'tag' }, icon('Users', { size: 12 }), t.source_sender),
          t.ddl ? h('span', { class: 'tag tag--warn' }, icon('Clock', { size: 12 }), `${t.ddl} 截止`) : null,
        ),
        h('p', { class: 'card__body' }, t.detail),
        h(
          'div',
          { class: 'detail__actions' },
          h(
            'button',
            { type: 'button', class: 'btn btn--primary', disabled: busy || archived, onClick: () => act(t.id, 'done', '已标记完成并归档') },
            icon('Check', { size: 14 }),
            '完成',
          ),
          h(
            'button',
            { type: 'button', class: 'btn', disabled: busy, onClick: () => act(t.id, 'pin', t.pinned ? '已取消置顶' : '已置顶') },
            icon('Pin', { size: 14 }),
            t.pinned ? '取消置顶' : '置顶',
          ),
          h(
            'button',
            { type: 'button', class: 'btn', disabled: busy || archived, onClick: () => act(t.id, 'defer', '已推迟两天') },
            icon('Timer', { size: 14 }),
            '推迟',
          ),
          h(
            'button',
            { type: 'button', class: 'btn btn--danger', disabled: busy || archived, onClick: () => act(t.id, 'not_mine', '已标记为非我任务并沉淀规则') },
            icon('CircleAlert', { size: 14 }),
            '非我任务',
          ),
          h(
            'button',
            { type: 'button', class: 'btn', disabled: busy || archived, onClick: () => act(t.id, 'archive', '已归档') },
            icon('Archive', { size: 14 }),
            '归档',
          ),
          h(
            'button',
            { type: 'button', class: 'btn btn--ghost', disabled: busy, onClick: () => exportContext(t) },
            icon('Download', { size: 14 }),
            '导出上下文',
          ),
        ),
        h(
          'div',
          { class: 'stack stack--sm' },
          h('h4', { class: 'card__title' }, '原始上下文'),
          t.context.length
            ? h(
                'div',
                { class: 'context' },
                t.context.map((c) =>
                  h(
                    'div',
                    { class: 'context__item' },
                    h(
                      'div',
                      { class: 'context__who' },
                      h('span', { class: 'context__sender' }, c.sender),
                      h('time', { class: 'context__time' }, c.time),
                    ),
                    h('p', { class: `context__text ${c.sender === '我' ? 'context__text--me' : ''}` }, c.text),
                  ),
                ),
              )
            : h('p', { class: 'muted' }, '这条待办是手动新增的，没有群聊上下文'),
        ),
      ),
    );
  }

  let overlay = null;

  function renderOverlaySection() {
    if (state.loading || !state.settings) {
      return h('div', { class: 'panel' }, h('div', { class: 'panel__body' }, skeletonRows(3, 72)));
    }
    if (!overlay) {
      overlay = createOverlay({
        todos: state.todos,
        tray: ctx.status?.tray || 'idle',
        settings: state.settings,
        onDockMode: async (mode) => {
          try {
            state.settings = await api.wp_update_settings({ patch: { dock_mode: mode } });
            toast('常驻形态已更新', 'ok');
            render();
          } catch (err) {
            toast(String(err?.message || err), 'error');
          }
        },
        onOpacity: async (value) => {
          try {
            state.settings = await api.wp_update_settings({ patch: { opacity: value } });
            render();
          } catch (err) {
            toast(String(err?.message || err), 'error');
          }
        },
        onAddTodo: addTodo,
        onUpdateTodo: act,
      });
    } else {
      // 复用同一个实例：重建会丢掉展开态、滚轮位置和已钉的便签
      overlay.update({
        todos: state.todos,
        settings: state.settings,
        tray: ctx.status?.tray || 'idle',
      });
    }
    return overlay.el;
  }

  function render() {
    clear(page);
    page.appendChild(renderHead());
    page.appendChild(h('section', { class: 'section' }, renderToolbar(), h('div', { class: 'board' }, renderTree(), renderDetail())));
    page.appendChild(
      h(
        'section',
        { class: 'section' },
        h(
          'div',
          { class: 'section__head' },
          h('h2', { class: 'section__title' }, '桌面常驻浮层'),
          h('p', { class: 'section__meta' }, '预览与真实桌面窗口同一套状态机：形态、四态、滚轮翻看、单条钉在桌面'),
        ),
        renderOverlaySection(),
      ),
    );
    ctx.reportCounts?.({ open: state.todos.filter((t) => t.status === '待我处理').length });
  }

  // 先拿设置（浮层要用），再拿待办
  try {
    state.settings = await api.wp_get_settings();
  } catch (err) {
    state.error = String(err?.message || err);
  }
  await load();
}
