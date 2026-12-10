/**
 * 视图 4 · 热力图 + 跨群搜索 + 周报（CONTRACT §5.4）
 *
 * 布局家族：热力矩阵 / 表格 / 编号列表。
 * 覆盖命令：wp_get_heatmap / wp_search / wp_export / wp_generate_report
 *
 * 复用说明：热力色阶用 d3-scale 的 scaleQuantize 分箱、d3-array 做聚合与峰值，
 * 矩阵本身用 CSS Grid 渲染（与 WeFlow / wechat-history-dashboard 同一做法），
 * 不引图表库 —— 14×24 的格子用不着 canvas。
 *
 * 渲染纪律：搜索框是常驻元素，只重绘结果区 —— 整页重绘会打断输入焦点。
 */

import { max as d3max, rollups } from 'd3-array';
import { scaleQuantize } from 'd3-scale';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

import { h, icon, clear, skeletonRows, emptyState, errorState } from '../lib/dom.js';
import { toast } from '../lib/toast.js';

const LEVELS = ['l1', 'l2', 'l3', 'l4', 'l5'];

export async function renderAnalytics(root, ctx) {
  const { api } = ctx;
  const state = {
    cells: [],
    groups: [],
    group: 'all',
    picked: null,
    heatLoading: true,
    heatError: null,

    q: '',
    hits: [],
    searching: false,
    searchError: null,
    selected: new Set(),
    exporting: false,
    exported: null,

    period: 'week',
    report: null,
    reportLoading: true,
    reportError: null,
  };

  clear(root);
  const page = h('div', { class: 'view' });
  root.appendChild(page);

  // ── 常驻骨架：只建一次 ──────────────────────────────────────────────

  const heatBody = h('div', {});
  const searchBody = h('div', { class: 'stack' });
  const reportBody = h('div', { class: 'stack' });

  const searchInput = h('input', {
    class: 'searchbar__input',
    type: 'search',
    placeholder: '跨群搜一句话、一个人或一个群，例如：验收、发票、Token',
    'aria-label': '跨群全文搜索',
    onInput: (e) => onQuery(e.target.value),
  });

  const searchSpinner = h('span', { style: { display: 'none' } }, icon('LoaderCircle', { size: 16, className: 'icon--spin' }));

  const searchBar = h('div', { class: 'searchbar' }, icon('Search', { size: 16 }), searchInput, searchSpinner);

  page.appendChild(
    h(
      'header',
      { class: 'pagehead' },
      h('h1', { class: 'pagehead__title' }, '热力 · 检索 · 复盘'),
      h(
        'p',
        { class: 'pagehead__lead' },
        '一眼看出哪天哪个时段群里炸锅，毫秒级跨群找旧账，找到之后一键导出留档；周五直接生成周报草稿。',
      ),
    ),
  );
  page.appendChild(
    h(
      'section',
      { class: 'section' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '活跃度热力图'),
        h('p', { class: 'section__meta' }, '日历 × 小时 · 色阶越深消息越密'),
      ),
      heatBody,
    ),
  );
  page.appendChild(
    h(
      'section',
      { class: 'section' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '跨群全文检索'),
        h('p', { class: 'section__meta' }, '本地 FTS 索引 · 只在白名单群内检索'),
      ),
      h('div', { class: 'stack' }, searchBar, searchBody),
    ),
  );
  page.appendChild(
    h(
      'section',
      { class: 'section' },
      h(
        'div',
        { class: 'section__head' },
        h('h2', { class: 'section__title' }, '一键周报 / 月报'),
        h('p', { class: 'section__meta' }, '基于本期完成的任务、参与的核心讨论与高频协作对象'),
      ),
      reportBody,
    ),
  );

  // ── 数据加载 ────────────────────────────────────────────────────────

  async function loadHeat() {
    state.heatLoading = true;
    state.heatError = null;
    paintHeat();
    try {
      state.cells = await api.wp_get_heatmap();
      state.groups = [...new Set(state.cells.map((c) => c.group))];
    } catch (err) {
      state.heatError = String(err?.message || err);
    } finally {
      state.heatLoading = false;
      paintHeat();
    }
  }

  let searchTimer = null;
  function onQuery(value) {
    state.q = value;
    clearTimeout(searchTimer);
    if (!value.trim()) {
      state.hits = [];
      state.searching = false;
      state.searchError = null;
      state.selected = new Set();
      paintSearch();
      return;
    }
    state.searching = true;
    paintSearch();
    searchTimer = setTimeout(runSearch, 200);
  }

  async function runSearch() {
    try {
      state.hits = await api.wp_search({ q: state.q });
      state.searchError = null;
      state.selected = new Set();
    } catch (err) {
      state.searchError = String(err?.message || err);
    } finally {
      state.searching = false;
      paintSearch();
    }
  }

  async function loadReport() {
    state.reportLoading = true;
    state.reportError = null;
    paintReport();
    try {
      state.report = await api.wp_generate_report({ period: state.period });
    } catch (err) {
      state.reportError = String(err?.message || err);
    } finally {
      state.reportLoading = false;
      paintReport();
    }
  }

  async function doExport(format) {
    state.exporting = true;
    paintSearch();
    try {
      const ids = state.selected.size ? [...state.selected] : state.hits.map((x) => x.id);
      state.exported = await api.wp_export({ ids, format });
      toast(`已生成 ${state.exported.filename}`, 'ok');
    } catch (err) {
      toast(String(err?.message || err), 'error');
    } finally {
      state.exporting = false;
      paintSearch();
    }
  }

  function download(filename, content) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ── 热力矩阵 ────────────────────────────────────────────────────────

  function heatModel() {
    const filtered = state.group === 'all' ? state.cells : state.cells.filter((c) => c.group === state.group);
    const byDateHour = rollups(
      filtered,
      (v) => v.reduce((a, c) => a + c.count, 0),
      (c) => c.date,
      (c) => c.hour,
    );
    const matrix = new Map();
    const slots = [];
    for (const [date, hours] of byDateHour) {
      const row = new Map();
      for (const [hour, count] of hours) {
        row.set(hour, count);
        slots.push({ date, hour, count });
      }
      matrix.set(date, row);
    }
    const dates = [...matrix.keys()].sort();
    // 色阶与峰值都取自矩阵本身（已按群聚合），保证图例数字和格子颜色对得上
    const peak = d3max(slots, (s) => s.count) || 1;
    const scale = scaleQuantize().domain([1, peak]).range([1, 2, 3, 4, 5]);
    return {
      matrix,
      dates,
      peak,
      scale,
      thresholds: scale.thresholds(),
      top: slots.sort((a, b) => b.count - a.count).slice(0, 5),
      total: slots.reduce((a, s) => a + s.count, 0),
    };
  }

  function levelOf(count, scale) {
    return count ? scale(count) : 0;
  }

  function paintHeat() {
    clear(heatBody);

    if (state.heatLoading) {
      heatBody.appendChild(h('div', { class: 'panel' }, h('div', { class: 'panel__body' }, skeletonRows(4, 40))));
      return;
    }
    if (state.heatError) {
      heatBody.appendChild(errorState({ message: state.heatError, onRetry: loadHeat }));
      return;
    }
    if (!state.cells.length) {
      heatBody.appendChild(emptyState({ title: '还没有热力数据', hint: '巡检跑满一天后这里会出消息密度分布' }));
      return;
    }

    const m = heatModel();

    const grid = h(
      'div',
      {
        class: 'heat__grid',
        role: 'img',
        'aria-label': `近 ${m.dates.length} 天消息活跃度热力图，共 ${m.total} 条消息，单小时峰值 ${m.peak} 条。下方峰值列表给出同样的信息。`,
      },
      h('span', { class: 'heat__date', 'aria-hidden': 'true' }),
      Array.from({ length: 24 }, (_, hr) =>
        h('span', { class: 'heat__hour', 'aria-hidden': 'true' }, hr % 3 === 0 ? String(hr) : ''),
      ),
      m.dates.map((date) => {
        const row = m.matrix.get(date);
        return [
          h('span', { class: 'heat__date', 'aria-hidden': 'true' }, date.slice(5)),
          Array.from({ length: 24 }, (_, hr) => {
            const count = row?.get(hr) || 0;
            const lv = levelOf(count, m.scale);
            return h('button', {
              type: 'button',
              class: `heat__cell ${lv ? `heat__cell--${LEVELS[lv - 1]}` : ''}`.trim(),
              tabindex: '-1',
              'aria-hidden': 'true',
              title: `${date} ${String(hr).padStart(2, '0')}:00 · ${count} 条`,
              dataset: { picked: String(state.picked?.date === date && state.picked?.hour === hr) },
              onClick: () => {
                state.picked = { date, hour: hr, count };
                paintHeat();
              },
            });
          }),
        ];
      }),
    );

    const legend = h(
      'div',
      { class: 'heat__legend' },
      h('span', {}, '单小时消息条数'),
      h('span', { class: 'heat__swatch' }),
      h('span', { class: 'num' }, '0'),
      m.thresholds.map((t, i) => [
        h('span', { class: `heat__swatch heat__swatch--${LEVELS[i]}` }),
        h('span', { class: 'num' }, `≤${Math.round(t)}`),
      ]),
      h('span', { class: 'heat__swatch heat__swatch--l5' }),
      h('span', { class: 'num' }, `≤${m.peak}`),
    );

    const readout = state.picked
      ? h(
          'div',
          { class: 'heat__readout', 'aria-live': 'polite' },
          h('p', { class: 'heat__readout-title' }, `${state.picked.date} ${String(state.picked.hour).padStart(2, '0')}:00–${String(state.picked.hour).padStart(2, '0')}:59`),
          h('p', { class: 'heat__readout-text' }, `这一小时 ${state.group === 'all' ? '全部白名单群' : state.group} 共 ${state.picked.count} 条消息`),
        )
      : h(
          'div',
          { class: 'heat__readout' },
          h('p', { class: 'heat__readout-title' }, '点任意格子看那一小时的条数'),
          h('p', { class: 'heat__readout-text' }, '颜色越深代表消息越密；右侧峰值列表给出同样的数字，不依赖颜色也能读'),
        );

    heatBody.appendChild(
      h(
        'div',
        { class: 'panel' },
        h(
          'div',
          { class: 'panel__head' },
          h('h3', { class: 'panel__title' }, '消息活跃度'),
          h('span', { class: 'stat__label' }, `近 ${m.dates.length} 天 · 共 ${m.total} 条`),
        ),
        h(
          'div',
          { class: 'panel__body heat' },
          h(
            'div',
            { class: 'chiprow', role: 'group', 'aria-label': '按群筛选热力图' },
            h(
              'button',
              {
                type: 'button',
                class: 'chip',
                'aria-pressed': String(state.group === 'all'),
                onClick: () => {
                  state.group = 'all';
                  state.picked = null;
                  paintHeat();
                },
              },
              '全部群',
            ),
            state.groups.map((g) =>
              h(
                'button',
                {
                  type: 'button',
                  class: 'chip',
                  'aria-pressed': String(state.group === g),
                  onClick: () => {
                    state.group = g;
                    state.picked = null;
                    paintHeat();
                  },
                },
                g,
              ),
            ),
          ),
          h('div', { class: 'heat__scroll' }, grid),
          legend,
          h(
            'div',
            { class: 'topics' },
            readout,
            h(
              'div',
              { class: 'stack stack--sm' },
              h('h4', { class: 'card__title' }, '峰值时段（文字兜底）'),
              h(
                'ol',
                { class: 'numlist' },
                m.top.map((c) =>
                  h(
                    'li',
                    { class: 'numlist__item' },
                    h(
                      'span',
                      { class: 'numlist__text' },
                      `${c.date.slice(5)} ${String(c.hour).padStart(2, '0')}:00–${String(c.hour).padStart(2, '0')}:59 · ${c.count} 条`,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  // ── 搜索结果区 ──────────────────────────────────────────────────────

  function highlight(text, q) {
    const key = q.trim();
    if (!key) return text;
    const idx = text.toLowerCase().indexOf(key.toLowerCase());
    if (idx < 0) return text;
    return [text.slice(0, idx), h('mark', {}, text.slice(idx, idx + key.length)), text.slice(idx + key.length)];
  }

  function paintSearch() {
    clear(searchBody);
    searchSpinner.style.display = state.searching ? 'block' : 'none';

    const actions = h(
      'div',
      { class: 'toolbar' },
      [
        ['md', '导出 Markdown'],
        ['html', '导出 HTML'],
        ['csv', '导出 CSV'],
      ].map(([fmt, label]) =>
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn--sm',
            disabled: state.exporting || !state.hits.length,
            onClick: () => doExport(fmt),
          },
          icon('Download', { size: 14 }),
          label,
        ),
      ),
      h(
        'span',
        { class: 'stat__label' },
        state.selected.size
          ? `已选 ${state.selected.size} 条，导出只含选中`
          : state.hits.length
            ? `共 ${state.hits.length} 条，未选则导出全部`
            : '',
      ),
    );

    let body;
    if (state.searchError) {
      body = errorState({ message: state.searchError, onRetry: runSearch });
    } else if (!state.q.trim()) {
      body = emptyState({
        title: '搜一句你记得的话',
        hint: '本地 SQLite FTS 全文索引，跨 6 个白名单群；试试「验收」「发票」「Token」',
      });
    } else if (state.searching) {
      body = skeletonRows(4, 44);
    } else if (!state.hits.length) {
      body = emptyState({
        title: `没有命中「${state.q}」`,
        hint: '换个说法，或者只搜人名 / 群名',
        action: h(
          'button',
          {
            type: 'button',
            class: 'btn btn--sm',
            onClick: () => {
              state.q = '';
              state.hits = [];
              searchInput.value = '';
              paintSearch();
            },
          },
          '清空',
        ),
      });
    } else {
      body = h(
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
              h('th', { scope: 'col', style: { width: '44px' } }, h('span', { class: 'sr-only' }, '选择')),
              h('th', { scope: 'col' }, '群'),
              h('th', { scope: 'col' }, '发言人'),
              h('th', { scope: 'col' }, '时间'),
              h('th', { scope: 'col' }, '内容'),
            ),
          ),
          h(
            'tbody',
            {},
            state.hits.map((hit) =>
              h(
                'tr',
                {},
                h(
                  'td',
                  {},
                  h('input', {
                    type: 'checkbox',
                    'aria-label': `选择 ${hit.sender} 在 ${hit.group} 的这条消息`,
                    checked: state.selected.has(hit.id),
                    onChange: (e) => {
                      if (e.target.checked) state.selected.add(hit.id);
                      else state.selected.delete(hit.id);
                      paintSearch();
                    },
                  }),
                ),
                h('td', { class: 'table__group' }, hit.group),
                h('td', {}, hit.sender),
                h('td', { class: 'nowrap' }, h('time', {}, hit.time)),
                h('td', { class: 'table__text' }, h('div', { class: 'hit' }, h('p', { class: 'hit__text' }, highlight(hit.text, state.q)))),
              ),
            ),
          ),
        ),
      );
    }

    searchBody.appendChild(actions);
    searchBody.appendChild(body);

    if (state.exported) {
      searchBody.appendChild(
        h(
          'div',
          { class: 'card' },
          h(
            'div',
            { class: 'card__head' },
            h('h4', { class: 'card__title' }, state.exported.filename),
            h(
              'div',
              { class: 'row' },
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn--sm',
                  onClick: () => {
                    navigator.clipboard?.writeText(state.exported.content);
                    toast('已复制到剪贴板', 'ok');
                  },
                },
                icon('Copy', { size: 14 }),
                '复制',
              ),
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn--sm btn--primary',
                  onClick: () => download(state.exported.filename, state.exported.content),
                },
                icon('Download', { size: 14 }),
                '下载',
              ),
            ),
          ),
          h(
            'pre',
            {
              class: 'md',
              style: { whiteSpace: 'pre-wrap', overflowX: 'auto', maxHeight: '260px', margin: '0' },
            },
            state.exported.content,
          ),
        ),
      );
    }
  }

  // ── 周报 / 月报 ─────────────────────────────────────────────────────

  function paintReport() {
    clear(reportBody);

    const head = h(
      'div',
      { class: 'row row--between' },
      h(
        'div',
        { class: 'segmented', role: 'group', 'aria-label': '报告周期' },
        [
          ['week', '周报'],
          ['month', '月报'],
        ].map(([k, label]) =>
          h(
            'button',
            {
              type: 'button',
              class: 'segmented__btn',
              'aria-pressed': String(state.period === k),
              disabled: state.reportLoading,
              onClick: () => {
                if (state.period === k) return;
                state.period = k;
                loadReport();
              },
            },
            label,
          ),
        ),
      ),
      state.report
        ? h(
            'div',
            { class: 'row' },
            h('span', { class: 'stat__label' }, state.report.range),
            h(
              'button',
              {
                type: 'button',
                class: 'btn btn--sm',
                onClick: () => {
                  navigator.clipboard?.writeText(state.report.markdown);
                  toast('报告草稿已复制', 'ok');
                },
              },
              icon('Copy', { size: 14 }),
              '复制草稿',
            ),
          )
        : null,
    );

    reportBody.appendChild(head);

    if (state.reportLoading) {
      reportBody.appendChild(h('div', { class: 'panel' }, h('div', { class: 'panel__body' }, skeletonRows(4, 56))));
      return;
    }
    if (state.reportError) {
      reportBody.appendChild(errorState({ message: state.reportError, onRetry: loadReport }));
      return;
    }
    if (!state.report) {
      reportBody.appendChild(emptyState({ title: '还没有报告' }));
      return;
    }

    const r = state.report;
    const top = r.top_collaborators[0]?.count || 1;
    const mdBox = h('div', { class: 'md' });
    mdBox.innerHTML = DOMPurify.sanitize(marked.parse(r.markdown));

    reportBody.appendChild(
      h(
        'div',
        { class: 'report' },
        h(
          'div',
          { class: 'stack' },
          h(
            'div',
            { class: 'panel' },
            h('div', { class: 'panel__head' }, h('h3', { class: 'panel__title' }, '本期完成')),
            h(
              'div',
              { class: 'panel__body' },
              h('ol', { class: 'numlist' }, r.done.map((d) => h('li', { class: 'numlist__item' }, h('span', { class: 'numlist__text' }, d)))),
            ),
          ),
          h(
            'div',
            { class: 'panel' },
            h('div', { class: 'panel__head' }, h('h3', { class: 'panel__title' }, '核心结论')),
            h(
              'div',
              { class: 'panel__body' },
              h('ol', { class: 'numlist' }, r.conclusions.map((c) => h('li', { class: 'numlist__item' }, h('span', { class: 'numlist__text' }, c)))),
            ),
          ),
          h(
            'div',
            { class: 'panel' },
            h('div', { class: 'panel__head' }, h('h3', { class: 'panel__title' }, '高频协作对象')),
            h(
              'div',
              { class: 'panel__body collab' },
              r.top_collaborators.map((c) =>
                h(
                  'div',
                  { class: 'collab__row' },
                  h('span', {}, c.name),
                  h('div', { class: 'collab__bar', 'aria-hidden': 'true' }, h('div', { class: 'collab__fill', style: { width: `${(c.count / top) * 100}%` } })),
                  h('span', { class: 'collab__count' }, `${c.count} 次`),
                ),
              ),
            ),
          ),
        ),
        h(
          'div',
          { class: 'panel' },
          h(
            'div',
            { class: 'panel__head' },
            h('h3', { class: 'panel__title' }, 'Markdown 预览'),
            h('span', { class: 'stat__label' }, '可直接复制进周报'),
          ),
          h('div', { class: 'panel__body' }, mdBox),
        ),
      ),
    );
  }

  // ── 启动 ────────────────────────────────────────────────────────────

  paintHeat();
  paintSearch();
  paintReport();
  await Promise.all([loadHeat(), loadReport()]);
}
