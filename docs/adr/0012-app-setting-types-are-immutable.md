# App Setting types are immutable in place

An App Setting keeps its type for the life of its ID. A whole App Spec or JSON Patch that matches an existing App Setting by ID or Key must keep that type. To use a different type, declare a distinct App Setting with a new Key, update references, and set its value separately. The old value remains stored by ID even if its declaration is removed.

[ADR 0009](0009-app-setting-values-are-data.md) stores values separately from App Spec Versions. Previously, a type change reused the same ID and reset its stored value. Restoring an older App Spec Version made that value read empty because the declaration and the stored value had different types. The previous value survived only in App Setting history.

Restore compares App Settings by ID. It rejects a type change for an active ID and rejects reactivating an inactive ID with a different stored type. These cases can occur in Apps with versions saved before this decision. A rejected update or restore creates no App Spec Version, changes no values or history, and emits no live event. Restoring compatible versions keeps the latest value for each ID, including values for declarations absent from the restored App Spec.

## Considered Options

- Reset the value on a type change and recover it from history. This leaves an incompatible value after an ordinary App Spec restore.
- Allocate a new ID automatically when a type changes. A distinct App Setting makes the new value and the references that use it explicit.
