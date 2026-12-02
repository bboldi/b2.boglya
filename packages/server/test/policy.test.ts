import { describe, expect, it } from 'vitest';
import { can, canEditRecord, canSeeRecord, visibleSql, type Action, type Actor, type Grant, type Role } from '../src/domain/policy.js';

const base = { personId: 'p1', isBuilder: true, isOperator: false };
const web: Actor = { ...base, via: 'web' };
const agent = (grant: Grant, isBuilder = true): Actor => ({ ...base, isBuilder, via: 'agent', connectionId: 'c1', clientName: 'x', grant });
const modes: [string, Actor][] = [['web', web], ['agent read', agent('read')], ['agent read+write', agent('read+write')], ['agent build', agent('build')]];

// Expected matrix, literal. Each cell is [web, agent read, agent read+write, agent build].
const N = [0, 0, 0, 0], ALL = [1, 1, 1, 1], W = [1, 0, 1, 1], B = [1, 0, 0, 1], WEB = [1, 0, 0, 0];
const roles: Role[] = ['viewer', 'contributor', 'editor', 'owner'];
const matrix: Record<Exclude<Action, 'app.create'>, number[][]> = {
  //                    viewer contributor editor owner
  'app.read':         [ALL, ALL, ALL, ALL],
  'settings.write':   [N, N, W, W],
  'record.create':    [N, W, W, W],
  'record.write':     [N, W, W, W],
  'record.purge':     [N, N, N, WEB],
  'spec.change':      [N, N, B, B],
  'app.share':        [N, N, N, WEB],
  'app.delete':       [N, N, N, WEB],
  'template.publish': [N, N, N, WEB],
};

describe('can', () => {
  for (const [action, cols] of Object.entries(matrix) as [Action, number[][]][])
    for (const [ri, role] of roles.entries())
      it(`${action} as ${role}`, () => {
        expect(modes.map(([, a]) => can(a, action, role))).toEqual(cols[ri]!.map(Boolean));
      });

  it('role null gets nothing except app.create (builder)', () => {
    for (const action of Object.keys(matrix) as Action[])
      for (const [, a] of modes) expect(can(a, action, null)).toBe(false);
    expect(modes.map(([, a]) => can(a, 'app.create', null))).toEqual([true, false, false, true]);
  });

  it('app.create requires isBuilder, also for agent build', () => {
    expect(can({ ...web, isBuilder: false }, 'app.create', null)).toBe(false);
    expect(can(agent('build', false), 'app.create', null)).toBe(false);
  });
});

describe('records', () => {
  const priv = { visibility: 'private', createdBy: 'p1' } as const;
  const shared = { visibility: 'shared', createdBy: 'p2' } as const;

  it('canSeeRecord', () => {
    expect(canSeeRecord('p1', null, shared)).toBe(false);
    expect(canSeeRecord('p1', null, priv)).toBe(false);
    expect(canSeeRecord('p1', 'viewer', shared)).toBe(true);
    expect(canSeeRecord('p1', 'viewer', priv)).toBe(true);
    expect(canSeeRecord('p9', 'editor', priv)).toBe(false);
    expect(canSeeRecord('p9', 'owner', priv)).toBe(true);
  });

  it("owner sees but cannot edit others' private", () => {
    const o = { ...web, personId: 'p9' };
    expect(canSeeRecord('p9', 'owner', priv)).toBe(true);
    expect(canEditRecord(o, 'owner', priv)).toBe(false);
  });

  it('creator edits own private only with a write role and write grant', () => {
    expect(canEditRecord(web, 'contributor', priv)).toBe(true);
    expect(canEditRecord(web, 'owner', priv)).toBe(true);
    expect(canEditRecord(web, 'viewer', priv)).toBe(false);
    expect(canEditRecord(web, null, priv)).toBe(false);
    expect(canEditRecord(agent('read'), 'owner', priv)).toBe(false);
    expect(canEditRecord(agent('read+write'), 'editor', priv)).toBe(true);
  });

  it('shared follows record.write', () => {
    expect(canEditRecord(web, 'contributor', shared)).toBe(true);
    expect(canEditRecord(web, 'viewer', shared)).toBe(false);
    expect(canEditRecord(agent('read'), 'owner', shared)).toBe(false);
  });
});

describe('visibleSql', () => {
  it('builds the predicate', () => {
    expect(visibleSql('r')).toBe("(r.visibility='shared' OR r.created_by=:me OR :role='owner')");
  });
  it('rejects unsafe aliases', () => {
    for (const bad of ['', 'R', '1a', 'a b', "a;--", 'a.b', "a'"]) expect(() => visibleSql(bad)).toThrow();
  });
});

describe('prototype keys from bad data', () => {
  it('unknown grant or role never throws and grants nothing', () => {
    for (const g of ['constructor', '__proto__', 'toString'])
      expect(can(agent(g as Grant), 'app.read', 'owner')).toBe(false);
    for (const r of ['constructor', '__proto__', 'hasOwnProperty'])
      expect(can(web, 'app.read', r as Role)).toBe(false);
  });
});
