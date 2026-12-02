import type { DataBlock } from '@boglya/app-spec/types';
import type { BlockOut } from './model';
import type { StoredView } from '../runtime';
import { blocksOf, isData } from './model';

export type CreateSource = { view: string; block: string; seq: number; variables: BlockOut['variables'] };
export type CreateContext = { values: Record<string, unknown>; relations: { field: string; id: string; title: string }[]; missing: string[]; writable: boolean };
export function primaryCreate(view: StoredView) {
  const sites = blocksOf(view).filter(({ block }) => isData(block) && block.create);
  return (sites.find(({ block }) => isData(block) && typeof block.create === 'object' && block.create.primary)
    ?? sites.find(({ block }) => isData(block) && (typeof block.create !== 'object' || block.create.primary !== false)))?.path;
}
export const createLabel = (block: DataBlock) => typeof block.create === 'object' ? block.create.label : undefined;
export const contextKey = (source?: CreateSource) => source ? JSON.stringify(source) : '';
