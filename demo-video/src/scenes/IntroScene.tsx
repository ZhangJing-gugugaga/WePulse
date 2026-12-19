import React from 'react';
import { AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { Check, Layers, Sparkles, Newspaper } from 'lucide-react';
import { StudioStage } from '../components/StudioStage';
import { COLORS, SMOOTH_SPRING } from '../theme';

export const IntroScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const logoScale = spring({ frame, fps, config: { damping: 14, stiffness: 120 } });
  const titleIn = spring({ frame: frame - 10, fps, config: SMOOTH_SPRING });
  const subIn = spring({ frame: frame - 22, fps, config: SMOOTH_SPRING });
  const badgesIn = spring({ frame: frame - 34, fps, config: SMOOTH_SPRING });
  const pulse = 1 + Math.sin(frame / 14) * 0.04;

  const pills = [
    { icon: Layers, text: '双独立毛玻璃窗口' },
    { icon: Sparkles, text: '灵动岛 20s 自由悬停' },
    { icon: Check, text: '零 WeFlow · 独立直读' },
    { icon: Newspaper, text: '纯 Rust 公众号摘要' },
  ];

  return (
    <StudioStage>
      <AbsoluteFill
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          gap: 28,
          padding: 80,
        }}
      >
        {/* Glowing emblem */}
        <div
          style={{
            width: 118,
            height: 118,
            borderRadius: 32,
            background: `linear-gradient(145deg, ${COLORS.emerald}, ${COLORS.emeraldStrong})`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transform: `scale(${logoScale * pulse})`,
            boxShadow: `0 24px 70px rgba(46,169,142,0.45), inset 0 1px 0 rgba(255,255,255,0.4)`,
            border: '1px solid rgba(255,255,255,0.22)',
          }}
        >
          <Check size={64} color="#F6FFFC" strokeWidth={3.2} />
        </div>

        {/* Brand + Tagline */}
        <div
          style={{
            textAlign: 'center',
            transform: `translateY(${interpolate(titleIn, [0, 1], [32, 0])}px)`,
            opacity: titleIn,
          }}
        >
          <div
            style={{
              fontSize: 96,
              fontWeight: 700,
              letterSpacing: '-0.03em',
              lineHeight: 1.08,
              background: 'linear-gradient(180deg, #FFFFFF 20%, #BFEFE1 100%)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
            }}
          >
            WePulse
          </div>
          <div
            style={{
              marginTop: 14,
              fontSize: 34,
              fontWeight: 500,
              color: COLORS.mint,
              letterSpacing: '0.04em',
            }}
          >
            桌面群待办浮层 · 视觉与功能实测演示
          </div>
        </div>

        {/* Subtitle */}
        <div
          style={{
            maxWidth: 1140,
            textAlign: 'center',
            fontSize: 28,
            lineHeight: 1.55,
            color: COLORS.text2,
            transform: `translateY(${interpolate(subIn, [0, 1], [20, 0])}px)`,
            opacity: subIn,
          }}
        >
          从微信群聊与私聊中静默提炼行动，以通透毛玻璃常驻桌面，不打断你的专注。
        </div>

        {/* Capability pills */}
        <div
          style={{
            display: 'flex',
            gap: 18,
            marginTop: 16,
            flexWrap: 'wrap',
            justifyContent: 'center',
            opacity: badgesIn,
            transform: `translateY(${interpolate(badgesIn, [0, 1], [24, 0])}px)`,
          }}
        >
          {pills.map((p, i) => {
            const Icon = p.icon;
            const stagger = spring({
              frame: frame - 34 - i * 5,
              fps,
              config: SMOOTH_SPRING,
            });
            return (
              <div
                key={p.text}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '13px 22px',
                  borderRadius: 999,
                  background: COLORS.darkGlass,
                  border: `1px solid ${COLORS.darkBorder}`,
                  fontSize: 21,
                  fontWeight: 500,
                  color: COLORS.text1,
                  transform: `translateY(${interpolate(stagger, [0, 1], [16, 0])}px)`,
                  opacity: stagger,
                }}
              >
                <Icon size={20} color={COLORS.mint} />
                {p.text}
              </div>
            );
          })}
        </div>
      </AbsoluteFill>
    </StudioStage>
  );
};
