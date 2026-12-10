/**
 * 设置中心抽屉（CONTRACT §5.5）。
 *
 * 覆盖命令：wp_get_settings / wp_update_settings
 * 契约里没有的字段一律不加 —— 主题切换是纯前端偏好，留在顶栏，不进 Settings。
 */

import { h, icon, clear, skeletonRows, errorState } from '../lib/dom.js';
import { toast } from '../lib/toast.js';

const SENSITIVITY = [
  { key: 'lean', label: '精简大事' },
  { key: 'balanced', label: '均衡常规' },
  { key: 'full', label: '全面细节' },
];

const DOCK = [
  { key: 'pet', label: '桌宠' },
  { key: 'island', label: '灵动岛' },
  { key: 'tray_only', label: '仅托盘' },
];

export function createSettingsDrawer({ api, onSaved }) {
  const body = document.getElementById('drawer-body');
  const host = document.getElementById('drawer-host');
  const panel = document.getElementById('settings-drawer');
  const openBtn = document.getElementById('btn-settings');

  let saved = null;
  let draft = null;
  let loading = false;
  let error = null;
  let saving = false;
  let lastFocus = null;

  function dirtyPatch() {
    if (!saved || !draft) return {};
    const patch = {};
    for (const k of Object.keys(saved)) {
      if (JSON.stringify(saved[k]) !== JSON.stringify(draft[k])) patch[k] = draft[k];
    }
    return patch;
  }

  async function load() {
    loading = true;
    error = null;
    render();
    try {
      saved = await api.wp_get_settings();
      draft = JSON.parse(JSON.stringify(saved));
    } catch (err) {
      error = String(err?.message || err);
    } finally {
      loading = false;
      render();
    }
  }

  async function save() {
    const patch = dirtyPatch();
    if (!Object.keys(patch).length) return;
    saving = true;
    render();
    try {
      saved = await api.wp_update_settings({ patch });
      draft = JSON.parse(JSON.stringify(saved));
      toast('设置已保存', 'ok');
      onSaved?.(saved);
    } catch (err) {
      // 失败时保留已填内容，只提示
      toast(String(err?.message || err), 'error');
    } finally {
      saving = false;
      render();
    }
  }

  // ── 控件 ────────────────────────────────────────────────────────────

  function segmented(key, options, label) {
    return h(
      'div',
      { class: 'field' },
      h('span', { class: 'field__label' }, label),
      h(
        'div',
        { class: 'segmented', role: 'group', 'aria-label': label },
        options.map((o) =>
          h(
            'button',
            {
              type: 'button',
              class: 'segmented__btn',
              'aria-pressed': String(draft[key] === o.key),
              onClick: () => {
                draft[key] = o.key;
                render();
              },
            },
            o.label,
          ),
        ),
      ),
    );
  }

  function slider(key, label, min, max, step, unit, hint) {
    return h(
      'div',
      { class: 'field' },
      h(
        'div',
        { class: 'row row--between' },
        h('label', { class: 'field__label', for: `set-${key}` }, label),
        h('span', { class: 'stat__value num' }, `${draft[key]}${unit}`),
      ),
      h('input', {
        class: 'range',
        id: `set-${key}`,
        type: 'range',
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(draft[key]),
        onInput: (e) => {
          draft[key] = Number(e.target.value);
          const out = e.target.previousElementSibling?.querySelector('.stat__value');
          if (out) out.textContent = `${draft[key]}${unit}`;
        },
        onChange: () => render(),
      }),
      hint ? h('p', { class: 'field__hint' }, hint) : null,
    );
  }

  function toggle(key, title, hint) {
    return h(
      'button',
      {
        type: 'button',
        class: 'switch',
        role: 'switch',
        'aria-checked': String(Boolean(draft[key])),
        onClick: () => {
          draft[key] = !draft[key];
          render();
        },
      },
      h('span', { class: 'switch__text' }, h('span', { class: 'switch__title' }, title), hint ? h('span', { class: 'switch__hint' }, hint) : null),
      h('span', { class: 'switch__track', 'aria-hidden': 'true' }, h('span', { class: 'switch__thumb' })),
    );
  }

  function hourSelect(key, label) {
    return h(
      'div',
      { class: 'field' },
      h('label', { class: 'field__label', for: `set-${key}` }, label),
      h(
        'select',
        {
          class: 'select',
          id: `set-${key}`,
          onChange: (e) => {
            draft[key] = Number(e.target.value);
            render();
          },
        },
        Array.from({ length: 24 }, (_, hr) =>
          h('option', { value: String(hr), selected: draft[key] === hr }, `${String(hr).padStart(2, '0')}:00`),
        ),
      ),
    );
  }

  function keywordEditor(key, label, hint, placeholder) {
    const list = draft[key] || [];
    return h(
      'div',
      { class: 'field' },
      h('span', { class: 'field__label' }, label),
      h(
        'div',
        { class: 'chiprow' },
        list.length
          ? list.map((w) =>
              h(
                'span',
                { class: 'chip' },
                h('span', {}, w),
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'chip__remove',
                    'aria-label': `删除关键词「${w}」`,
                    onClick: () => {
                      draft[key] = list.filter((x) => x !== w);
                      render();
                    },
                  },
                  icon('X', { size: 12 }),
                ),
              ),
            )
          : h('span', { class: 'muted' }, '还没有关键词'),
      ),
      h(
        'form',
        {
          class: 'row',
          onSubmit: (e) => {
            e.preventDefault();
            const input = e.currentTarget.querySelector('input');
            const w = input.value.trim();
            if (!w || list.includes(w)) return;
            draft[key] = [...list, w];
            render();
          },
        },
        h('input', { class: 'input', type: 'text', placeholder, 'aria-label': `新增${label}`, style: { width: '200px' } }),
        h('button', { type: 'submit', class: 'btn btn--sm' }, icon('Plus', { size: 14 }), '添加'),
      ),
      hint ? h('p', { class: 'field__hint' }, hint) : null,
    );
  }

  // ── 渲染 ────────────────────────────────────────────────────────────

  function render() {
    clear(body);

    if (loading) {
      body.appendChild(skeletonRows(5, 72));
      return;
    }
    if (error) {
      body.appendChild(errorState({ message: error, onRetry: load }));
      return;
    }
    if (!draft) return;

    const patch = dirtyPatch();
    const dirty = Object.keys(patch).length > 0;

    body.appendChild(
      h(
        'section',
        { class: 'formgroup' },
        h('h3', { class: 'formgroup__title' }, '桌面常驻形态'),
        h('p', { class: 'formgroup__note' }, '决定轻层长什么样。两种形态共用同一套状态机，随时切换。'),
        segmented('dock_mode', DOCK, '常驻形态'),
        slider('opacity', '悬浮窗透明度', 20, 100, 5, '%', '20%–100%。不做鼠标穿透，避免误触。'),
        toggle('screen_shield', '录屏与投屏隐身保护', '本机肉眼可见，飞书/腾讯会议共享屏幕与录屏中自动隐身'),
      ),
    );

    body.appendChild(
      h(
        'section',
        { class: 'formgroup' },
        h('h3', { class: 'formgroup__title' }, '提醒敏感度与免打扰'),
        segmented('sensitivity', SENSITIVITY, '捕捉敏感度'),
        h(
          'div',
          { class: 'row' },
          h('div', { style: { flex: '1' } }, hourSelect('scan_start', '巡检开始')),
          h('div', { style: { flex: '1' } }, hourSelect('scan_end', '巡检结束')),
        ),
        h('p', { class: 'field__hint' }, '巡检时段之外进入免打扰：不弹窗、不推送，只在托盘状态灯上显示。'),
      ),
    );

    body.appendChild(
      h(
        'section',
        { class: 'formgroup' },
        h('h3', { class: 'formgroup__title' }, 'AI 消耗保护'),
        h(
          'div',
          { class: 'field' },
          h('label', { class: 'field__label', for: 'set-cost' }, '月度消耗上限（元）'),
          h('input', {
            class: 'input',
            id: 'set-cost',
            type: 'number',
            min: '0',
            step: '5',
            value: String(draft.cost_limit_month),
            onChange: (e) => {
              draft.cost_limit_month = Number(e.target.value);
              render();
            },
          }),
          h('p', { class: 'field__hint' }, '达到 80% 自动预警并降级：先停灵感抓取与话题洞察，保留核心待办提取。'),
        ),
      ),
    );

    body.appendChild(
      h(
        'section',
        { class: 'formgroup' },
        h('h3', { class: 'formgroup__title' }, '每日灵感与兴趣雷达'),
        h(
          'div',
          { class: 'field' },
          h('label', { class: 'field__label', for: 'set-radar' }, '用大白话写下你长期关注什么'),
          h('textarea', {
            class: 'textarea',
            id: 'set-radar',
            value: draft.interest_radar,
            onChange: (e) => {
              draft.interest_radar = e.target.value;
              render();
            },
          }),
          h('p', { class: 'field__hint' }, '命中时给相关对话打分，高分才推送简报。'),
        ),
        slider('link_score_min', '链接筛选分数阈值', 1, 10, 1, ' 分', '低于这个分数的链接不进灵感墙，用来过滤水文。'),
      ),
    );

    body.appendChild(
      h(
        'section',
        { class: 'formgroup' },
        h('h3', { class: 'formgroup__title' }, '身份与关键词'),
        keywordEditor('keyword_must', '必看关键词', '命中即升级为待我处理。', '例如：验收'),
        keywordEditor('keyword_block', '屏蔽词', '命中直接本地滤除，不进待办也不调模型。', '例如：接龙'),
      ),
    );

    body.appendChild(
      h(
        'div',
        { class: 'drawer__foot', style: { position: 'sticky', bottom: '0', margin: '0 -24px -24px' } },
        h(
          'span',
          { class: 'stat__label', style: { marginRight: 'auto' } },
          dirty ? `有 ${Object.keys(patch).length} 项待保存` : '没有改动',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn--sm',
            disabled: !dirty || saving,
            onClick: () => {
              draft = JSON.parse(JSON.stringify(saved));
              render();
            },
          },
          '放弃改动',
        ),
        h(
          'button',
          { type: 'button', class: 'btn btn--primary btn--sm', disabled: !dirty || saving, onClick: save },
          saving ? icon('LoaderCircle', { size: 14, className: 'icon--spin' }) : icon('Check', { size: 14 }),
          '保存设置',
        ),
      ),
    );
  }

  // ── 开关与焦点 ──────────────────────────────────────────────────────

  function open() {
    lastFocus = document.activeElement;
    host.hidden = false;
    openBtn?.setAttribute('aria-expanded', 'true');
    panel.focus();
    load();
  }

  function close() {
    host.hidden = true;
    openBtn?.setAttribute('aria-expanded', 'false');
    lastFocus?.focus?.();
  }

  document.addEventListener('keydown', (e) => {
    if (host.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    // 焦点圈在抽屉内
    const focusables = panel.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  host.addEventListener('click', (e) => {
    if (e.target.matches('[data-action="close-drawer"]')) close();
  });

  return { open, close, isOpen: () => !host.hidden };
}
