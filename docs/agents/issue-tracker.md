# Issue tracker: Jira project QM

Work for Queue Manager is tracked in Jira project **QM** on `babe8901-jira.atlassian.net`, not in GitHub Issues. Skills that read or write issues (`to-tickets`, `triage`, `to-spec` and others) use the **`twg` CLI only**. Never use the Atlassian MCP for QM.

## Reading

- One issue: `twg jira workitem get --id QM-<n>` (add `-o json --output-summary none` to read fields such as status, parent, sprint and fix versions).
- A search: `twg jira workitem query --jql 'project = QM AND sprint in openSprints() AND status = "To Do"'`.
- Fetch an issue immediately before editing it, and never reuse an earlier snapshot of its body.

## Creating

- `twg jira workitem create --space QM --type Story|Task|Bug|Epic --summary "..." --description-file <file> --description-format markdown`
- A child of an Epic: add `--parent QM-<epic>`.
- Every new issue goes into the active sprint with the upcoming fix version: `twg jira workitem update --id QM-<n> --sprint <id> --add-fix-versions vX.Y.Z`.
- **Bugs:** every defect is its own Bug under epic **QM-59**, created before its fix starts. Never fold a defect into an unrelated or finished story.
- Descriptions say the problem with evidence, then acceptance criteria as a checklist.

## Status and transitions

| Status | Transition id | When |
| --- | --- | --- |
| To Do | `11` | Planned, not started |
| In Progress | `21` | Before any branch or work starts; at most 4 at once (AGENTS.md §3.1) |
| On Hold | `2` | Only waiting (a blocker, a scheduled job, the owner); comment what it waits for |
| Done | `31` | Merged and verified, with an evidence comment |

`twg jira workitem transition --id QM-<n> --transition-id <id>`. QM Bugs use their own workflow with the same ids, whose Done transition is refused until **Root cause analysis** (`customfield_10044`) is filled. That field takes Atlassian Document Format; a plain string is refused:

```
twg jira workitem update --id QM-<n> --fields-json '{"customfield_10044":{"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"Cause: ... Why it wasn't caught: ... Prevention: ..."}]}]}}'
```

## Links, comments and labels

- Dependencies: `twg jira workitem link workitem --id QM-<blocker> --target-id QM-<blocked> --link-type-id Blocks`.
- Comments: `twg jira workitem comment create --issue-id QM-<n> --body-file <file> --body-format html`, with explicit `<a href>` links (bare URLs and "PR #N" aren't linked).
- Labels: `twg jira workitem update --id QM-<n> --add-labels <label>`; Jira creates a label the first time it's used.

## Branches, commits and PRs

One issue per branch, `<type>/QM-<id>-<slug>`; commits `<type>(QM-<id>): <imperative summary>`. PRs are raised one at a time (AGENTS.md §3.10). Commits, PRs and Jira carry no AI attribution.

Pull requests are not a request surface for triage: external PRs don't enter the triage queue.
