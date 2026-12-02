import type { ComponentProps } from 'react';
import { EmphasisLabels } from './EmphasisLabels';
import { expressionDisplay } from '@boglya/app-spec/display';
import { formatNumber } from '../format';
import { t, useLocale } from '../i18n';
import { ControlView as OperatedControl } from './Controls';
import { emphasisClass } from './model';

/** Pure progress presentation stays separate from the Controls that write data. */
export function ControlView(props: ComponentProps<typeof OperatedControl>) {
  const locale = useLocale(), { control, shown, scope, title } = props;
  if (control.control !== 'progress') return <><OperatedControl {...props} />{shown.visible && <EmphasisLabels labels={shown.labels} />}</>;
  const numeric = (value: unknown) => typeof value === 'number' ? value : typeof value === 'string' && Number.isFinite(Number(value)) ? Number(value) : 0;
  const value = numeric(shown.state), target = numeric(shown.target), ratio = target > 0 ? Math.min(1, Math.max(0, value / target)) : 0;
  const display = expressionDisplay(control.state, scope.entity, scope.app.expanded.spec);
  const targetDisplay = 'value' in control.target ? display : expressionDisplay(control.target, scope.entity, scope.app.expanded.spec);
  const text = `${formatNumber(shown.state, locale, display, scope.app.settings?.values)} / ${formatNumber(shown.target, locale, targetDisplay, scope.app.settings?.values)}`;
  const stateField = 'field' in control.state && !('agg' in control.state) ? control.state.field : undefined;
  const label = control.label ?? scope.entity.fields.find(field => field.key === stateField)?.label;
  const base = label ?? t('progress.name'), name = title ? `${base}: ${title}` : base;
  return <span className={`control progress ${emphasisClass(shown.emphasis)}`} data-complete={ratio >= 1 || undefined}>{label && <span className="progress-label">{label}</span>}
    {control.shape === 'ring'
      ? <svg className="progress-ring" viewBox="0 0 36 36" role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(value, target)} aria-valuetext={text}><circle className="progress-ring-track" cx="18" cy="18" r="15" /><circle className="progress-ring-fill" cx="18" cy="18" r="15" pathLength={100} strokeDasharray={`${ratio * 100} 100`} /></svg>
      : <span className="progress-track" role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(value, target)} aria-valuetext={text}><span className="progress-fill" style={{ width: `${ratio * 100}%` }} /></span>}
    <span className="progress-text" aria-hidden="true">{text}</span><EmphasisLabels labels={shown.labels} /></span>;
}
