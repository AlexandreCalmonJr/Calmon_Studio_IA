import { forwardRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { cn } from './cn';

const CONTROL =
  'w-full h-9 rounded-xl bg-white border border-[#E5E0D6] text-[12.5px] text-[#1E1D1B] focus:outline-none focus:border-[#C9C2B6] disabled:opacity-60';

export interface FieldProps {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** Rótulo + controle + dica/erro, no padrão dos formulários do protótipo. */
export function Field({ label, htmlFor, hint, error, className, children }: FieldProps) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={htmlFor} className="text-[12.5px] text-[#2C2A27]">
        {label}
      </label>
      {children}
      {hint && !error ? <span className="text-[11px] text-[#8C877E]">{hint}</span> : null}
      {error ? (
        <span role="alert" className="text-[11px] text-[#B4473A]">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...rest }, ref) => (
    <input ref={ref} className={cn(CONTROL, 'px-3.5', className)} {...rest} />
  )
);
TextInput.displayName = 'TextInput';

export const SelectInput = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement>
>(({ className, children, ...rest }, ref) => (
  <select ref={ref} className={cn(CONTROL, 'px-3', className)} {...rest}>
    {children}
  </select>
));
SelectInput.displayName = 'SelectInput';
