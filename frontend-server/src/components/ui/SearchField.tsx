import { forwardRef, type InputHTMLAttributes } from 'react';
import { Search } from 'lucide-react';
import { cn } from './cn';

export interface SearchFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  'aria-label': string;
  containerClassName?: string;
}

/** Campo de busca com ícone, padrão das toolbars das páginas. */
export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(
  ({ className, containerClassName, type = 'text', ...rest }, ref) => (
    <div className={cn('relative min-w-[220px] flex-1', containerClassName)}>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877E]"
        aria-hidden="true"
      />
      <input
        ref={ref}
        type={type}
        className={cn(
          'h-9 w-full rounded-xl border border-[#E5E0D6] bg-white/90 pl-9 pr-3 text-[12.5px] text-[#1E1D1B] placeholder:text-[#9A948A] focus:border-[#C9C2B6] focus:outline-none',
          className
        )}
        {...rest}
      />
    </div>
  )
);
SearchField.displayName = 'SearchField';
