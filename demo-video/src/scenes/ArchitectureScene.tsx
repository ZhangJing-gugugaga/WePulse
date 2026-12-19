import React from 'react';
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { StudioStage } from '../components/StudioStage';
import { COLORS, MONO, SMOOTH_SPRING } from '../theme';

const CountUp: React.FC<{ to: number; delay?: number; suffix?: string }> = ({
  to,
  delay = 0,
  suffix = '',
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: frame - delay, fps, config: { damping: 24, stiffness: 80 } });
  const val = Math.round(to * Math.min(1, Math.max(0, p)));
  return (
    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
      {val.toLocaleString('en-US')}
      {suffix}
    </span>
  );
};

export const ArchitectureScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const barIn = spring({ frame: frame - 10, fps, config: { damping: 22, stiffness: 90 } });
  const cardsIn = spring({ frame: frame - 32, fps, config: SMOOTH_SPRING });

  const bars = [
    {
      label: '改造前安装包（含 WeFlow Lite）',
      value: 553.92,
      max: 560,
      color: 'rgba(242, 109, 102, 0.78)',
      tag: '553.92 MiB',
    },
    {
      label: '改造后安装包（已剔除 WeFlow，含离线 WebView2）',
      value: 288.28,
      max: 560,
      color: COLORS.emerald,
      tag: '288.28 MiB (-48%)',
    },
    {
      label: 'WePulse 主程序 wepulse.exe',
      value: 8.49,
      max: 560,
      color: COLORS.mint,
      tag: '8.49 MiB',
    },
    {
      label: 'WeFlow 捆绑资源残余',
      value: 0,
      max: 560,
      color: COLORS.cyan,
      tag: '0 MiB · 已彻底清零',
    },
  ];

  const stats = [
    { num: 24859, label: '实机加载联系人', sub: 'Weixin.exe 4.2.1.53' },
    { num: 517, label: '自动识别会话', sub: '203 群聊 + 314 私聊' },
    { num: 55298, label: '14 天混合消息读取', sub: '单群峰值 24,802 条' },
    { num: 236, label: '自动发现公众号链接', sub: 'gaps = 0 · 零崩溃' },
  ];

  return (
    <StudioStage chapter="架构瘦身与实机规模" chapterIndex="01">
      <AbsoluteFill
        style={{
          padding: '124px 96px 76px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div>
          <div style={{ fontSize: 52, fontWeight: 700, letterSpacing: '-0.02em' }}>
            彻底告别 WeFlow，轻装独立运行
          </div>
          <div style={{ fontSize: 24, color: COLORS.text2, marginTop: 10 }}>
            删除 512.73 MiB 外部服务资源与 9 个耦合模块，代码库引用归零，只读直连微信 4.x。
          </div>
        </div>

        {/* Animated slimming bars */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 24,
            padding: '34px 40px',
            borderRadius: 24,
            background: COLORS.darkGlass,
            border: `1px solid ${COLORS.darkBorder}`,
            boxShadow: '0 24px 64px rgba(0,0,0,0.35)',
          }}
        >
          {bars.map((b, i) => {
            const delay = i * 8;
            const local = spring({ frame: frame - 10 - delay, fps, config: SMOOTH_SPRING });
            const pct = b.value === 0 ? 0 : Math.max(2, (b.value / b.max) * 100);
            return (
              <div key={b.label} style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 22 }}>
                  <span style={{ color: COLORS.text1, fontWeight: 500 }}>{b.label}</span>
                  <span
                    style={{
                      fontFamily: MONO,
                      color: i === 0 ? COLORS.coral : COLORS.mint,
                      fontWeight: 600,
                    }}
                  >
                    {b.tag}
                  </span>
                </div>
                <div
                  style={{
                    width: '100%',
                    height: 22,
                    borderRadius: 999,
                    background: 'rgba(255,255,255,0.06)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${pct * local * barIn}%`,
                      height: '100%',
                      borderRadius: 999,
                      background: b.color,
                      boxShadow: b.value > 0 ? `0 0 18px ${b.color}` : 'none',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Real measured scale counters */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: 24,
            opacity: cardsIn,
            transform: `translateY(${interpolate(cardsIn, [0, 1], [24, 0])}px)`,
          }}
        >
          {stats.map((s, i) => (
            <div
              key={s.label}
              style={{
                padding: '26px 28px',
                borderRadius: 20,
                background: 'rgba(20, 36, 32, 0.72)',
                border: `1px solid ${COLORS.darkBorder}`,
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.1)',
              }}
            >
              <div style={{ fontSize: 44, fontWeight: 700, color: COLORS.mint, lineHeight: 1.15 }}>
                <CountUp to={s.num} delay={36 + i * 6} />
              </div>
              <div style={{ fontSize: 21, fontWeight: 600, marginTop: 10 }}>{s.label}</div>
              <div style={{ fontSize: 17, color: COLORS.text3, marginTop: 6 }}>{s.sub}</div>
            </div>
          ))}
        </div>
      </AbsoluteFill>
    </StudioStage>
  );
};
