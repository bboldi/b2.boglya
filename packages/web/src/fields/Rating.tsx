import { useRef } from 'react';
import { StarIcon } from 'lucide-react';
import { validRating } from '@boglya/app-spec/formats';
import { t } from '../i18n';

/** One tab stop; arrows, Home and End choose and focus a star. An empty rating is never presented as zero. */
export function Rating({ value, label, onChange, disabled, id, invalid, describedBy, required }: {
  value: unknown; label: string; onChange?(value: number): void; disabled?: boolean; id?: string; invalid?: boolean; describedBy?: string; required?: boolean;
}) {
  const group = useRef<HTMLSpanElement>(null), selected = validRating(value) ? value : undefined;
  const text = selected === undefined ? value == null ? t('rating.unset') : String(value) : t('rating.value', { value: selected, max: 5 });
  if (!onChange) return <span className="rating-static" role="img" aria-label={`${label}: ${text}`}>
    {value != null && !selected ? String(value) : Array.from({ length: 5 }, (_, i) => <StarIcon key={i} aria-hidden="true" data-filled={selected !== undefined && i < selected || undefined} />)}
  </span>;
  return <span ref={group} className="rating-options" role="radiogroup" aria-label={label} id={id} tabIndex={-1} aria-required={required || undefined} aria-invalid={invalid || undefined} aria-describedby={describedBy} aria-busy={disabled || undefined}
    onFocus={event => { if (event.target === event.currentTarget) group.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus(); }}>
    {Array.from({ length: 5 }, (_, i) => {
      const star = i + 1;
      return <button key={star} type="button" role="radio" aria-label={t('rating.value', { value: star, max: 5 })} aria-checked={selected === star} aria-disabled={disabled || undefined} tabIndex={star === (selected ?? 1) ? 0 : -1}
        onClick={() => { if (!disabled) onChange(star); }} onKeyDown={event => {
          const next = event.key === 'Home' ? 1 : event.key === 'End' ? 5 : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? star % 5 + 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (star + 3) % 5 + 1 : undefined;
          if (next === undefined) return;
          event.preventDefault();
          if (!disabled) { group.current?.querySelectorAll<HTMLButtonElement>('button')[next - 1]?.focus(); onChange(next); }
        }}><StarIcon aria-hidden="true" data-filled={selected !== undefined && star <= selected || undefined} /></button>;
    })}
  </span>;
}
