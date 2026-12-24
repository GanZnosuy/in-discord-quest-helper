import React from 'react';
import {
  AbsoluteFill,
  Audio,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

const PERKS = [
  { icon: '∞', text: 'Không giới hạn Quest mỗi ngày', color: '#34d399' },
  { icon: '⚡', text: 'Tự động Mốc Activity (700 Orbs)', color: '#a78bfa' },
  { icon: '🛡️', text: 'Lá chắn chống "Bạn bận rộn quá!"', color: '#38bdf8' },
  { icon: '🔇', text: 'Tắt 100% quảng cáo & không đợi 15s', color: '#fbbf24' },
];

const EqBars: React.FC<{ frame: number; count?: number; height?: number }> = ({
  frame,
  count = 18,
  height = 38,
}) => {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-end',
        gap: 4,
        height,
      }}
    >
      {Array.from({ length: count }).map((_, i) => {
        const wave =
          0.25 +
          0.75 *
            Math.abs(Math.sin(frame * 0.22 + i * 0.65) * Math.cos(frame * 0.09 + i * 0.31));
        const h = Math.max(6, Math.round(wave * height));
        return (
          <div
            key={i}
            style={{
              width: 5,
              height: h,
              borderRadius: 99,
              background: 'linear-gradient(180deg, #1db954 0%, #a78bfa 100%)',
              opacity: 0.9,
            }}
          />
        );
      })}
    </div>
  );
};

