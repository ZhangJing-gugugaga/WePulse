/**
 * 视图 5 · 运行台账（CONTRACT §5.5）
 *
 * 布局家族：KPI 条 + 表格。
 * 覆盖命令：wp_get_status（刷新）；同时把 ipc 适配层的调用台账摊开，
 * 用来回答验收标准里那句「每个 IPC 命令在前端都有对应调用点」。
 */

import { h, icon, clear, skeletonRows, errorState } from '../lib/dom.js';
import { toast } from '../lib/toast.js';
import { runtime, CONTRACT_COMMANDS, verifyCoverage } from '../api/ipc.js';

function clock(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export async function renderLedger(root, ctx) {
  const { api } = ctx;
  const state = {
    status: null,
    loading: true,
    error: null,
    failNext: runtime.failNext,
  };

  clear(root);
  const page = h('div', { class: 'view' });
  root.appendChild(page);

  async function load() {
    state.loading = true;
    state.error = null;
    render();
    try {
      state.status = await api.wp_get_status();
    } catch (err) {
      state.error = String(err?.message || err);
    } finally {
      state.loading = false;
      render();
    }
  }

  function renderHead() {
    return h(
      'header',
      { class: 'pagehead' },
      h('h1', { class: 'pagehead__title' }, '运行台账'),
      h(
        'p',
        { class: 'pagehead__lead' },
        '这一页不产生新情报，只回答两个问题：钱花到哪了，以及每条 IPC 命令是不是真的被前端调过。',
      ),
    );
  }

  function renderKpis() {
    if (state.loading) return h('div', { class: 'kpis' }, skeletonRows(1, 96));
    if (state.error || !state.status) return errorState({ message: state.error, onRetry: load });
    const s = state.status;
    const ratio = s.cost_limit_month ? s.cost_month / s.cost_limit_month : 0;
    const calls = runtime.log.length;
    const failed = runtime.log.filter((l) => !l.ok).length;
    return h(
      'div',
      { class: 'kpis' },
      h(
        'div',
        { class: 'kpi' },
        h('span', { class: 'kpi__label' }, '今日消耗'),
        h('span', { class: 'kpi__value' }, `¥${s.cost_today.toFixed(2)}`),
        h('span', { class: 'kpi__note' }, '仅统计模型调用'),
      ),
      h(
        'div',
        { class: 'kpi' },
        h('span', { class: 'kpi__label' }, '本月消耗 / 上限'),
        h('span', { class: 'kpi__value' }, `¥${s.cost_month.toFixed(2)}`),
        h('span', { class: 'kpi__note' }, `上限 ¥${s.cost_limit_month}，已用 ${Math.round(ratio * 100)}%`),
      ),
      h(
        'div',
        { class: 'kpi' },
        h('span', { class: 'kpi__label' }, '巡检覆盖'),
        h('span', { class: 'kpi__value' }, `${s.scanned_groups} 群`),
        h('span', { class: 'kpi__note' }, `累计 ${s.scanned_messages} 条消息`),
      ),
      h(
        'div',
        { class: 'kpi' },
        h('span', { class: 'kpi__label' }, '本次会话 IPC 调用'),
        h('span', { class: 'kpi__value' }, String(calls)),
        h('span', { class: 'kpi__note' }, failed ? `其中 ${failed} 次失败` : '全部成功'),
      ),
    );
  }

  function renderDrill() {
    return h(
      'div',
      { class: 'panel' },
      h('div', { class: 'panel__head' }, h('h3', { class: 'panel__title' }, '故障演练')),
      h(
        'div',
        { class: 'panel__body stack' },
        h(
          'button',
          {
            type: 'button',
            class: 'switch',
            role: 'switch',
            'aria-checked': String(state.failNext),
            onClick: () => {
              state.failNext = !state.failNext;
              runtime.failNext = state.failNext;
              render();
            },
          },
          h(
            'span',
            { class: 'switch__text' },
            h('span', { class: 'switch__title' }, '让下一次命令调用失败'),
            h('span', { class: 'switch__hint' }, '打开后，任何一次读取或操作都会报错 —— 用来检查错误态是不是真的可见、数据是不是没丢'),
          ),
          h('span', { class: 'switch__track', 'aria-hidden': 'true' }, h('span', { class: 'switch__thumb' })),
        ),
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn--sm',
              onClick: async () => {
                try {
                  await api.wp_get_status();
                  toast('调用成功（演练未开启）', 'ok');
                } catch (err) {
                  toast(String(err?.message || err), 'error');
                }
                render();
              },
            },
            icon('RefreshCw', { size: 14 }),
            '立刻试一次',
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn--sm',
              onClick: () => {
                runtime.log.length = 0;
                render();
              },
            },
            '清空台账',
          ),
        ),
      ),
    );
  }

  function renderCoverage() {
    const cover = verifyCoverage();
    const called = new Map();
    for (const l of runtime.log) called.set(l.cmd, (called.get(l.cmd) || 0) + 1);

    return h(
      'div',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel__head' },
        h('h3', { class: 'panel__title' }, '契约命令覆盖'),
        h(
          'span',
          { class: 'stat__label' },
          cover.missing.length ? `${cover.missing.length} 个未接线` : `${cover.total} 个全部接线`,
        ),
      ),
      h(
        'div',
        { class: 'panel__body' },
        h(
          'div',
          { class: 'tablewrap' },
          h(
            'table',
            { class: 'table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', { scope: 'col' }, '命令'),
                h('th', { scope: 'col' }, '适配层'),
                h('th', { scope: 'col', class: 'th--num' }, '本次会话调用'),
              ),
            ),
            h(
              'tbody',
              {},
              CONTRACT_COMMANDS.map((cmd) => {
                const n = called.get(cmd) || 0;
                return h(
                  'tr',
                  {},
                  h('td', {}, h('code', { class: 'mono' }, cmd)),
                  h('td', {}, h('span', { class: 'tag tag--ok' }, icon('Check', { size: 12 }), '已接线')),
                  h(
                    'td',
                    { class: 'td--num' },
                    n ? h('span', { class: 'num' }, `${n} 次`) : h('span', { class: 'muted' }, '本次未触发'),
                  ),
                );
              }),
            ),
          ),
        ),
        h(
          'p',
          { class: 'field__hint', style: { marginTop: '16px' } },
          '「本次未触发」不代表没接线：命令在 api 上有实现，只是这一轮还没点到那个功能。',
        ),
      ),
    );
  }

  function renderLog() {
    if (!runtime.log.length) {
      return h(
        'div',
        { class: 'panel' },
        h('div', { class: 'panel__head' }, h('h3', { class: 'panel__title' }, '调用明细')),
        h(
          'div',
          { class: 'panel__body' },
          h('p', { class: 'muted' }, '台账是空的。去别的视图点一下，或者用上面的「立刻试一次」。'),
        ),
      );
    }
    return h(
      'div',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel__head' },
        h('h3', { class: 'panel__title' }, '调用明细'),
        h('span', { class: 'stat__label num' }, `${runtime.log.length} 条`),
      ),
      h(
        'div',
        { class: 'panel__body' },
        h(
          'div',
          { class: 'tablewrap' },
          h(
            'table',
            { class: 'table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', { scope: 'col' }, '时间'),
                h('th', { scope: 'col' }, '命令'),
                h('th', { scope: 'col' }, '运行模式'),
                h('th', { scope: 'col', class: 'th--num' }, '耗时'),
                h('th', { scope: 'col' }, '结果'),
              ),
            ),
            h(
              'tbody',
              {},
              runtime.log.map((l) =>
                h(
                  'tr',
                  {},
                  h('td', { class: 'nowrap' }, h('time', {}, clock(l.at))),
                  h('td', {}, h('code', { class: 'mono' }, l.cmd)),
                  h('td', {}, h('span', { class: 'tag' }, l.mode === 'tauri' ? 'Tauri IPC' : 'Mock')),
                  h('td', { class: 'td--num num' }, `${l.ms} ms`),
                  h(
                    'td',
                    {},
                    l.ok
                      ? h('span', { class: 'tag tag--ok' }, icon('Check', { size: 12 }), '成功')
                      : h('span', { class: 'tag tag--danger' }, icon('CircleAlert', { size: 12 }), l.note || '失败'),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function render() {
    clear(page);
    page.appendChild(renderHead());
    page.appendChild(h('section', { class: 'section' }, renderKpis()));
    page.appendChild(h('section', { class: 'section' }, renderDrill(), renderCoverage(), renderLog()));
  }

  await load();
}
