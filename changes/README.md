# Changelog fragments

A PR doesn't edit `CHANGELOG.md`. It adds one file here for its Jira issue, so parallel PRs never conflict on the changelog (QM-177).

**Name:** `changes/QM-<id>.md`, the issue's key, for example `changes/QM-177.md`. One file per issue; a later PR for the same issue edits that file.

**Content:** the first line is exactly one section name: `Added`, `Changed`, `Removed`, `Fixed` or `Security`. Then a blank line. Then the entry, in `CHANGELOG.md`'s style: it starts with `- **Title (`QM-<id>`)**: ...`, and every line is a `- ` bullet or indented under one (no headings). Several bullets are fine.

```markdown
Fixed

- **A short title of what changed for the user (`QM-123`)**: what was wrong, what changed, and which docs say more.
```

An issue with changes in two sections uses the section that matters most and says the rest in its entry.

**Check:** `node scripts/collect-changes.mjs --check` validates every fragment; `npm test` runs the same check (`apps/api/src/test/changelogFragments.test.ts`).

**On release:** the "Prepare and release vX.Y.Z" issue's PR runs `node scripts/collect-changes.mjs vX.Y.Z <YYYY-MM-DD>`. It moves `[Unreleased]` and every fragment into the new version's section (sections in Keep a Changelog order, fragments sorted by issue number) and deletes the fragments. It refuses, changing nothing, when a fragment is malformed, the version already exists, or there is nothing to release. A fragment merged after the release PR ran the script isn't collected, so before tagging, `changes/` on the commit to tag must hold only this README.

**Who edits `CHANGELOG.md`:** only that release PR, titled `chore(QM-<id>): prepare release vX.Y.Z ...` (`prepare vX.Y.Z release ...` also passes). The PR Hygiene workflow's `changelog` job fails any other PR that changes it, Dependabot's included (Dependabot changes only manifests and lockfiles, so it never does).
