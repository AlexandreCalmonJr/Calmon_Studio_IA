import { forwardRef, type TextareaHTMLAttributes } from 'react';
import { cn } from './cn';

/** Textarea do composer (sem borda própria; a moldura vem do container). */
export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...rest }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      'w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[#1E1D1B] placeholder:text-[#8C877E] focus:outline-none',
      className
    )}
    {...rest}
  />
));
Textarea.displayName = 'Textarea';
