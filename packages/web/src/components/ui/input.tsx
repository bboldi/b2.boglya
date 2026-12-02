import type * as React from 'react';
import { Input as InputPrimitive } from '@base-ui/react/input';
import { cn } from '@/lib/utils';

/** Outlined Material 3 style control surface, shared by Input, Textarea and NativeSelect. */
export const controlClass = 'w-full min-w-0 rounded-xl border border-outline bg-transparent px-4 text-base text-on-surface outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-on-surface-variant/80 hover:border-on-surface focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-1 aria-invalid:ring-destructive data-[size=default]:min-h-14 data-[size=sm]:min-h-11 data-[size=sm]:px-3';

function Input({ className, type, size = 'default', ...props }: Omit<React.ComponentProps<'input'>, 'size'> & { size?: 'sm' | 'default' }) {
  return <InputPrimitive type={type} data-slot="input" data-size={size} className={cn(controlClass, className)} {...props} />;
}

export { Input };