export const SpotifyProAd: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const progress = Math.min(1, frame / durationInFrames);
  const secNow = Math.min(15, Math.floor(frame / fps));
  const timeLabel = `0:${String(secNow).padStart(2, '0')}`;

  const glowX = 50 + Math.sin(frame * 0.04) * 14;
  const glowY = 38 + Math.cos(frame * 0.03) * 10;

  // Scene transitions
  const s1Opacity = interpolate(frame, [0, 12, 102, 118], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const s2Opacity = interpolate(frame, [110, 124, 306, 322], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const s3Opacity = interpolate(frame, [316, 332, 450], [0, 1, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const ringPulse = 1 + Math.sin(frame * 0.16) * 0.06;
  const ctaPulse = 1 + Math.sin(frame * 0.25) * 0.03;

  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(circle at ${glowX}% ${glowY}%, rgba(29,185,84,0.28) 0%, rgba(88,101,242,0.24) 36%, #0b0d17 78%)`,
        fontFamily: "'Segoe UI', Roboto, Arial, sans-serif",
        color: '#f8fafc',
        overflow: 'hidden',
      }}
    >
      <Audio src={staticFile('ad-audio.mp3')} />

      {/* Top Sponsored pill */}
      <div
        style={{
          position: 'absolute',
          top: 20,
          left: 28,
          right: 28,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 12px',
            borderRadius: 999,
            background: 'rgba(15,23,42,0.65)',
            border: '1px solid rgba(29,185,84,0.45)',
            fontSize: 12,
            fontWeight: 800,
            letterSpacing: 0.8,
            color: '#6ee7b7',
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: '#1db954',
              display: 'inline-block',
            }}
          />
          QUẢNG CÁO · QUEST HELPER FREE
        </div>
        <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700 }}>
          discord quest helper
        </div>
      </div>

      {/* SCENE 1: Hook */}
      {frame < 122 && (
        <AbsoluteFill
          style={{
            opacity: s1Opacity,
            justifyContent: 'center',
            alignItems: 'center',
            padding: '0 48px',
            textAlign: 'center',
          }}
        >
          <div
            style={{
              width: 92,
              height: 92,
              borderRadius: '50%',
              transform: `scale(${ringPulse})`,
              background: 'linear-gradient(135deg, #1db954 0%, #5865f2 100%)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 0 42px rgba(29,185,84,0.45)',
              marginBottom: 18,
              fontSize: 42,
            }}
          >
            🎧
          </div>
          <div
            style={{
              fontSize: 34,
              fontWeight: 900,
              lineHeight: 1.18,
              letterSpacing: -0.5,
              maxWidth: 580,
              marginBottom: 12,
            }}
          >
            Đang cày Quest mà bị{' '}
            <span style={{ color: '#6ee7b7' }}>ngắt quãng?</span>
          </div>
          <div style={{ fontSize: 17, color: '#cbd5e1', marginBottom: 18 }}>
            Đừng để quảng cáo 15 giây làm gián đoạn chuỗi Orbs của bạn.
          </div>
          <EqBars frame={frame} count={20} height={32} />
        </AbsoluteFill>
      )}

      {/* SCENE 2: 4 Pro Perks */}
      {frame >= 106 && frame < 326 && (
        <AbsoluteFill
          style={{
            opacity: s2Opacity,
            justifyContent: 'center',
            alignItems: 'center',
            padding: '32px 54px 66px',
          }}
        >
          <div
            style={{
              fontSize: 24,
              fontWeight: 900,
              marginBottom: 16,
              color: '#f8fafc',
              letterSpacing: -0.3,
            }}
          >
            Mở khóa toàn bộ với{' '}
            <span style={{ color: '#a78bfa' }}>Quest Helper PRO</span>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: 14,
              width: '100%',
              maxWidth: 612,
            }}
          >
            {PERKS.map((p, idx) => {
              const enter = spring({
                frame: frame - (116 + idx * 14),
                fps,
                config: { damping: 14, stiffness: 120 },
              });
              return (
                <div
                  key={p.text}
                  style={{
                    opacity: enter,
                    transform: `translateY(${(1 - enter) * 18}px) scale(${0.95 + enter * 0.05})`,
                    padding: '15px 16px',
                    borderRadius: 14,
                    background: 'rgba(15,23,42,0.72)',
                    border: `1px solid ${p.color}55`,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    boxShadow: '0 10px 26px rgba(0,0,0,0.32)',
                  }}
                >
                  <div
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 10,
                      background: `${p.color}22`,
                      color: p.color,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 20,
                      fontWeight: 900,
                      flexShrink: 0,
                    }}
                  >
                    {p.icon}
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 800, lineHeight: 1.25 }}>
                    {p.text}
                  </div>
                </div>
              );
            })}
          </div>
        </AbsoluteFill>
      )}

      {/* SCENE 3: Pricing + CTA */}
      {frame >= 312 && (
        <AbsoluteFill
          style={{
            opacity: s3Opacity,
            justifyContent: 'center',
            alignItems: 'center',
            padding: '20px 44px 64px',
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: 44, marginBottom: 6 }}>👑</div>
          <div
            style={{
              fontSize: 32,
              fontWeight: 900,
              letterSpacing: -0.4,
              marginBottom: 10,
            }}
          >
            Chỉ <span style={{ color: '#6ee7b7' }}>29.000đ</span> / tháng
          </div>
          <div
            style={{
              fontSize: 15,
              color: '#cbd5e1',
              padding: '5px 14px',
              borderRadius: 999,
              background: 'rgba(167,139,250,0.18)',
              border: '1px solid rgba(167,139,250,0.45)',
              fontWeight: 700,
              marginBottom: 18,
            }}
          >
            Hoặc 149.000đ Trọn đời · 1 PC + 1 Mobile
          </div>
          <div
            style={{
              transform: `scale(${ctaPulse})`,
              padding: '13px 28px',
              borderRadius: 999,
              background: 'linear-gradient(90deg, #1db954 0%, #5865f2 100%)',
              color: '#ffffff',
              fontSize: 16,
              fontWeight: 900,
              letterSpacing: 0.6,
              boxShadow: '0 0 34px rgba(29,185,84,0.48)',
              marginBottom: 14,
            }}
          >
            NÂNG CẤP PRO NGAY ↗
          </div>
          <EqBars frame={frame} count={16} height={22} />
        </AbsoluteFill>
      )}

      {/* Persistent Spotify-style Bottom Player Bar */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          padding: '10px 28px 14px',
          background: 'rgba(7,9,18,0.82)',
          borderTop: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 11,
            color: '#94a3b8',
            fontWeight: 700,
            marginBottom: 6,
          }}
        >
          <span>{timeLabel}</span>
          <span>Sponsored · Quest Helper Pro</span>
          <span>0:15</span>
        </div>
        <div
          style={{
            height: 5,
            borderRadius: 99,
            background: 'rgba(255,255,255,0.14)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              height: '100%',
              width: `${Math.round(progress * 1000) / 10}%`,
              borderRadius: 99,
              background: 'linear-gradient(90deg, #1db954 0%, #a78bfa 100%)',
            }}
          />
        </div>
      </div>
    </AbsoluteFill>
  );
};
