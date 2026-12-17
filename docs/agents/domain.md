# Domain docs

How the engineering skills should read Queue Manager's domain documentation when exploring the code. This repo is **single-context**: one product, one domain language, across `apps/api`, `apps/mobile`, `packages/shared` and `e2e`.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root.
- **The ADRs in `docs/02-architecture/`**: `ADR-00N-*.md` and `Tech-Stack-ADR.md` (ADR-001). Read the ones that touch the area you're about to work in.
- For product context: `docs/01-product/` (PRD, UX flows); for the schema: `docs/02-architecture/Database-Schema.md`.

If `GLOSSARY.md` doesn't exist yet, **proceed silently**. Don't flag its absence or suggest creating it upfront: `/domain-modeling` creates it lazily, the first time a term is actually resolved.

## File structure

```
/
├── GLOSSARY.md                      ← created lazily
├── docs/02-architecture/
│   ├── Tech-Stack-ADR.md            ← ADR-001
│   ├── ADR-002-Web-Client-Expo-Web.md
│   ├── ...
│   └── ADR-007-Clinic-Review.md
├── apps/{api,mobile}/
├── packages/shared/
└── e2e/
```

A new ADR goes in `docs/02-architecture/` with the next number (`ADR-008-<Title>.md`), in the existing ADRs' format. There is no `docs/adr/` folder.

## Use the glossary's vocabulary

When your output names a domain concept (an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding it:

> _Contradicts ADR-006 (stored visit start), but worth reopening because…_
