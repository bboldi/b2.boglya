/** Shared by the deterministic SQLite helper and the once-per-request search normalization. */
export const foldTitle = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
