import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { CheckIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** `round`: the to-do style check. `toggle`: an on/off switch for a plain yes/no value. The root is the 48px touch target; the visible ring or track is the inner mark. */
function Checkbox({ className, round = false, toggle = false, ...props }: CheckboxPrimitive.Root.Props & { round?: boolean; toggle?: boolean }) {
  if (toggle) return <CheckboxPrimitive.Root data-slot="checkbox" data-toggle="" className={cn('group/checkbox relative inline-flex h-12 w-14 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/40 data-disabled:cursor-progress', className)} {...props}>
    <span aria-hidden="true" className="flex h-8 w-13 items-center rounded-full border-2 border-outline bg-surface-container-highest px-1 transition-colors duration-200 group-data-checked/checkbox:border-primary group-data-checked/checkbox:bg-primary">
      <span className="size-4 rounded-full bg-outline transition-[transform,width,height,background-color] duration-200 group-data-checked/checkbox:size-6 group-data-checked/checkbox:translate-x-5 group-data-checked/checkbox:bg-on-primary group-active/checkbox:scale-110" />
    </span>
  </CheckboxPrimitive.Root>;
  return <CheckboxPrimitive.Root data-slot="checkbox" data-round={round || undefined} className={cn('group/checkbox state-layer relative inline-flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-full text-primary outline-none focus-visible:ring-3 focus-visible:ring-ring/40 data-disabled:cursor-progress', className)} {...props}>
    <span aria-hidden="true" className="check-mark grid size-6 place-content-center rounded-md border-2 border-outline text-on-primary transition-[background-color,border-color,transform] duration-200 group-data-round/checkbox:rounded-full group-data-checked/checkbox:border-primary group-data-checked/checkbox:bg-primary group-active/checkbox:scale-90">
      <CheckboxPrimitive.Indicator data-slot="checkbox-indicator" className="check-pop grid place-content-center [&>svg]:size-4"><CheckIcon strokeWidth={3} /></CheckboxPrimitive.Indicator>
    </span>
  </CheckboxPrimitive.Root>;
}

export { Checkbox };
