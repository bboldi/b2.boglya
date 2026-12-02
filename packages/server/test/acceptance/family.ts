import type { AppSpec } from '@boglya/app-spec';
import { corpus } from './ten-apps/corpus.ts';

/** Pantry with explicit family privacy, and the same stock shown through several read paths. */
export function familyPantry(): AppSpec {
  const spec = structuredClone(corpus.find(app => app.key === '02-pantry')!.spec);
  spec.settings = [{ key: 'currency', label: 'Currency', type: 'text', suggestions: ['EUR', 'HUF'], default: 'EUR' }];
  const item = spec.entities[0]!;
  item.allowPrivate = true;
  item.fields.push(
    { key: 'price', label: 'Price', type: 'decimal', scale: 2, currency: { var: 'app.currency' } },
    { key: 'cupboard', label: 'Cupboard', type: 'relation', target: 'cupboard' },
    { key: 'uses', label: 'Uses', type: 'rollup', resultType: 'number', expression: { agg: 'count', from: 'use', via: 'item' } },
  );
  item.actions = [{ key: 'use', label: 'Use one', steps: [{ create: 'use', values: { item: { this: '$id' }, name: { field: 'name' } } }] }];
  spec.entities.push(
    { key: 'cupboard', label: 'Cupboard', titleField: 'name', allowPrivate: false, fields: [
      { key: 'name', label: 'Name', type: 'text', required: true },
      { key: 'quantity', label: 'Total quantity', type: 'rollup', resultType: 'number', expression: { agg: 'sum', from: 'item', via: 'cupboard', field: 'quantity' } },
    ] },
    { key: 'use', label: 'Use', titleField: 'name', allowPrivate: false, fields: [
      { key: 'name', label: 'Item', type: 'text', required: true },
      { key: 'item', label: 'Item', type: 'relation', target: 'item', required: true },
    ] },
  );
  spec.views![0] = { key: 'stock', label: 'Stock', blocks: [
    { type: 'list', label: 'Stock items', entity: 'item', sort: [{ field: 'name' }], fields: ['expires', 'price'], trailing: { control: 'counter', field: 'quantity' }, create: true, quickAdd: true },
    { type: 'metric', label: 'Items', entity: 'item', value: { agg: 'count' } },
    { type: 'metric', label: 'Total quantity', entity: 'item', value: { agg: 'sum', field: 'quantity' } },
    { type: 'calendar', label: 'Expiry calendar', entity: 'item', dateField: 'expires', fields: ['quantity'] },
    { type: 'list', label: 'Cupboards', entity: 'cupboard', fields: ['quantity'] },
    { type: 'metric', label: 'Uses', entity: 'use', value: { agg: 'count' } },
    // Rollup filters (slice 5): each reader's own visible stock decides which cupboards are full.
    { type: 'list', label: 'Full cupboards', entity: 'cupboard', filter: { field: 'quantity', op: 'gte', value: 10 }, fields: ['quantity'] },
    { type: 'metric', label: 'Full cupboard count', entity: 'cupboard', filter: { field: 'quantity', op: 'gte', value: 10 }, value: { agg: 'count' } },
  ] };
  return spec;
}
