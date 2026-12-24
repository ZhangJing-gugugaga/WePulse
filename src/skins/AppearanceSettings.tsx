import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { defaults, editLook, getLook, linkWindows, names, skins, windows, type Look, type Method, type Skin, type Surface } from './model';
import { saveAppearance, useAppearance } from './appearance';
import { updateGlassRowRay, useGlassRim } from './glassOptics';
import { departure } from './motion';
import { useCompletion } from './useCompletion';

function LiveSampleRow({
  title,
  sub,
  due,
  priority,
  confirmButtons,
  rowRef,
  sampleRef,
}: {
  title: string;
  sub: string;
  due?: string;
  priority?: boolean;
  confirmButtons?: boolean;
  rowRef?: React.RefObject<HTMLDivElement | null>;
  sampleRef?: React.RefObject<HTMLSpanElement | null>;
}) {
  const [done, setDone] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const gesture = useCompletion(done, () => {
    setDone(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setDone(false), 900);
  });

  return (
    <div
      ref={rowRef}
      className={`wp-live-row ${priority ? 'wp-live-row--priority' : ''}`}
      data-done={done || undefined}
      data-completing={gesture.completing ? 'true' : undefined}
    >
      <button
        type="button"
        className={`wp-check ${done ? 'wp-check--on' : ''}`}
        aria-label={`试体验完成：${title}`}
        {...gesture.check}
        onClick={(e) => {
          e.stopPropagation();
          if (done || gesture.method !== 'hold' || e.detail === 0) gesture.finish();
        }}
      >
        <span className="wp-check-box" aria-hidden="true">
          <Check aria-hidden="true" size={12} strokeWidth={3} />
        </span>
      </button>
      <div className="wp-live-row-main">
        <button
          type="button"
          ref={gesture.title}
          className="wp-row-title wp-live-row-title"
          {...gesture.swipe}
          onClick={() => {
            if (!gesture.suppress.current && gesture.method === 'click') gesture.finish();
            gesture.suppress.current = false;
          }}
        >
          <span ref={sampleRef}>{title}</span>
        </button>
        <small className="wp-live-row-sub">{sub}</small>
        {confirmButtons && !done && (
          <div className="wp-live-row-confirm">
            <button type="button" className="wp-btn wp-btn--primary wp-btn--tiny" onClick={() => gesture.finish()}>
              确认完成
            </button>
            <button type="button" className="wp-btn wp-btn--ghost wp-btn--tiny">
              还在做
            </button>
          </div>
        )}
      </div>
      {due && <span className="wp-live-row-due">{due}</span>}
    </div>
  );
}

function Choices({
  label,
  values,
  index,
  choose,
}: {
  label: string;
  values: readonly string[];
  index: number;
  choose: (i: number) => void;
}) {
  return (
    <div className="wp-choice" role="group" aria-label={label}>
      <span>{label}</span>
      <div>
        {values.map((v, i) => (
          <button key={v} type="button" aria-pressed={index === i} onClick={() => choose(i)}>
            {v}
          </button>
        ))}
      </div>
    </div>
  );
}

