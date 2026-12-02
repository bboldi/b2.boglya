# Completing a recurring Record moves its date; it does not create a new Record

When a Record with a Recurrence is completed, the same Record stays open and its date moves to the next Occurrence after today (missed Occurrences are skipped); the completion is kept in Record History. We chose this over creating a new Record per Occurrence, because lists of everyday tasks would fill with completed copies, and it matches how people know recurring tasks from Todoist. An App that needs one Record per completion (habits) keeps modelling completions as child Records, as Recipe 2 does.

**Consequences:** counting completions of a recurring Record reads its History, not its Records; Undo restores the previous date and open state; after the optional end date a completion closes the Record for real.
