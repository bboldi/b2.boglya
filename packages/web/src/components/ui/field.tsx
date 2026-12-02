import type * as React from 'react';
import { cn } from '@/lib/utils';
import { Label } from './label';

function FieldGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="field-group" className={cn('flex w-full flex-col gap-6', className)} {...props} />;
}

/** No group role: one labelled control per Field keeps the accessibility tree flat. */
function Field({ className, invalid, ...props }: React.ComponentProps<'div'> & { invalid?: boolean }) {
  return <div data-slot="field" data-invalid={invalid || undefined} className={cn('group/field flex w-full min-w-0 flex-col gap-1.5', className)} {...props} />;
}

function FieldDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="field-description" className={cn('mb-0 px-1 text-left text-[0.8125rem] leading-5 font-normal text-on-surface-variant', className)} {...props} />;
}

function FieldError({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="field-error" className={cn('mb-0 px-1 text-[0.8125rem] leading-5 font-medium text-destructive', className)} {...props} />;
}

/** The visible label row above a control; `children` after the label sit at the row's end. */
function FieldLabel({ htmlFor, label, children }: { htmlFor: string; label: React.ReactNode; children?: React.ReactNode }) {
  return <div className="field-head"><Label htmlFor={htmlFor}>{label}</Label>{children}</div>;
}

export { Field, FieldDescription, FieldError, FieldGroup, FieldLabel };
