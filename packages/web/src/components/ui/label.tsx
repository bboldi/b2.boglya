import type * as React from 'react';
import { cn } from '@/lib/utils';

function Label({ className, ...props }: React.ComponentProps<'label'>) {
  return <label data-slot="label" className={cn('flex items-center gap-1 text-sm leading-5 font-medium text-on-surface-variant select-none', className)} {...props} />;
}

export { Label };
