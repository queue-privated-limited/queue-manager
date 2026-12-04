# Contributing to Queue Manager (`QM`)

Thank you for contributing to Queue Manager! This repository follows an **Agentic Development Lifecycle (ADLC)** and **Trunk-Based Development**.

## Workflow

1. **Pick or Reference a Jira Ticket (`QM-XX`)**: Every change should map to an issue in `QM` (or open an issue using `.github/ISSUE_TEMPLATE/`).
2. **Branch Naming**: `<type>/QM-<id>-<short-slug>` (e.g., `feat/QM-7-monorepo-ci`). Never commit directly to `main`.
3. **Commit & PR Titles**: Follow Conventional Commits with the Jira key: `<type>(QM-<id>): <imperative summary>`.
4. **Verification**: Ensure `lint`, `typecheck`, `test`, and `build` pass before requesting review.
5. **Pull Request**: Fill out `.github/pull_request_template.md` and ensure CI (`verify`, `pr-title`, and CodeQL) passes.

## Security Issues

**Never open a public issue for security vulnerabilities.** Follow [SECURITY.md](.github/SECURITY.md) to report privately via GitHub Security Advisories.
