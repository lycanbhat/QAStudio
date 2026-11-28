import { useId } from 'react';
import { cn } from '@/lib/utils';

export type LogoThemeVariant = 'auto' | 'light' | 'dark';

interface BrandMarkProps {
  className?: string;
  /** Force light or dark palette; defaults to `'auto'` (reacts to `.dark` root class). */
  variant?: LogoThemeVariant;
}

/**
 * Three-layer isometric stacked-card mark for QA Studio.
 * Uses CSS variables inside `<svg>` (or forced variant) so light and dark themes
 * preserve crisp contrast without changing geometry.
 */
export function BrandMark({ className, variant = 'auto' }: BrandMarkProps) {
  const uid = useId().replace(/:/g, '');
  const backId = `${uid}-back`;
  const midId = `${uid}-mid`;
  const frontId = `${uid}-front`;

  const palette =
    variant === 'dark'
      ? {
          backStart: '#44E3FA',
          backEnd: '#20C4E8',
          midStart: '#3B8DFF',
          midEnd: '#146CF5',
          frontStart: '#594DF0',
          frontEnd: '#3B2FC9',
        }
      : {
          backStart: '#39D5F4',
          backEnd: '#1EC0E3',
          midStart: '#1D7BFF',
          midEnd: '#0D63EA',
          frontStart: '#382DC0',
          frontEnd: '#281F9D',
        };

  return (
    <svg
      viewBox="0 0 92 92"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={cn(
        variant === 'auto' &&
          '[--qas-back-a:#39D5F4] [--qas-back-b:#1EC0E3] [--qas-front-a:#382DC0] [--qas-front-b:#281F9D] [--qas-mid-a:#1D7BFF] [--qas-mid-b:#0D63EA] dark:[--qas-back-a:#44E3FA] dark:[--qas-back-b:#20C4E8] dark:[--qas-front-a:#594DF0] dark:[--qas-front-b:#3B2FC9] dark:[--qas-mid-a:#3B8DFF] dark:[--qas-mid-b:#146CF5]',
        className,
      )}
    >
      <defs>
        <linearGradient id={backId} x1="0" y1="0" x2="42" y2="45" gradientUnits="userSpaceOnUse">
          <stop
            offset="0"
            stopColor={variant === 'auto' ? 'var(--qas-back-a)' : palette.backStart}
          />
          <stop offset="1" stopColor={variant === 'auto' ? 'var(--qas-back-b)' : palette.backEnd} />
        </linearGradient>
        <linearGradient id={midId} x1="0" y1="0" x2="42" y2="45" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={variant === 'auto' ? 'var(--qas-mid-a)' : palette.midStart} />
          <stop offset="1" stopColor={variant === 'auto' ? 'var(--qas-mid-b)' : palette.midEnd} />
        </linearGradient>
        <linearGradient id={frontId} x1="0" y1="0" x2="42" y2="45" gradientUnits="userSpaceOnUse">
          <stop
            offset="0"
            stopColor={variant === 'auto' ? 'var(--qas-front-a)' : palette.frontStart}
          />
          <stop
            offset="1"
            stopColor={variant === 'auto' ? 'var(--qas-front-b)' : palette.frontEnd}
          />
        </linearGradient>
      </defs>

      <rect
        x="0"
        y="0"
        width="42"
        height="45"
        rx="6.5"
        transform="translate(13 27.5) skewY(-30)"
        fill={`url(#${backId})`}
      />
      <rect
        x="0"
        y="0"
        width="42"
        height="45"
        rx="6.5"
        transform="translate(25 35.5) skewY(-30)"
        fill={`url(#${midId})`}
      />
      <rect
        x="0"
        y="0"
        width="42"
        height="45"
        rx="6.5"
        transform="translate(37 43.5) skewY(-30)"
        fill={`url(#${frontId})`}
      />
    </svg>
  );
}

interface BrandLogoProps {
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: LogoThemeVariant;
}

const SIZE_STYLES = {
  sm: { gap: 'gap-2', mark: 'size-5', text: 'text-sm font-bold tracking-tight' },
  md: { gap: 'gap-2.5', mark: 'size-6', text: 'text-base font-bold tracking-tight' },
  lg: { gap: 'gap-3', mark: 'size-10', text: 'text-2xl font-bold tracking-tight' },
} as const;

/** Full horizontal QA Studio logo (isometric mark + wordmark). */
export function BrandLogo({ className, size = 'sm', variant = 'auto' }: BrandLogoProps) {
  const s = SIZE_STYLES[size];
  const textTone =
    variant === 'dark'
      ? 'text-[#F8FAFC]'
      : variant === 'light'
        ? 'text-[#0F172A]'
        : 'text-[#0F172A] dark:text-[#F8FAFC]';

  return (
    <span className={cn('inline-flex items-center select-none', s.gap, className)}>
      <BrandMark className={s.mark} variant={variant} />
      <span className={cn(s.text, textTone)}>QA Studio</span>
    </span>
  );
}
