import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIMITS } from '@boglya/app-spec';
import { applySpecPatch, checkSpecPatchInput } from '../src/domain/spec-patch.ts';
import { appHooks, describeApp, listVersions, patchSpec, setMember } from '../src/domain/apps.ts';
import { createRecords, getRecord } from '../src/domain/records.ts';
import { updateSettings } from '../src/domain/circle.ts';
import type { Database } from '../src/db/open.ts';
import { actorOf, briefFor, create } from './fixtures.ts';
import { testDb } from './helpers.ts';

const invalid = expect.objectContaining({ code: 'VALIDATION_ERROR' });

describe('App Spec JSON Patch', () => {
  it('decodes escaped and empty members, shifts arrays, appends and reports distinct destinations in order', () => {
    const stored = { 'a/b': { '~key': 1, '': true }, items: ['a', 'b'] };
    const patch = [
      { op: 'test', path: '/a~1b/~0key', value: 1 },
      { op: 'replace', path: '/a~1b/', value: false },
      { op: 'add', path: '/items/1', value: 'inserted' },
      { op: 'remove', path: '/items/0' },
      { op: 'add', path: '/items/-', value: 'last' },
      { op: 'replace', path: '/items/1', value: 'b' },
      { op: 'add', path: '/a~1b/new', value: null },
    ];
    expect(applySpecPatch(stored, patch)).toEqual({
      spec: { 'a/b': { '~key': 1, '': false, new: null }, items: ['inserted', 'b', 'last'] },
      patchResult: { appliedPaths: ['/a~1b/', '/items/1', '/items/0', '/items/2', '/a~1b/new'], testsPassed: 1 },
    });
    expect(stored).toEqual({ 'a/b': { '~key': 1, '': true }, items: ['a', 'b'] });
    expect(patch[2]!.value).toBe('inserted');
    expect(applySpecPatch({ '~1': 2 }, [{ op: 'test', path: '/~01', value: 2 }]).patchResult.testsPassed).toBe(1);
  });

  it('supports root add, replace and test, with unordered objects and ordered arrays', () => {
    expect(applySpecPatch({ a: 1, b: [2, 3] }, [
      { op: 'test', path: '', value: { b: [2, 3], a: 1 } },
      { op: 'add', path: '', value: [1] },
      { op: 'replace', path: '', value: null },
      { op: 'test', path: '', value: null },
    ])).toEqual({ spec: null, patchResult: { appliedPaths: [''], testsPassed: 2 } });
    expect(() => applySpecPatch([1, 2], [{ op: 'test', path: '', value: [2, 1] }])).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => applySpecPatch({}, [{ op: 'remove', path: '' }])).toThrow(invalid);
    expect(applySpecPatch([], [{ op: 'add', path: '/0', value: false }]).spec).toEqual([false]);
    expect(applySpecPatch({ a: 1 }, [{ op: 'add', path: '/a', value: 2 }]).spec).toEqual({ a: 2 });
  });

  it('reports a failed test by zero-based index and pointer without any compared values', () => {
    try {
      applySpecPatch({ secret: 'actual secret' }, [
        { op: 'add', path: '/first', value: true },
        { op: 'test', path: '/secret', value: 'expected secret' },
      ]);
      expect.unreachable();
    } catch (err) {
      expect(err).toMatchObject({ code: 'CONFLICT', details: { operationIndex: 1, path: '/secret' } });
      expect(JSON.stringify(err)).not.toMatch(/actual secret|expected secret/);
    }
  });

  it.each(['not/a/pointer', '#/a', '/~', '/~2', '/a~1~', '/missing/x', '/scalar/x', '/toString',
    '/__proto__/polluted', '/a/__proto__', '/constructor', '/a/prototype', '/a/constructor/x',
    '/items/-', '/items/01', '/items/+0', '/items/-1', '/items/1.0', '/items/1e0', '/items/2', '/items/9007199254740992', '/items/length', '/items/0/x'])('rejects invalid or unsafe pointer %s', (path) => {
    expect(() => applySpecPatch({ a: {}, scalar: 3, items: [false, true] }, [{ op: 'test', path, value: null }])).toThrow(invalid);
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false);
  });

  it('requires existing own members and parents and canonical bounded array insertion positions', () => {
    for (const op of ['remove', 'replace', 'test']) {
      for (const path of ['/absent', '/a/toString']) {
        expect(() => applySpecPatch({ a: {} }, [{ op, path, ...(op === 'remove' ? {} : { value: 1 }) }])).toThrow(invalid);
      }
    }
    for (const path of ['/absent/child', '/items/3', '/items/01', '/items/-/x']) {
      expect(() => applySpecPatch({ items: [0] }, [{ op: 'add', path, value: 1 }])).toThrow(invalid);
    }
    expect(() => applySpecPatch({}, [{ op: 'test', path: '/absent', value: null }])).toThrow(invalid);
  });

  it.each([null, {}, [], Array.from({ length: 51 }, () => ({ op: 'test', path: '', value: {} })),
    [{ op: 'copy', path: '/a', from: '/b' }], [{ op: 'add', path: '/a' }], [{ op: 'remove', path: '/a', value: 1 }],
    [{ op: 'test', path: 1, value: 1 }], [{ op: 'test', path: '', value: undefined }], [{ op: 'test', path: '', value: NaN }],
  ].map((patch) => [patch]))('rejects malformed patch %#', (patch) => {
    expect(() => applySpecPatch({}, patch)).toThrow(invalid);
  });

  it('bounds bytes and depth before operations, including cyclic direct service inputs', () => {
    const patch = [{ op: 'add', path: '/a', value: 'ő'.repeat(50) }];
    const bytes = Buffer.byteLength(JSON.stringify(patch));
    expect(() => checkSpecPatchInput(patch, bytes)).not.toThrow();
    expect(() => checkSpecPatchInput(patch, bytes - 1)).toThrow(invalid);
    let deep: unknown = {};
    for (let i = 0; i < 64; i++) deep = { nested: deep };
    expect(() => applySpecPatch({}, [{ op: 'add', path: '/a', value: deep }])).toThrow(invalid);
    const cyclic: unknown[] = []; cyclic.push(cyclic);
    expect(() => checkSpecPatchInput(cyclic)).toThrow(invalid);
    expect(() => applySpecPatch({}, [{ op: 'add', path: '/a', value: 'a'.repeat(DEFAULT_LIMITS.specBytes) }])).toThrow(invalid);
    expect(applySpecPatch({}, Array.from({ length: 50 }, () => ({ op: 'test', path: '', value: {} }))).patchResult.testsPassed).toBe(50);
  });
});

