# App Setting values are data, not part of the App Spec

An App Setting is declared in the App Spec (key, type, label, suggestions or options, default, required), but its current value is stored as App data with its own history, not in the App Spec. Changing "pocket money per point" is something a family does, not a change to the App's structure: it must not create an App Spec Version, must survive restoring an older App Spec Version, must not travel into a Template made from the App (which carries only the declared defaults), and must update live on every device. The cost is a second store with history and a dedicated write path for Agents (`app_settings_update`); App export includes the values.

## Considered Options

- Values inside the App Spec: one place, already versioned, but every change is a Spec Version, Spec restore silently reverts family decisions, and Templates leak one family's values (a treasurer who is not a member of the receiving Circle).
