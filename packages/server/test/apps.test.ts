import { afterEach, describe, expect, it, vi } from 'vitest';
import { toOutput } from '@boglya/app-spec';
import { log } from '../src/log.ts';
import { slugify } from '../src/domain/slug.ts';
import { appHooks, describeApp, listApps, listVersions, restoreVersion, setMember } from '../src/domain/apps.ts';
import { updateSettings } from '../src/domain/circle.ts';
import type { Actor } from '../src/domain/policy.ts';
import { create as createApp, update as updateSpec } from './fixtures.ts';
import { testDb } from './helpers.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const actorOf = (personId: string, o: Partial<Actor> = {}): Actor => ({ via: 'web', personId, isOperator: false, isBuilder: true, ...o }) as Actor;
async function world() {
  const db = await testDb();
  const mk = (id: string, op: number | null) =>
    db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isOperator, isBuilder) VALUES (?,?,?,1,?,?,?,1)').run(id, id, `${id}@x.io`, NOW, NOW, op);
  mk('op', 1); mk('pat', null); mk('eve', null);
  return { db, op: actorOf('op', { isOperator: true }), pat: actorOf('pat'), eve: actorOf('eve') };
}
const spec = (nType: any = { type: 'number' }, extra: any[] = []) => ({
  dslVersion: '2', name: 'Tasks',
  entities: [{ key: 'task', label: 'Task', titleField: 'title', fields: [{ key: 'title', label: 'Title', type: 'text' }, { key: 'n', label: 'N', ...nType }, ...extra] }],
  views: [{ key: 'all', label: 'All', blocks: [{ type: 'list', entity: 'task', create: true }] }],
});
const fieldId = (d: any, key: string) => d.spec.entities[0].fields.find((f: any) => f.key === key).id;
const addRec = (db: any, appId: string, entityId: string, by: string, vis: string, data: object) =>
  db.prepare('INSERT INTO record (id, app_id, entity_id, visibility, created_by, created_at, updated_at, data) VALUES (?,?,?,?,?,?,?,?)')
    .run(`r_${Math.random().toString(36).slice(2, 18).padEnd(16, '0')}`, appId, entityId, vis, by, NOW, NOW, JSON.stringify(data));
const rows = (db: any, appId: string) => db.prepare('SELECT created_by, data FROM record WHERE app_id = ? ORDER BY rowid').all(appId).map((r: any) => ({ by: r.created_by, ...JSON.parse(r.data) }));

const hooks0 = { ...appHooks };
afterEach(() => { Object.assign(appHooks, hooks0); vi.restoreAllMocks(); });

