import { cn } from './cn';

export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Nome acessível quando não há rótulo visível associado. */
  label: string;
  disabled?: boolean;
  className?: string;
}

/** Interruptor acessível (`role="switch"`) com o visual do protótipo. */
export function Switch({ checked, onChange, label, disabled = false, className }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'h-5 w-9 shrink-0 cursor-pointer rounded-full p-0.5 transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-[#D6B8A5]' : 'bg-[#D6D0C4]',
        className
      )}
    >
      <span
        className={cn(
          'block h-4 w-4 rounded-full bg-white transition-transform',
          checked ? 'translate-x-4' : 'translate-x-0'
        )}
      />
    </button>
  );
}
