import { expect, it } from 'vitest';
import en from './en.json';
import hu from './hu.json';
import { chooseLocale, errorMessage, setLocale, t } from './index';
it('has exactly matching nonempty English and Hungarian keys', () => {
  expect(Object.keys(hu).sort()).toEqual(Object.keys(en).sort());
  expect(Object.values(hu).every(value => value.trim())).toBe(true);
});
it('prefers supported account locale, then browser language, then English', () => {
  expect(chooseLocale('hu', 'en-US')).toBe('hu');
  expect(chooseLocale('en', 'hu-HU')).toBe('en');
  expect(chooseLocale(null, 'hu-HU')).toBe('hu');
  expect(chooseLocale('fr', 'hu-HU')).toBe('hu');
  expect(chooseLocale(null, 'de-DE')).toBe('en');
});
it('translates dictionary keys', () => { setLocale('en'); expect(t('brand')).toBe('Boglya'); });

it('discloses Build App creation authority in both languages without claiming verified client identity', () => {
  expect(en['grant.build.description']).toContain('create Apps if you are a Builder');
  expect(hu['grant.build.description']).toContain('Appok létrehozása építői jogosultsággal');
  expect(en['consent.client']).toBe('Client name');
  expect(hu['consent.client']).toBe('Kliens neve');
});

it('explains evaluation exhaustion in both languages', () => {
  for (const [locale, dictionary] of [['en', en], ['hu', hu]] as const) {
    setLocale(locale);
    expect(errorMessage({ code: 'EVALUATION_BUDGET_EXCEEDED' })).toBe(dictionary['error.evaluationBudget']);
  }
  setLocale('en');
});

it('uses everyday wording for family screens in both languages', () => {
  for (const dictionary of [en, hu]) {
    for (const key of ['view.search', 'records.empty', 'relation.hidden', 'chart.records', 'heatmap.summary', 'quick.more'] as const)
      expect(dictionary[key].replace(/\{\w+\}/g, '')).not.toMatch(/records?|fields?|entities|blocks?|rekord|mezők/i);
    expect(dictionary).not.toHaveProperty('form.defaults');
  }
});

it('explains derived-query limits and stale cursors in both languages, naming only the Spec Field', () => {
  for (const [locale, dictionary] of [['en', en], ['hu', hu]] as const) {
    setLocale(locale);
    expect(errorMessage({ code: 'DERIVED_QUERY_LIMIT_EXCEEDED' })).toBe(dictionary['error.derivedQueryLimit']);
    expect(errorMessage({ code: 'DERIVED_QUERY_LIMIT_EXCEEDED', details: { label: 'Need water' } })).toBe(dictionary['error.derivedQueryFieldLimit'].replace('{field}', 'Need water'));
    expect(errorMessage({ code: 'INVALID_CURSOR' })).toBe(dictionary['error.invalidCursor']);
  }
  setLocale('en');
});
