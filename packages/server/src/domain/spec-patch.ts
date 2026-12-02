import { DEFAULT_LIMITS } from '@boglya/app-spec';
import { BoglyaError, validation } from '../errors.ts';

export type SpecPatchOperation =
  | { op: 'add' | 'replace' | 'test'; path: string; value: unknown }
  | { op: 'remove'; path: string };
export type PatchResult = { appliedPaths: string[]; testsPassed: number };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const forbiddenSegments = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_DEPTH = 64;

/** Bound the original patch before cloning, applying it or hashing an idempotent request. */
export function checkSpecPatchInput(input: unknown, maxBytes = DEFAULT_LIMITS.specBytes): asserts input is SpecPatchOperation[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 50) throw validation('An App Spec patch must contain 1 to 50 operations');
  const pending: [unknown, number][] = [[input, 0]];
  while (pending.length) {
    const [v, depth] = pending.pop()!;
    if (typeof v === 'object' && v !== null) {
      if (depth >= MAX_DEPTH) throw validation('The App Spec patch is nested too deeply (at most 64 levels)');
      for (const child of Object.values(v)) pending.push([child, depth + 1]);
    } else if (!(v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) {
      throw validation('App Spec patch values must be JSON data');
    }
  }
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > maxBytes) throw validation(`The App Spec patch must be at most ${maxBytes} bytes`);
  for (const [index, op] of input.entries()) {
    if (!isObject(op) || !Object.hasOwn(op, 'op') || !Object.hasOwn(op, 'path') || typeof op.path !== 'string' ||
        !['add', 'remove', 'replace', 'test'].includes(op.op as string) ||
        (op.op !== 'remove' && !Object.hasOwn(op, 'value')) ||
        Object.keys(op).some((key) => !['op', 'path', ...(op.op === 'remove' ? [] : ['value'])].includes(key))) {
      throw validation(`Invalid App Spec patch operation at index ${index}`);
    }
  }
}

function segments(path: string, invalid: (message: string) => never): string[] {
  if (path === '') return [];
  if (!path.startsWith('/') || /~(?:[^01]|$)/.test(path)) invalid('Invalid JSON Pointer');
  const parts = path.slice(1).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (parts.some((part) => forbiddenSegments.has(part))) invalid('Forbidden JSON Pointer segment');
  return parts;
}

/** Structural JSON equality: object member order is irrelevant, array order is significant. */
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => equal(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]));
}

/** Applies only to a clone of the stored, unexpanded App Spec. The caller validates the final App Spec. */
export function applySpecPatch(stored: unknown, input: unknown, maxBytes = DEFAULT_LIMITS.specBytes): { spec: unknown; patchResult: PatchResult } {
  checkSpecPatchInput(input, maxBytes);
  let spec: unknown = structuredClone(stored);
  const paths = new Set<string>();
  let testsPassed = 0;
  for (const [operationIndex, operation] of input.entries()) {
    const { op, path } = operation;
    const invalid = (message: string): never => { throw validation([{ path, message: `Patch operation ${operationIndex}: ${message}` }]); };
    const parts = segments(path, invalid);
    const test = (actual: unknown) => {
      if (op !== 'test') return;
      if (!equal(actual, operation.value)) throw new BoglyaError('CONFLICT', 'App Spec patch test failed', { operationIndex, path });
      testsPassed++;
    };
    const value = () => structuredClone('value' in operation ? operation.value : undefined);
    if (!parts.length) {
      if (op === 'remove') invalid('The App Spec root cannot be removed');
      if (op === 'test') test(spec);
      else { spec = value(); paths.add(path); }
      continue;
    }
    let parent = spec;
    const member = (container: unknown, key: string, add = false): string | number => {
      if (Array.isArray(container)) {
        if (add && key === '-') return container.length;
        if (!/^(0|[1-9][0-9]*)$/.test(key)) invalid('Array indices must be canonical nonnegative integers');
        const index = Number(key);
        if (!Number.isSafeInteger(index) || index >= container.length + (add ? 1 : 0)) invalid('Array index is out of bounds');
        return index;
      }
      if (!isObject(container)) return invalid('The JSON Pointer parent must be an object or array');
      if (!add && !Object.hasOwn(container, key)) invalid('The JSON Pointer member does not exist');
      return key;
    };
    for (const part of parts.slice(0, -1)) {
      const key = member(parent, part);
      parent = (parent as Record<string | number, unknown>)[key];
    }
    const key = member(parent, parts.at(-1)!, op === 'add');
    const container = parent as Record<string | number, unknown>;
    if (op === 'test') { test(container[key]); continue; }
    if (Array.isArray(parent)) {
      if (op === 'add') parent.splice(key as number, 0, value());
      else if (op === 'remove') parent.splice(key as number, 1);
      else parent[key as number] = value();
    } else if (op === 'remove') delete container[key];
    else container[key] = value();
    // Preserve pointer escaping and resolve an array append to its actual destination.
    paths.add(Array.isArray(parent) && parts.at(-1) === '-' ? `${path.slice(0, -1)}${key}` : path);
  }
  return { spec, patchResult: { appliedPaths: [...paths], testsPassed } };
}