export function AppearanceSettings({ reduce }: { reduce: boolean }) {
  const p = useAppearance();
  const { skin, linked } = p;
  const spec = skins[skin];
  const [target, setTarget] = useState<Surface>('panel');
  const [previewCompact, setPreviewCompact] = useState(true);
  const [failed, setFailed] = useState(false);
  const sampleRow = useRef<HTMLDivElement>(null);
  const sampleTitle = useRef<HTMLSpanElement>(null);
  const liveCardRef = useRef<HTMLDivElement>(null);
  const liveRimRef = useRef<HTMLCanvasElement>(null);
  const save = (next: typeof p) => setFailed(!saveAppearance(next));
  const o = getLook(p, target);
  useGlassRim(liveCardRef, liveRimRef, skin === 'glass', o.light);

  const previewMotion = (fallback: HTMLElement, currentSkin: Skin, look: Look) => {
    const el =
      currentSkin === 'glass'
        ? sampleRow.current ?? sampleTitle.current ?? fallback
        : sampleTitle.current ?? fallback;
    if (currentSkin === 'glass' && sampleRow.current) {
      sampleRow.current.animate([{ opacity: 0 }, { opacity: 0, offset: 0.76 }, { opacity: 1 }], { duration: 440 });
    }
    departure(el, currentSkin, look, p.method === 'swipe', false, { flashCrack: true });
  };

  const list = linked || target === 'panel';
  const update = (patch: Partial<Look>) => save(editLook(p, target, patch));
  const methods: Method[] = ['hold', 'swipe', 'click'];

  function range(
    key: 'density' | 'pen' | 'gap' | 'sun' | 'offset' | 'height' | 'light' | 'size' | 'hold',
    label: string,
    min: number,
    max: number,
    unit = ' px',
  ) {
    const value = key === 'size' ? p.size : key === 'hold' ? p.hold : o[key];
    return (
      <label className="wp-material-range" data-setting={key}>
        <span>{label}</span>
        <output>
          {key === 'size' ? spec.base + value : value}
          {unit}
        </output>
        <input
          aria-label={label}
          type="range"
          min={min}
          max={max}
          step={key === 'hold' ? 50 : 1}
          value={value}
          onChange={(e) => {
            const n = e.currentTarget.valueAsNumber;
            if (key === 'size' || key === 'hold') save({ ...p, [key]: n });
            else update({ [key]: n });
          }}
        />
      </label>
    );
  }

  function pigment(key: 'ribbon' | 'label' | 'red' | 'base' | 'accent', label: string) {
    const pair = o.colors[o.tone]!;
    const value = key === 'accent' || key === 'base' ? pair[key] : o[key];
    return (
      <label className="wp-pigment" data-setting={key}>
        {label}
        <input
          type="color"
          value={value}
          onChange={(e) => {
            const color = e.currentTarget.value;
            if (key === 'accent' || key === 'base') {
              update({ colors: o.colors.map((v, i) => (i === o.tone ? { ...v, [key]: color } : v)) });
            } else {
              update({ [key]: color });
            }
          }}
        />
      </label>
    );
  }

  return (
    <section className="wp-appearance" aria-label="皮肤与交互">
      <div className="wp-skins" role="group" aria-label="皮肤">
        {names.map((id) => (
          <button
            type="button"
            key={id}
            data-swatch={id}
            aria-pressed={id === skin}
            onClick={() => save({ ...p, skin: id })}
          >
            <i aria-hidden="true" />
            <span>{skins[id].name}</span>
          </button>
        ))}
      </div>
      {failed && <p role="alert">外观未保存，请检查本机存储空间。</p>}

      {/* 实时试排：默认模拟实际 380px 小窗宽度，带长标题与行内确认按钮 */}
      <div className="wp-live-stage" aria-label="实时外观与手感试体验">
        <div className="wp-live-stage-toolbar">
          <span>
            实时样片 · {spec.name}（{p.method === 'hold' ? `长按圆圈 ${p.hold}ms` : p.method === 'swipe' ? '横划标题' : '单击圆圈'}试手感）
          </span>
          <div className="wp-live-width-toggle" role="group" aria-label="样片预览宽度">
            <button
              type="button"
              aria-pressed={previewCompact}
              onClick={() => setPreviewCompact(true)}
            >
              小窗 380px
            </button>
            <button
              type="button"
              aria-pressed={!previewCompact}
              onClick={() => setPreviewCompact(false)}
            >
              宽窗
            </button>
          </div>
        </div>
        <div
          ref={liveCardRef}
          className={`wp-live-card ${previewCompact ? 'wp-live-card--compact' : ''}`}
          onPointerMove={(e) => {
            if (skin === 'glass' && e.pointerType !== 'touch') updateGlassRowRay(e.target, e.clientX);
          }}
        >
          {skin === 'glass' && <canvas ref={liveRimRef} className="wp-rim-canvas" aria-hidden="true" />}
          <div className="wp-live-rows">
            <LiveSampleRow
              title="把上周会议提到的三条需求整理成需求清单，并同步给设计同学确认排期"
              sub="开发群 · 阿远负责"
              due="逾期 3 小时"
              priority
              rowRef={sampleRow}
              sampleRef={sampleTitle}
            />
            <LiveSampleRow
              title="发新版报价（客户版）"
              sub="项目推进群 · 阿远负责 · 有人说已发，客户版待核实"
              due="18:00"
              confirmButtons
            />
          </div>
        </div>
      </div>

      <div className="wp-appearance-link">
        <label className="wp-switch">
          <input
            type="checkbox"
            checked={linked}
            onChange={(e) => {
              save(linkWindows(p, e.target.checked));
              setTarget('panel');
            }}
          />
          各窗口共用清单材质与配色
        </label>
        {!linked && (
          <select
            className="wp-input"
            aria-label="调整窗口"
            value={target}
            onChange={(e) => setTarget(e.target.value as Surface)}
          >
            {Object.entries(windows).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="wp-material-controls">
        <div>
          <Choices label={spec.surface} values={spec.styles} index={o.style} choose={(style) => update({ style })} />
          {(linked || target !== 'settings' || skin !== 'glass') &&
            range('density', spec.density, skin === 'glass' ? 5 : 0, 100, '%')}
          {skin === 'glass' && (
            <>
              {(linked || target !== 'settings') && range('light', '边缘光强度', 0, 100, '%')}
              {(linked || target !== 'settings') && (
                <label className="wp-switch">
                  <input
                    type="checkbox"
                    checked={o.guard}
                    onChange={(e) => update({ guard: e.target.checked })}
                  />
                  增强文字对比
                </label>
              )}
              <p>桌面模糊由 Windows 控制，设置窗口保留实底。</p>
            </>
          )}
          {skin === 'paper' && (
            <>
              {pigment('ribbon', '书签颜色')}
              {list && range('pen', '划线笔锋', 1, 8)}
            </>
          )}
          {skin === 'board' && list && range('gap', '牌片间隙', 1, 9)}
          {skin === 'vinyl' && pigment('label', '唱标油墨')}
          {skin === 'ink' && (
            <>
              {range('sun', '落日位置', 7, 93, '%')}
              {list && (
                <Choices
                  label="竖排"
                  values={['自动', '始终横排']}
                  index={+o.horizontal}
                  choose={(i) => update({ horizontal: !!i })}
                />
              )}
            </>
          )}
          {skin === 'print' && (
            <>
              {pigment('red', '第二色版')}
              {range('offset', '套印偏移', 1, 10)}
            </>
          )}
        </div>
        <div>
          <Choices label="配色" values={spec.tones} index={o.tone} choose={(tone) => update({ tone })} />
          <div className="wp-pigments">
            {pigment('base', '底色')}
            {pigment('accent', '强调色')}
          </div>
          {list && (
            <>
              <Choices
                label={spec.motion}
                values={spec.steps}
                index={o.motion}
                choose={(motion) => update({ motion })}
              />
              <button
                type="button"
                className="wp-motion-preview"
                disabled={reduce}
                onClick={(e) => previewMotion(e.currentTarget, skin, o)}
              >
                {reduce ? '已减少动态效果' : '在样片上预览完成动效'}
              </button>
            </>
          )}
          <button type="button" className="wp-reset-look" onClick={() => update(defaults(skin))}>
            恢复{spec.name}默认外观
          </button>
        </div>
      </div>

      <h3>清单与交互</h3>
      <div className="wp-material-controls">
        <div>
          <Choices
            label="视图"
            values={['极简', '详细']}
            index={+p.detailed}
            choose={(i) => save({ ...p, detailed: !!i })}
          />
          {range('size', '正文字号', -1, 6)}
          {list && range('height', '清单行高', 36, 96)}
        </div>
        <div>
          <Choices
            label="完成方式"
            values={['长按', '划掉', '单击']}
            index={methods.indexOf(p.method)}
            choose={(i) => save({ ...p, method: methods[i]! })}
          />
          {p.method === 'hold' && range('hold', '长按时长', 350, 1200, ' 毫秒')}
          <p>
            {p.method === 'swipe'
              ? '横划标题完成，点击查看详情。'
              : p.method === 'hold'
                ? '按住圆圈完成，提前松手会退回，防止误完成。'
                : '单击圆圈完成。'}
            按 D 切换视图，Ctrl + Z 撤销。
          </p>
        </div>
      </div>
    </section>
  );
}
