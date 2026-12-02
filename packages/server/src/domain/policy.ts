// Single place that decides who may do what (PRD 5.2, 5.3, 7.3).
export type Role = 'owner' | 'editor' | 'contributor' | 'viewer';
export type Grant = 'read' | 'read+write' | 'build';
type Person = { personId: string; isBuilder: boolean; isOperator: boolean };
export type Actor = (Person & { via: 'web' }) | (Person & { via: 'agent'; connectionId: string; clientName: string; grant: Grant });
export type Action =
  | 'app.read' | 'settings.write' | 'record.create' | 'record.write' | 'record.purge' | 'spec.change'
  | 'app.share' | 'app.delete' | 'app.create' | 'template.publish';

const viewer: Action[] = ['app.read'];
const contributor: Action[] = [...viewer, 'record.create', 'record.write'];
const editor: Action[] = [...contributor, 'spec.change', 'settings.write'];
const owner: Action[] = [...editor, 'record.purge', 'app.share', 'app.delete', 'template.publish'];
const ROLE_ACTIONS: Record<Role, Action[]> = { viewer, contributor, editor, owner };

const GRANT_ACTIONS: Record<Grant, Action[]> = {
  read: ['app.read'],
  'read+write': ['app.read', 'settings.write', 'record.create', 'record.write'],
  build: ['app.read', 'settings.write', 'record.create', 'record.write', 'spec.change', 'app.create'],
};

export function can(actor: Actor, action: Action, role: Role | null): boolean {
  if (action === 'app.create' && !actor.isBuilder) return false;
  // Unknown grant (e.g. bad data) falls through to no permission.
  if (actor.via === 'agent' && !(Object.hasOwn(GRANT_ACTIONS, actor.grant) && GRANT_ACTIONS[actor.grant].includes(action))) return false;
  if (action === 'app.create') return true;
  return role !== null && Object.hasOwn(ROLE_ACTIONS, role) && ROLE_ACTIONS[role].includes(action);
}

type Rec = { visibility: 'shared' | 'private'; createdBy: string };

export function canSeeRecord(personId: string, role: Role | null, rec: Rec): boolean {
  if (role === null) return false;
  return rec.visibility === 'shared' || rec.createdBy === personId || role === 'owner';
}

export function canEditRecord(actor: Actor, role: Role | null, rec: Rec): boolean {
  if (!can(actor, 'record.write', role)) return false;
  return rec.visibility === 'shared' || rec.createdBy === actor.personId;
}

export function visibleSql(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error(`invalid SQL alias: ${alias}`);
  return `(${alias}.visibility='shared' OR ${alias}.created_by=:me OR :role='owner')`;
}
