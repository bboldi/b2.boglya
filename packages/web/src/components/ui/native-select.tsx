import type * as React from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { controlClass } from './input';

function NativeSelect({ className, wrapperClassName, size = 'default', ...props }: Omit<React.ComponentProps<'select'>, 'size'> & { size?: 'sm' | 'default'; wrapperClassName?: string }) {
  return <div className={cn('group/native-select relative w-full has-[select:disabled]:opacity-50', wrapperClassName)} data-slot="native-select-wrapper">
    <select data-slot="native-select" data-size={size} className={cn(controlClass, 'cursor-pointer appearance-none pr-11', className)} {...props} />
    <ChevronDownIcon className="pointer-events-none absolute top-1/2 right-3.5 size-5 -translate-y-1/2 text-on-surface-variant select-none" aria-hidden="true" data-slot="native-select-icon" />
  </div>;
}

function NativeSelectOption({ className, ...props }: React.ComponentProps<'option'>) {
  return <option data-slot="native-select-option" className={cn('bg-[Canvas] text-[CanvasText]', className)} {...props} />;
}

export { NativeSelect, NativeSelectOption };
