import React from 'react';
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { CheckCircle2 } from 'lucide-react';
import { StudioStage } from '../components/StudioStage';
import { COLORS, SMOOTH_SPRING } from '../theme';

export const OutroScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const headIn = spring({ frame, fps, config: SMOOTH_SPRING });
  const gridIn = spring({ frame: frame - 16, fps, config: SMOOTH_SPRING });

  const metrics = [
    { value: '405', label: '自动化测试通过', sub: '65 FE + 340 Rust' },
    { value: '21 / 21', label: '实机 WebView2 E2E', sub: '全交互按钮验证通过' },
    { value: '0', label: 'WeFlow 代码残留', sub: 'wepulse.exe 8.49 MiB' },
    { value: '55,298', label: '实机 14 天混合消息', sub: 'Hy4-Flash 群/私/文章' },
  ];

  return (
    <StudioStage>
      <AbsoluteFill
        style={{
          alignItems: 'center',
          justifyContent: 'center',
          gap: 36,
          padding: 90,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 18,
            opacity: headIn,
            transform: `translateY(${interpolate(headIn, [0, 1], [24, 0])}px)`,
          }}
        >
          <CheckCircle2 size={54} color={COLORS.mint} />
          <span style={{ fontSize: 64, fontWeight: 700, letterSpacing: '-0.02em' }}>
            WePulse v0.1.15 已就绪
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: 24,
            width: '100%',
            maxWidth: 1480,
            opacity: gridIn,
            transform: `translateY(${interpolate(gridIn, [0, 1], [26, 0])}px)`,
          }}
        >
          {metrics.map((m) => (
            <div
              key={m.label}
              style={{
                padding: '30px 26px',
                borderRadius: 22,
                textAlign: 'center',
                background: COLORS.darkGlass,
                border: `1px solid ${COLORS.darkBorder}`,
                boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.14)',
              }}
            >
              <div style={{ fontSize: 44, fontWeight: 700, color: COLORS.mint }}>{m.value}</div>
              <div style={{ fontSize: 21, fontWeight: 600, marginTop: 10 }}>{m.label}</div>
              <div style={{ fontSize: 16, color: COLORS.text3, marginTop: 6 }}>{m.sub}</div>
            </div>
          ))}
        </div>

        <div style={{ fontSize: 23, color: COLORS.text2, opacity: gridIn }}>
          轻盈、通透、只读安全 —— 你的桌面群待办伙伴
        </div>
      </AbsoluteFill>
    </StudioStage>
  );
};
