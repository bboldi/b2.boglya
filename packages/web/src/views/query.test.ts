import { expect, it } from 'vitest';
import { testApp } from '../test-app';
import { relationReturnPath } from './query';

it('returns from a Relation detour to the form it came from, with only what belongs to this App', () => {
  const app = testApp({ dslVersion: '2', name: 'App', entities: [{ key: 'item', label: 'Item', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'parent', label: 'Parent', type: 'relation', target: 'item' }] }],
    views: [{ key: 'list', label: 'List', blocks: [{ type: 'list', entity: 'item', create: true }] }] });
  expect(relationReturnPath(app, { appId: 'app', entity: 'item' })).toBe('/a/app/new/item');
  expect(relationReturnPath(app, { appId: 'app', entity: 'item', prefill: 'parent:r_aaaaaaaaaaaaaaaa' })).toBe('/a/app/new/item?prefill=parent%3Ar_aaaaaaaaaaaaaaaa');
  expect(relationReturnPath(app, { appId: 'app', entity: 'item', prefill: 'https://evil.test', from: 'https://evil.test' })).toBe('/a/app/new/item');
  // The View the first form came from, and its state, which returnPath parses again.
  expect(relationReturnPath(app, { appId: 'app', entity: 'item', from: 'list', fv: 'q=milk' })).toBe('/a/app/new/item?from=list&fv=q%3Dmilk');
  expect(relationReturnPath(app, { appId: 'app', entity: 'item', from: 'gone', fv: 'q=milk' })).toBe('/a/app/new/item');
  expect(relationReturnPath(app, { appId: 'other', entity: 'item' })).toBeUndefined();
  expect(relationReturnPath(app, { appId: 'app', entity: 'unknown' })).toBeUndefined();
  expect(relationReturnPath(app, undefined)).toBeUndefined();
});

it('preserves the captured creation source and calendar day through a Relation detour', () => {
  const app = testApp({ dslVersion: '2', name: 'App', entities: [{ key: 'item', label: 'Item', titleField: 'name', fields: [{ key: 'name', label: 'Name', type: 'text' }] }] });
  const source = JSON.stringify({ view: 'items', block: '/blocks/0', seq: 1, variables: { parent: 'r_aaaaaaaaaaaaaaaa' } });
  const result = relationReturnPath(app, { appId: 'app', entity: 'item', source, day: 'day:2026-11-13' })!;
  expect(new URL(result, 'https://example.test').searchParams.get('source')).toBe(source);
  expect(new URL(result, 'https://example.test').searchParams.get('day')).toBe('day:2026-11-13');
});
