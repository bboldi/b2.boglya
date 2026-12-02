import { CheckIcon } from 'lucide-react';
import { t } from '../i18n';
import { THEMES, type Theme } from '../appearance';

/**
 * The theme cards of Account and of an App's settings. With `follow`, the first card is "Same as Boglya" and stands for no theme of
 * its own (`undefined`); its preview shows the theme it follows.
 */
export function ThemeOptions({ name, legend, value, onChange, follow }: { name: string; legend: string; value: Theme | undefined; onChange(theme: Theme | undefined): void; follow?: Theme }) {
  const card = (key: Theme | undefined, palette: Theme, label: string) => <label key={key ?? ''} className="theme-card">
    <input type="radio" name={name} value={key ?? ''} checked={value === key} onChange={() => onChange(key)} />
    <span className="theme-preview" data-palette={palette} aria-hidden="true"><span className="theme-preview-primary" /><span className="theme-preview-container" /></span>
    <span className="theme-name">{label}</span><CheckIcon className="theme-check" aria-hidden="true" />
  </label>;
  return <fieldset className="appearance-options"><legend>{legend}</legend><div className="theme-grid">
    {follow && card(undefined, follow, t('theme.follow', { theme: t(`theme.${follow}`) }))}
    {THEMES.map(key => card(key, key, t(`theme.${key}`)))}
  </div></fieldset>;
}
