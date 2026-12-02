import type * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva('inline-flex w-fit max-w-full shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full px-2.5 py-0.5 text-[0.8125rem] leading-5 font-medium whitespace-nowrap', {
  variants: { variant: { default: 'bg-secondary-container text-on-secondary-container', outline: 'border border-outline-variant text-on-surface-variant', tone: 'tone-chip', error: 'bg-error-container text-on-error-container', primary: 'bg-primary text-on-primary' } },
  defaultVariants: { variant: 'default' },
});

function Badge({ className, variant = 'default', ...props }: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" data-variant={variant} className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
