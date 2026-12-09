# Jira & Confluence Management Strategy

> **Jira Site**: `https://babe8901-jira.atlassian.net` | **Project Key**: `QM` (`Queue Manager`)  
> **Confluence Space**: `QM` (`https://babe8901-jira.atlassian.net/wiki/spaces/QM`)

## Hybrid Setup (Jira Cloud + Docs-as-Code + Confluence Sync)

1. **Jira Cloud (`QM`) — System of Record for Execution**
   - Epics (`QM-1`–`QM-5`), Stories (`QM-6`–`QM-17`), Sub-tasks, and active Sprints live on the **`QM board`**.
   - Connect **GitHub for Atlassian** to `queue-privated-limited/queue-manager` so branches, commits (`feat(QM-9): ...`), and PRs link automatically.

2. **Git `docs/` + Confluence `QM` Space — System of Record for Knowledge**
   - All PRDs, Personas, ADRs, DB Schemas, and Playbooks live in `docs/` in Markdown (version-controlled with code).
   - Sync milestone/architecture updates to Confluence `QM` space via `twg` (`twg confluence`) or the Atlassian Remote MCP.
