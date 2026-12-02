import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

// shadcn structure, Boglya Material 3 style: pill shapes, tonal colours, a state layer (::after) for hover/focus/pressed.
const buttonVariants = cva(
  "group/button state-layer relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full border border-transparent text-sm font-semibold whitespace-nowrap no-underline outline-none select-none transition-[box-shadow,background-color,color] duration-200 focus-visible:ring-3 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-40 aria-disabled:pointer-events-none aria-disabled:opacity-40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-5",
  {
    variants: {
      variant: {
        default: 'bg-primary text-on-primary',
        tonal: 'bg-secondary-container text-on-secondary-container',
        outline: 'border-outline-variant bg-transparent text-on-surface',
        ghost: 'bg-transparent text-primary',
        quiet: 'bg-transparent text-on-surface-variant',
        destructive: 'bg-destructive text-on-destructive',
        danger: 'bg-transparent text-destructive',
        fab: 'bg-primary-container text-on-primary-container shadow-fab hover:shadow-fab-hover',
      },
      size: {
        default: 'min-h-11 px-6',
        sm: 'min-h-10 px-4',
        xs: 'min-h-9 px-3 text-[0.8125rem] [&_svg:not([class*=size-])]:size-4',
        lg: 'min-h-12 px-7 text-base',
        icon: 'size-12 [&_svg:not([class*=size-])]:size-6',
        'icon-sm': 'size-10',
        fab: 'h-14 min-w-14 px-4 text-base [&_svg:not([class*=size-])]:size-6',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

function Button({ className, variant = 'default', size = 'default', ...props }: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return <ButtonPrimitive data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };
