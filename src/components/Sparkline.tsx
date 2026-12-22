import { memo } from 'react';
import { cn } from '../lib/cn';

interface SparklineProps {
  values: number[];
  max?: number;
  tone?: 'emerald' | 'amber' | 'coral' | 'neutral';
  className?: string;
}

const STROKE_MAP = {
  emerald: 'stroke-emerald-accent',
  amber: 'stroke-amber-accent',
  coral: 'stroke-coral-accent',
  neutral: 'stroke-ink-secondary',
} as const;

export const Sparkline = memo(function Sparkline({
  values,
  max = 100,
  tone = 'emerald',
  className,
}: SparklineProps) {
  const width = 160;
  const height = 40;
  const safeMax = Number.isFinite(max) && max > 0 ? max : 100;
  const cleanValues = values.map((v) => (Number.isFinite(v) ? v : 0));
  const safe = cleanValues.length > 1 ? cleanValues : [0, cleanValues[0] ?? 0];
  const step = width / (safe.length - 1);

  const points = safe
    .map((v, i) => {
      const clamped = Math.max(0, Math.min(safeMax, v));
      const x = Math.round(i * step * 10) / 10;
      const y = Math.round((height - 4 - (clamped / safeMax) * (height - 8)) * 10) / 10;
      return `${x},${y}`;
    })
    .join(' ');

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className={cn('h-10 w-full overflow-visible', className)}
      shapeRendering="geometricPrecision"
      aria-hidden="true"
    >
      <line
        x1="0"
        y1={height - 2}
        x2={width}
        y2={height - 2}
        className="stroke-border"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
      <polyline
        fill="none"
        points={points}
        className={cn(STROKE_MAP[tone])}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
});

interface RadialGaugeProps {
  /** 0-100, or null while there is nothing to show yet */
  percent: number | null;
  label: string;
  tone: keyof typeof STROKE_MAP;
  size?: number;
}

export const RadialGauge = memo(function RadialGauge({
  percent,
  label,
  tone,
  size = 104,
}: RadialGaugeProps) {
  const filled = percent === null ? 0 : Math.max(0, Math.min(100, Math.round(percent)));
  const r = 42;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - filled / 100);

  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg
        role="img"
        viewBox="0 0 100 100"
        width={size}
        height={size}
        shapeRendering="geometricPrecision"
        aria-label={percent === null ? `${label}: not measured yet` : `${label}: ${filled}%`}
      >
        <circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          stroke="currentColor"
          className="text-white/12"
          strokeWidth="8"
        />
        <circle
          cx="50"
          cy="50"
          r={r}
          fill="none"
          className={cn(STROKE_MAP[tone], 'transition-[stroke-dashoffset] duration-300 ease-out')}
          strokeWidth="8"
          strokeLinecap={filled > 0 ? 'round' : 'butt'}
          strokeDasharray={circ}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 50 50)"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="font-display text-2xl font-bold numeric-kpi text-on-anchor">
          {percent === null ? '—' : `${filled}%`}
        </span>
        <span className="mt-0.5 text-[10px] font-medium uppercase tracking-wider text-on-anchor-muted">
          {label}
        </span>
      </div>
    </div>
  );
});

export const RigPulseMark = memo(function RigPulseMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      width="28"
      height="28"
      shapeRendering="geometricPrecision"
      className={className}
      aria-hidden="true"
    >
      <rect x="2" y="2" width="28" height="28" rx="8" className="fill-anchor dark:fill-emerald-accent" />
      <path
        d="M7 17H11.5L14 10.5L18 21.5L20.5 17H25"
        fill="none"
        className="stroke-emerald-strong dark:stroke-anchor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
});