describe('apps', () => {
  it('stores the phone navigation default, reports Spec changes, and restores an omitted default', async () => {
    const { db, pat } = await world();
    const app = createApp(db, pat, spec());
    const before = describeApp(db, pat, app.appId);
    expect(before.spec.navigation).toBeUndefined();
    const changed = updateSpec(db, pat, app.appId, 1, { ...before.spec, navigation: 'tabs' });
    expect(changed.summary.metadata).toEqual(['navigation']);
    const after = describeApp(db, pat, app.appId, { expand: true });
    expect(after.spec.navigation).toBe('tabs'); expect(after.expanded?.spec.navigation).toBe('tabs');
    restoreVersion(db, pat, app.appId, 1, 2);
    expect(describeApp(db, pat, app.appId).spec.navigation).toBeUndefined();
  });

  it('slugifies Hungarian names uniquely', () => {
    const taken = new Set<string>();
    const mk = (n: string) => { const s = slugify(n, (x) => taken.has(x)); taken.add(s); return s; };
    expect(mk('Árvíztűrő tükörfúrógép')).toBe('arvizturo-tukorfurogep');
    expect(mk('Árvíztűrő tükörfúrógép')).toBe('arvizturo-tukorfurogep-2');
    expect(mk('Árvíztűrő tükörfúrógép')).toBe('arvizturo-tukorfurogep-3');
    expect(mk('!!!')).toBe('app');
    expect(mk('x'.repeat(60)).length).toBe(40);
  });

  it('non-builder cannot create; quota and timezone enforced', async () => {
    const { db, op, pat } = await world();
    expect(() => createApp(db, { ...pat, isBuilder: false }, spec())).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    expect(() => createApp(db, pat, { ...spec(), timezone: 'Mars/Base' })).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    updateSettings(db, op, { appQuotaPerBuilder: 1 });
    const r = createApp(db, pat, { ...spec(), timezone: 'Europe/Budapest' });
    expect(r).toMatchObject({ seq: 1, slug: 'tasks' });
    expect(() => createApp(db, pat, spec())).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    const d = describeApp(db, pat, r.appId);
    expect(d).toMatchObject({ role: 'owner', seq: 1, members: [{ personId: 'pat', role: 'owner' }] });
    expect(d.spec.timezone).toBe('Europe/Budapest');
    expect(db.prepare('SELECT count(*) AS n FROM app_element WHERE app_id = ?').get(r.appId)).toMatchObject({ n: 4 });
    expect(listApps(db, pat)).toEqual([{ appId: r.appId, slug: 'tasks', name: 'Tasks', description: '', role: 'owner' }]);
  });
  it('lists App icon and accent when set, omits them when absent, and keeps unknown icon names', async () => {
    const { db, pat } = await world();
    createApp(db, pat, { ...spec(), name: 'Cart', icon: 'shopping-cart', accentColor: 'teal' });
    createApp(db, pat, { ...spec(), name: 'Odd', icon: 'not-a-platform-icon' });
    createApp(db, pat, spec());
    const apps = listApps(db, pat);
    expect(apps.find((a) => a.name === 'Cart')).toMatchObject({ icon: 'shopping-cart', accentColor: 'teal' });
    expect(apps.find((a) => a.name === 'Odd')).toMatchObject({ icon: 'not-a-platform-icon' });
    expect(apps.find((a) => a.name === 'Odd')).not.toHaveProperty('accentColor');
    const plain = apps.find((a) => a.name === 'Tasks')!;
    expect(plain).not.toHaveProperty('icon'); expect(plain).not.toHaveProperty('accentColor');
  });

  it('stale base gives CONFLICT', async () => {
    const { db, pat } = await world();
    const { appId } = createApp(db, pat, spec());
    updateSpec(db, pat, appId, 1, { ...spec(), description: 'two' });
    try { updateSpec(db, pat, appId, 1, spec()); expect.unreachable(); }
    catch (e: any) { expect(e.code).toBe('CONFLICT'); expect(e.details).toMatchObject({ currentVersion: 2 }); }
  });

  it('invisible app is NOT_FOUND', async () => {
    const { db, pat, eve } = await world();
    const { appId } = createApp(db, pat, spec());
    for (const id of [appId, 'a_doesnotexist0000']) {
      expect(() => describeApp(db, eve, id)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(() => updateSpec(db, eve, id, 1, spec())).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(() => listVersions(db, eve, id)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(() => restoreVersion(db, eve, id, 1, 1)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(() => setMember(db, eve, id, 'eve', 'owner')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    }
    db.prepare('UPDATE app SET deleted_at = ? WHERE id = ?').run(NOW, appId);
    expect(() => describeApp(db, pat, appId)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('viewer cannot change spec', async () => {
    const { db, pat, eve } = await world();
    const { appId } = createApp(db, pat, spec());
    setMember(db, pat, appId, 'eve', 'viewer');
    expect(() => updateSpec(db, eve, appId, 1, spec())).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  });

  it('type change round trip', async () => {
    const { db, pat } = await world();
    const { appId } = createApp(db, pat, spec());
    const v1 = describeApp(db, pat, appId);
    const entityId = v1.spec.entities[0]!.id;
    addRec(db, appId, entityId, 'pat', 'shared', { [fieldId(v1, 'n')]: 5 });
    const r2 = updateSpec(db, pat, appId, 1, spec({ type: 'text' }));
    expect(r2.unconverted).toEqual([]);
    const v2 = describeApp(db, pat, appId);
    const [oldId, textId] = [fieldId(v1, 'n'), fieldId(v2, 'n')];
    expect(textId).not.toBe(oldId);
    expect(rows(db, appId)[0]).toMatchObject({ [oldId]: 5, [textId]: '5' });
    db.prepare("UPDATE record SET data = json_set(data, '$.\"' || ? || '\"', 'a few')").run(textId);
    const r3 = restoreVersion(db, pat, appId, 1, 2);
    expect(r3.seq).toBe(3);
    expect(describeApp(db, pat, appId).spec).toEqual(v1.spec);
    expect(rows(db, appId)[0]).toMatchObject({ [oldId]: 5, [textId]: 'a few' });
    expect(() => restoreVersion(db, pat, appId, 2, 2)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    restoreVersion(db, pat, appId, 2, 3);
    expect(describeApp(db, pat, appId).spec).toEqual(v2.spec);
    expect(rows(db, appId)[0]).toMatchObject({ [oldId]: 5, [textId]: 'a few' });
    expect(listVersions(db, pat, appId).map((v) => [v.seq, v.actorName, v.via])).toEqual([[4, 'pat', null], [3, 'pat', null], [2, 'pat', null], [1, 'pat', null]]);
  });

  it("editor type change does not reveal others' private values", async () => {
    const { db, pat, eve } = await world();
    const { appId } = createApp(db, pat, spec());
    setMember(db, pat, appId, 'eve', 'editor');
    const v1 = describeApp(db, pat, appId);
    const [e, n] = [v1.spec.entities[0]!.id, fieldId(v1, 'n')];
    addRec(db, appId, e, 'pat', 'private', { [n]: 111 });
    addRec(db, appId, e, 'pat', 'shared', { [n]: 7 });
    addRec(db, appId, e, 'eve', 'private', { [n]: 9 });
    const toBool = spec({ type: 'boolean' });
    const r = updateSpec(db, eve, appId, 1, toBool);
    expect(r.unconverted.map((u) => u.value).sort()).toEqual([7, 9]);
    expect(JSON.stringify(r)).not.toContain('111');
    // text -> number fails for non-numeric text: the Owner sees every failure, the Editor only his own and shared ones
    const r2 = updateSpec(db, pat, appId, 2, spec({ type: 'text' }));
    const t = fieldId(describeApp(db, pat, appId), 'n');
    for (const [by, vis, v] of [['pat', 'private', 'abc'], ['pat', 'shared', 'def'], ['eve', 'private', 'ghi']]) addRec(db, appId, e, by!, vis!, { [t]: v });
    const r3 = updateSpec(db, eve, appId, 3, spec({ type: 'number' }));
    expect(r3.unconverted.map((u) => u.value).sort()).toEqual(['def', 'ghi']);
    restoreVersion(db, pat, appId, 3, 4); // back to the text version, same data
    const r5 = updateSpec(db, pat, appId, 5, spec({ type: 'number' }));
    expect(r5.unconverted.map((u) => u.value).sort()).toEqual(['abc', 'def', 'ghi']);
  });

  it('decimal scale change pads, reports lossy', async () => {
    const { db, pat } = await world();
    const { appId } = createApp(db, pat, spec({ type: 'decimal', scale: 2 }));
    const v1 = describeApp(db, pat, appId);
    const [e, d] = [v1.spec.entities[0]!.id, fieldId(v1, 'n')];
    addRec(db, appId, e, 'pat', 'shared', { [d]: '1.50' });
    updateSpec(db, pat, appId, 1, spec({ type: 'decimal', scale: 3 }));
    expect(rows(db, appId)[0]![d]).toBe('1.500');
    addRec(db, appId, e, 'pat', 'shared', { [d]: '2.125' });
    const r = updateSpec(db, pat, appId, 2, spec({ type: 'decimal', scale: 2 }));
    expect(rows(db, appId).map((x: any) => x[d])).toEqual(['1.50', '2.125']);
    expect(r.unconverted).toMatchObject([{ field: 'n', value: '2.125' }]);
  });

  it('last owner cannot leave or demote', async () => {
    const { db, pat, eve } = await world();
    const { appId } = createApp(db, pat, spec());
    const seen: string[] = [];
    appHooks.onAccessChanged = (a, p) => { seen.push(`${a}:${p}`); };
    expect(() => setMember(db, pat, appId, 'pat', 'editor')).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    expect(() => setMember(db, pat, appId, 'pat', null)).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    setMember(db, pat, appId, 'eve', 'owner');
    setMember(db, pat, appId, 'pat', null);
    expect(seen).toEqual([`${appId}:eve`, `${appId}:pat`]);
    expect(() => describeApp(db, pat, appId)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => setMember(db, { ...eve, via: 'agent', connectionId: 'c', clientName: 'x', grant: 'build' } as Actor, appId, 'pat', 'viewer')).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  });

  it('listVersions needs spec.change', async () => {
    const { db, pat, eve } = await world();
    const { appId } = createApp(db, pat, spec());
    for (const r of ['viewer', 'contributor'] as const) {
      setMember(db, pat, appId, 'eve', r);
      expect(() => listVersions(db, eve, appId)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    }
    setMember(db, pat, appId, 'eve', 'editor');
    expect(listVersions(db, eve, appId)).toHaveLength(1);
  });

  it('onSpecChanged runs after commit, never on CONFLICT, and a throwing hook does not fail the call', async () => {
    const { db, pat } = await world();
    const calls: string[] = [];
    appHooks.onSpecChanged = (id) => { calls.push(id); };
    const { appId } = createApp(db, pat, spec());
    expect(calls).toEqual([appId]);
    expect(() => updateSpec(db, pat, appId, 9, spec())).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => restoreVersion(db, pat, appId, 1, 9)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(calls).toHaveLength(1);
    updateSpec(db, pat, appId, 1, { ...spec(), description: 'x' });
    expect(calls).toHaveLength(2);
    const err = vi.spyOn(log, 'error').mockImplementation(() => {});
    appHooks.onSpecChanged = () => { throw new Error('boom'); };
    expect(restoreVersion(db, pat, appId, 1, 2).seq).toBe(3);
    expect(err).toHaveBeenCalled();
  });

  it('restore of a missing version is NOT_FOUND', async () => {
    const { db, pat } = await world();
    const { appId } = createApp(db, pat, spec());
    expect(() => restoreVersion(db, pat, appId, 7, 1)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('setMember validates role and fires only on change', async () => {
    const { db, pat } = await world();
    const { appId } = createApp(db, pat, spec());
    expect(() => setMember(db, pat, appId, 'eve', 'boss' as any)).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    const seen: string[] = [];
    appHooks.onAccessChanged = (_a, p) => { seen.push(p); };
    setMember(db, pat, appId, 'eve', null); // not a member
    expect(seen).toEqual([]);
    setMember(db, pat, appId, 'eve', 'viewer');
    expect(seen).toEqual(['eve']);
  });

  it('restoring before a decimal scale change shows values at the Field scale', async () => {
    const { db, pat } = await world();
    const { appId } = createApp(db, pat, spec({ type: 'decimal', scale: 2 }));
    const v1 = describeApp(db, pat, appId);
    addRec(db, appId, v1.spec.entities[0]!.id, 'pat', 'shared', { [fieldId(v1, 'n')]: '1.50' });
    updateSpec(db, pat, appId, 1, spec({ type: 'decimal', scale: 3 }));
    restoreVersion(db, pat, appId, 1, 2);
    const f = describeApp(db, pat, appId).spec.entities[0]!.fields[1]!;
    expect(toOutput(f, rows(db, appId)[0]![f.id])).toBe('1.50');
  });
});
