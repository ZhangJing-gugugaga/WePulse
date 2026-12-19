import React from 'react';
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { Anchor, Pin, MousePointer2, BellRing, X } from 'lucide-react';
import { StudioStage } from '../components/StudioStage';
import { COLORS, SMOOTH_SPRING, SNAPPY_SPRING } from '../theme';

export const IslandDwellScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Timeline (360f = 12s):
  // 0-55: docked strip at top center -> hover expands to capsule (180ms feel)
  // 55-120: cursor drags island down OUTSIDE 48 DIP hot zone -> floats detached
  // 120-235: detached pill holds with smooth 20s countdown hairline + brief hover pause (160-195)
  // 235-360: high-urgency toast arrives right above/alongside open glass todo list!
  const expand = spring({ frame: frame - 18, fps, config: SNAPPY_SPRING });
  const dragProgress = interpolate(frame, [60, 108], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const easedDrag = 1 - Math.pow(1 - dragProgress, 3);

  const islandX = interpolate(easedDrag, [0, 1], [0, 320]);
  const islandY = interpolate(easedDrag, [0, 1], [0, 220]);
  const detached = frame >= 108 && frame < 245;
  const hoveringPaused = frame >= 162 && frame < 198;
  const toastPhase = spring({ frame: frame - 245, fps, config: SMOOTH_SPRING });

  // Countdown simulation: runs smoothly except paused during hover!
  const elapsedBeforeHover = Math.max(0, Math.min(frame, 162) - 108);
  const elapsedAfterHover = hoveringPaused ? 0 : Math.max(0, frame - 198);
  const dwellFrac = hoveringPaused
    ? 1 - elapsedBeforeHover / 180
    : Math.max(0.08, 1 - (elapsedBeforeHover + elapsedAfterHover) / 180);
  const secondsLeft = Math.max(1, Math.round(dwellFrac * 20));

  const pillWidth = interpolate(expand, [0, 1], [160, detached ? 388 : 340]);
  const pillHeight = interpolate(expand, [0, 1], [12, 62]);

  // Animated cursor
  const cursorX =
    frame < 60
      ? interpolate(frame, [0, 18], [180, 140], { extrapolateRight: 'clamp' })
      : frame < 162
        ? interpolate(easedDrag, [0, 1], [140, 460])
        : frame < 198
          ? 475
          : interpolate(frame, [198, 225], [475, 580], { extrapolateRight: 'clamp' });
  const cursorY =
    frame < 60
      ? interpolate(frame, [0, 18], [120, 46], { extrapolateRight: 'clamp' })
      : frame < 162
        ? interpolate(easedDrag, [0, 1], [46, 266])
        : frame < 198
          ? 272
          : interpolate(frame, [198, 225], [272, 390], { extrapolateRight: 'clamp' });

  return (
    <StudioStage chapter="灵动岛 · 脱离热区与 20s 自由悬停" chapterIndex="02">
      {/* Simulated desktop stage */}
      <AbsoluteFill style={{ padding: '126px 88px 64px', gap: 20 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-end',
          }}
        >
          <div>
            <div style={{ fontSize: 48, fontWeight: 700, letterSpacing: '-0.02em' }}>
              真正“灵动”的通知胶囊
            </div>
            <div style={{ fontSize: 22, color: COLORS.text2, marginTop: 8 }}>
              脱离 48 DIP 吸附热区后原地悬停 ≥ 20 秒，悬停暂停、离开重置，不再闪缩。
            </div>
          </div>
          <div
            style={{
              padding: '10px 20px',
              borderRadius: 999,
              background: hoveringPaused
                ? 'rgba(245,184,75,0.16)'
                : detached
                  ? 'rgba(46,169,142,0.18)'
                  : toastPhase > 0.3
                    ? 'rgba(242,109,102,0.18)'
                    : 'rgba(255,255,255,0.08)',
              border: `1px solid ${hoveringPaused ? COLORS.amber : detached ? COLORS.emerald : toastPhase > 0.3 ? COLORS.coral : COLORS.darkBorder}`,
              fontSize: 20,
              fontWeight: 600,
              color: hoveringPaused
                ? COLORS.amber
                : toastPhase > 0.3
                  ? '#FFBCAE'
                  : COLORS.mint,
            }}
          >
            {toastPhase > 0.3
              ? '通知卡独立弹出 · 20s 停留'
              : hoveringPaused
                ? '鼠标悬停中 · 倒计时已暂停'
                : detached
                  ? `已脱离热区 · 剩余 ${secondsLeft}s 后自动吸附`
                  : frame < 20
                    ? '静息贴边细条'
                    : '悬停 180ms 展开预览'}
          </div>
        </div>

        {/* Simulated Windows desktop frame */}
        <div
          style={{
            position: 'relative',
            flex: 1,
            borderRadius: 28,
            border: `1px solid ${COLORS.darkBorder}`,
            background:
              'radial-gradient(900px 520px at 15% 20%, rgba(34,84,78,0.45), transparent 70%), radial-gradient(760px 480px at 85% 80%, rgba(28,54,84,0.48), transparent 72%), #0B1517',
            boxShadow: '0 30px 90px rgba(0,0,0,0.48)',
            overflow: 'hidden',
          }}
        >
          {/* 48 DIP snap hot zone dashed guide */}
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: 112,
              borderBottom: '2px dashed rgba(112,239,199,0.28)',
              background:
                dragProgress > 0 && dragProgress < 1
                  ? 'linear-gradient(180deg, rgba(46,169,142,0.14), transparent)'
                  : 'transparent',
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'flex-end',
              padding: '0 22px 10px',
              fontSize: 16,
              color: 'rgba(112,239,199,0.68)',
              fontWeight: 500,
            }}
          >
            吸附热区（48 DIP）
          </div>

          {/* Faint blurred desktop workspace card hint */}
          <div
            style={{
              position: 'absolute',
              left: 64,
              bottom: 58,
              width: 560,
              height: 300,
              borderRadius: 20,
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid rgba(255,255,255,0.07)',
              padding: 28,
              opacity: toastPhase > 0.1 ? 0.35 : 0.7,
            }}
          >
            <div style={{ fontSize: 18, color: COLORS.text3, marginBottom: 16 }}>
              其他工作窗口 · 灵动岛绝不抢焦点（WS_EX_NOACTIVATE）
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {[0.82, 0.64, 0.9, 0.52].map((w, i) => (
                <div
                  key={i}
                  style={{
                    height: 14,
                    width: `${w * 100}%`,
                    borderRadius: 8,
                    background: 'rgba(255,255,255,0.08)',
                  }}
                />
              ))}
            </div>
          </div>

          {/* Dynamic Island (strip -> capsule -> detached) */}
          {frame < 252 && (
            <div
              style={{
                position: 'absolute',
                top: 22 + islandY,
                left: '50%',
                transform: `translateX(calc(-50% + ${islandX}px))`,
                width: pillWidth,
                height: pillHeight,
                borderRadius: 999,
                background: 'linear-gradient(160deg, rgba(28,54,49,0.94), rgba(8,27,25,0.95))',
                border: `1px solid ${hoveringPaused ? 'rgba(245,184,75,0.55)' : 'rgba(255,255,255,0.22)'}`,
                boxShadow:
                  '0 22px 54px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.24)',
                display: 'flex',
                alignItems: 'center',
                padding: expand > 0.2 ? '0 22px' : 0,
                gap: 12,
                overflow: 'hidden',
              }}
            >
              {expand > 0.25 && (
                <>
                  <span
                    style={{
                      width: 11,
                      height: 11,
                      borderRadius: '50%',
                      flex: 'none',
                      background: detached ? COLORS.coral : COLORS.mint,
                      boxShadow: `0 0 12px ${detached ? COLORS.coral : COLORS.mint}`,
                    }}
                  />
                  <span
                    style={{
                      fontSize: 20,
                      fontWeight: 600,
                      color: '#F4FCF9',
                      whiteSpace: 'nowrap',
                      flex: 1,
                    }}
                  >
                    {detached ? '1 条已过期 · 点击查看' : '3 条待办 · 14:00 评审'}
                  </span>
                  {detached && (
                    <div style={{ display: 'flex', gap: 10, color: '#D7EFEB' }}>
                      <Pin size={18} />
                      <Anchor size={18} />
                    </div>
                  )}
                </>
              )}

              {/* Inset rounded 20s countdown hairline */}
              {detached && (
                <div
                  style={{
                    position: 'absolute',
                    left: 28,
                    right: 28,
                    bottom: 6,
                    height: 3,
                    borderRadius: 99,
                    background: 'rgba(255,255,255,0.14)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${dwellFrac * 100}%`,
                      height: '100%',
                      borderRadius: 99,
                      background: hoveringPaused ? COLORS.amber : COLORS.coral,
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {/* Simulated pointer */}
          {frame < 232 && (
            <div
              style={{
                position: 'absolute',
                top: 22 + cursorY,
                left: '50%',
                transform: `translateX(calc(-50% + ${cursorX}px))`,
                filter: 'drop-shadow(0 6px 12px rgba(0,0,0,0.65))',
                pointerEvents: 'none',
              }}
            >
              <MousePointer2
                size={30}
                color="#FFFFFF"
                fill={frame >= 60 && frame < 108 ? COLORS.mint : '#0D1C19'}
              />
            </div>
          )}

          {/* High-urgency Toast Card coexisting alongside open mini glass panel */}
          {toastPhase > 0.01 && (
            <>
              <div
                style={{
                  position: 'absolute',
                  top: 32,
                  left: '50%',
                  transform: `translateX(-50%) translateY(${interpolate(toastPhase, [0, 1], [-24, 0])}px) scale(${interpolate(toastPhase, [0, 1], [0.94, 1])})`,
                  opacity: toastPhase,
                  width: 520,
                  padding: '20px 24px 24px',
                  borderRadius: 24,
                  background: 'linear-gradient(160deg, rgba(20,34,31,0.92), rgba(10,20,18,0.94))',
                  border: '1px solid rgba(255,255,255,0.18)',
                  boxShadow:
                    '0 28px 70px rgba(0,0,0,0.58), inset 0 1px 0 rgba(255,255,255,0.2)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <BellRing size={19} color={COLORS.amber} />
                  <span style={{ fontSize: 17, color: COLORS.amber, fontWeight: 600 }}>
                    高时效提醒 · 今天 15:00
                  </span>
                  <span style={{ marginLeft: 'auto', color: COLORS.text3 }}>
                    <X size={18} />
                  </span>
                </div>
                <div style={{ fontSize: 24, fontWeight: 600, color: COLORS.text1 }}>
                  同步 Q4 项目里程碑并确认交付清单
                </div>
                <div style={{ display: 'flex', gap: 12, marginTop: 4 }}>
                  <div
                    style={{
                      padding: '8px 20px',
                      borderRadius: 12,
                      background: COLORS.emerald,
                      color: '#F4FCF9',
                      fontSize: 18,
                      fontWeight: 600,
                    }}
                  >
                    完成
                  </div>
                  {['1h 后', '忽略'].map((label) => (
                    <div
                      key={label}
                      style={{
                        padding: '8px 18px',
                        borderRadius: 12,
                        background: 'rgba(255,255,255,0.08)',
                        color: COLORS.text1,
                        fontSize: 18,
                      }}
                    >
                      {label}
                    </div>
                  ))}
                </div>
                <div
                  style={{
                    position: 'absolute',
                    left: 24,
                    right: 24,
                    bottom: 8,
                    height: 3,
                    borderRadius: 99,
                    background: 'rgba(255,255,255,0.12)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${Math.max(0.15, 1 - (frame - 245) / 140) * 100}%`,
                      height: '100%',
                      background: COLORS.amber,
                    }}
                  />
                </div>
              </div>

              {/* Coexisting glass panel preview on the right */}
              <div
                style={{
                  position: 'absolute',
                  right: 72,
                  bottom: 44,
                  width: 380,
                  padding: 22,
                  borderRadius: 22,
                  background: 'rgba(14,24,22,0.62)',
                  backdropFilter: 'blur(24px)',
                  border: `1px solid ${COLORS.darkBorder}`,
                  opacity: toastPhase,
                  transform: `translateY(${interpolate(toastPhase, [0, 1], [30, 0])}px)`,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 18,
                    fontWeight: 600,
                    marginBottom: 14,
                  }}
                >
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: COLORS.mint,
                    }}
                  />
                  待办清单保持打开，两者独立并存
                </div>
                <div style={{ fontSize: 16, color: COLORS.text2, lineHeight: 1.7 }}>
                  • 灵动岛与清单拆分独立 HWND<br />
                  • 通知到达不关闭或打断编辑中清单
                </div>
              </div>
            </>
          )}
        </div>
      </AbsoluteFill>
    </StudioStage>
  );
};
