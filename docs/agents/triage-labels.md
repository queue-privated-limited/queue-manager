# Triage labels

The skills speak in terms of five canonical triage roles. QM uses the default strings as Jira labels on its issues.

| Label in mattpocock/skills | Label in Jira QM | Meaning |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | The owner needs to evaluate this issue |
| `needs-info` | `needs-info` | Waiting on the reporter for more information |
| `ready-for-agent` | `ready-for-agent` | Fully specified, ready for an agent to build |
| `ready-for-human` | `ready-for-human` | Needs the owner to do it (a credential, a device, a product decision) |
| `wontfix` | `wontfix` | Will not be actioned |

Apply a label with `twg jira workitem update --id QM-<n> --add-labels <label>` and remove it with `--remove-labels`. Jira creates a label the first time it's applied, so none need creating up front. A `wontfix` issue is also closed with a comment saying why.

When a skill mentions a role (for example "apply the AFK-ready triage label"), use the label string from this table.
