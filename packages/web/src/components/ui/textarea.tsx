import type * as React from 'react';
import { cn } from '@/lib/utils';
import { controlClass } from './input';

function Textarea({ className, size = 'default', ...props }: React.ComponentProps<'textarea'> & { size?: 'sm' | 'default' }) {
  return <textarea data-slot="textarea" data-size={size} className={cn(controlClass, 'flex py-3.5 leading-normal data-[size=default]:min-h-28 data-[size=sm]:py-2', className)} {...props} />;
}

export { Textarea };
