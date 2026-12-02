import type * as React from 'react';
import { CircleAlertIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

const ICONS = { error: CircleAlertIcon, warning: TriangleAlertIcon, success: CircleCheckIcon, info: InfoIcon };

/** A tonal message surface. The caller sets `role` (alert or status); the icon is decorative. */
function Notice({ variant = 'info', className, children, ...props }: React.ComponentProps<'div'> & { variant?: keyof typeof ICONS }) {
  const Icon = ICONS[variant];
  return <div data-slot="notice" className={cn('notice', `notice-${variant}`, className)} {...props}><Icon aria-hidden="true" /><div className="notice-body">{children}</div></div>;
}

export { Notice };
