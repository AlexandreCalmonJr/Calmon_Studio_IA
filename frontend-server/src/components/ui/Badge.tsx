import type { ReactNode } from 'react';
import { cn } from './cn';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}

const TONE: Record<BadgeTone, string> = {
  neutral: 'bg-[#F3F0EA] border-[#E5E0D6] text-[#57534E]',
  accent: 'bg-[#F7E9E1] border-[#EAC8B4] text-[#B5663F]',
  success: 'bg-[#EAF3EC] border-[#C9E0CE] text-[#3A7D52]',
  warning: 'bg-[#FBF1DF] border-[#EAD9B2] text-[#8A6A24]',
  danger: 'bg-[#F9E7E5] border-[#E8C3BE] text-[#B4473A]',
};

/** Pílula de estado/categoria com tons semânticos em tokens do novo tema. */
export function Badge({ tone = 'neutral', children, className }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-tight max-w-full',
        TONE[tone],
        className
      )}
    >
      {children}
    </span>
  );
}
