# Strict Rules for `plan.md`

## Permission Policy: `plan.md` is Read-Only (Checkbox Tick Only)

You do **NOT** have permission to edit, rewrite, reorganize, or modify `plan.md` in any way **except** ticking completed checkboxes.

### ONLY Allowed Action

- Change `- [ ]` to `- [x]` on an existing checklist item **only after** that exact task has been implemented and verified.

### Strictly Forbidden Actions (NO PERMISSION)

- **DO NOT** add new text, tasks, milestones, notes, or files to `plan.md`.
- **DO NOT** delete, shorten, summarize, or collapse any section (e.g., never replace a milestone with `DONE`).
- **DO NOT** reword, reformat, reorder, or fix typos in any existing line of `plan.md`.
- **DO NOT** change headings, statuses, descriptions, file paths, or acceptance criteria.
- **DO NOT** untick `- [x]` checkboxes unless explicitly instructed by the user.
- **DO NOT** tick a `- [ ]` box unless the work is actually complete in the codebase.

### Valid Edit Example

Allowed:

```diff
- - [ ] Create `src/retrieval/` directory structure
+ - [x] Create `src/retrieval/` directory structure
```