const databases: Database[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const db of databases.splice(0)) db.close(); });
async function world(views = true) {
  const db = await testDb(); databases.push(db);
  for (const id of ['owner', 'editor', 'viewer', 'stranger']) db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isBuilder) VALUES (?,?,?,1,?,?,1)')
    .run(id, id, `${id}@x.io`, '2026-01-01', '2026-01-01');
  const owner = actorOf('owner'), editor = actorOf('editor');
  const spec = { dslVersion: '2', name: 'Tasks', entities: [{ key: 'task', label: 'Task', allowPrivate: false, titleField: 'title', fields: [
    { key: 'title', label: 'Title', type: 'text' }, { key: 'n', label: 'N', type: 'number' },
  ] }], ...(views ? { views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'task', create: true }] }] } : {}) };
  const { appId } = create(db, owner, spec);
  setMember(db, owner, appId, 'editor', 'editor'); setMember(db, owner, appId, 'viewer', 'viewer');
  return { db, appId, owner, editor, spec, read: () => describeApp(db, owner, appId) };
}

describe('patching App Spec Versions in the shared service', () => {
  it('uses the unexpanded Spec and keeps element identities, roles, original input and summaries', async () => {
    const w = await world(false), before = w.read();
    const hooks = vi.spyOn(appHooks, 'onSpecChanged');
    const patch = [{ op: 'replace', path: '/entities/0/label', value: 'Work' }];
    const out = patchSpec(w.db, w.editor, w.appId, 1, patch);
    expect(out).toMatchObject({ seq: 2, summary: { added: [], removed: [], renamed: [], typeChanged: [] }, unconverted: [], patchResult: { appliedPaths: ['/entities/0/label'], testsPassed: 0 } });
    const after = w.read();
    expect(after.spec).not.toHaveProperty('views');
    expect(after.spec.entities[0]).toEqual({ ...before.spec.entities[0], label: 'Work' });
    expect(after.members).toEqual(before.members);
    expect(after.brief).toEqual(before.brief);
    expect(before.spec.entities[0]!.label).toBe('Task');
    expect(hooks).toHaveBeenCalledTimes(1);
    expect(() => patchSpec(w.db, w.owner, w.appId, 2, [{ op: 'replace', path: '/views/0/label', value: 'Work' }])).toThrow(invalid);
    expect(w.read().seq).toBe(2);
    expect(patch).toEqual([{ op: 'replace', path: '/entities/0/label', value: 'Work' }]);
  });

  it('rolls back later operation failures, semantic/Brief failures and stale sequences', async () => {
    const w = await world(), before = w.read(), hooks = vi.spyOn(appHooks, 'onSpecChanged');
    for (const last of [
      { op: 'remove', path: '/missing' },
      { op: 'test', path: '/name', value: 'Tasks' },
      { op: 'replace', path: '/entities/0/titleField', value: 'missing' },
      { op: 'remove', path: '/views/0/blocks/0/create' },
    ]) {
      expect(() => patchSpec(w.db, w.owner, w.appId, 1, [{ op: 'replace', path: '/name', value: 'Changed' }, last])).toThrow();
      expect(w.read()).toEqual(before);
      expect(listVersions(w.db, w.owner, w.appId)).toHaveLength(1);
    }
    expect(hooks).not.toHaveBeenCalled();
    patchSpec(w.db, w.owner, w.appId, 1, [{ op: 'test', path: '', value: before.spec }]);
    expect(listVersions(w.db, w.owner, w.appId)).toHaveLength(2);
    expect(w.read().spec).toEqual(before.spec);
    expect(() => patchSpec(w.db, w.owner, w.appId, 1, [{ op: 'test', path: '/name', value: 'wrong' }])).toThrow(expect.objectContaining({ code: 'CONFLICT', details: { currentVersion: 2 } }));
  });

  it('checks permissions before sequence, operations or test details', async () => {
    const w = await world();
    for (const appId of [w.appId, 'a_forged']) expect(() => patchSpec(w.db, actorOf('stranger'), appId, 99, [{ op: 'test', path: '/name', value: 'secret' }]))
      .toThrow(expect.objectContaining({ code: 'NOT_FOUND', details: undefined }));
    expect(() => patchSpec(w.db, actorOf('viewer'), w.appId, 99, [])).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    expect(() => patchSpec(w.db, { ...w.editor, via: 'agent', connectionId: 'c_test', clientName: 'Test', grant: 'read+write' }, w.appId, 1, []))
      .toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  });

  it('runs existing type conversions and preserves unchanged IDs, with normal unconverted diagnostics', async () => {
    const w = await world(), before = w.read();
    const [record] = createRecords(w.db, w.owner, w.appId, 'task', [{ values: { title: 'One', n: 12 } }]);
    const out = patchSpec(w.db, w.owner, w.appId, 1, [{ op: 'replace', path: '/entities/0/fields/1/type', value: 'text' }]);
    expect(out.summary.typeChanged).toHaveLength(1); expect(out.unconverted).toEqual([]);
    const after = w.read();
    expect(after.spec.entities[0]!.id).toBe(before.spec.entities[0]!.id);
    expect(after.spec.entities[0]!.fields[0]!.id).toBe(before.spec.entities[0]!.fields[0]!.id);
    expect(after.spec.entities[0]!.fields[1]!.id).not.toBe(before.spec.entities[0]!.fields[1]!.id);
    expect(getRecord(w.db, w.owner, w.appId, record!.id).values.n).toBe('12');
    const failed = patchSpec(w.db, w.owner, w.appId, 2, [{ op: 'replace', path: '/entities/0/fields/1/type', value: 'boolean' }]);
    expect(failed.unconverted).toEqual([{ recordId: record!.id, field: 'n', value: '12' }]);
  });

  it('allows replacement Briefs and root Spec updates and keeps final deployment limits', async () => {
    const w = await world(), next = structuredClone(w.spec);
    next.views![0]!.label = 'Work';
    const brief = briefFor(next);
    expect(patchSpec(w.db, w.owner, w.appId, 1, [{ op: 'replace', path: '', value: next }], { brief })).toMatchObject({ seq: 2, patchResult: { appliedPaths: [''] } });
    expect(w.read().brief).toEqual(brief);
    updateSettings(w.db, actorOf('owner', { isOperator: true }), { limits: { specBytes: 200 } });
    expect(() => patchSpec(w.db, w.owner, w.appId, 2, [{ op: 'test', path: '/name', value: 'Tasks' }])).toThrow(invalid);
    expect(() => patchSpec(w.db, w.owner, w.appId, 2, [{ op: 'add', path: '/description', value: 'a'.repeat(200) }])).toThrow(invalid);
    expect(w.read().seq).toBe(2);
  });
});
