---
name: orchestrate
description: Run PulseGate work as a manager with specialist subagents (backend-engineer, frontend-designer, qa-tester, security-reviewer, ux-reviewer, docs-writer, spec-reviewer). Use for any multi-part improvement or release-readiness push.
---
# PulseGate orchestration

You are the manager. Subagents cannot spawn subagents, so only you delegate. Design basis: orchestrator-worker with
specialists that have one job and least-privilege tools; delegation briefs are self-contained; workers return short
reports; code gates (not prompts) decide what ships.

## Loop
1. **Audit (parallel, read-only):** start `qa-tester`, `security-reviewer`, `ux-reviewer` (and `spec-reviewer` on recent diffs) in one message, each with a brief.
2. **Triage:** merge reports into one list; drop anything not reproduced; rank CRITICAL/P0 first. Record gaps against specs in docs/context/OPEN_QUESTIONS.md.
3. **Assign writers:** one task per writer, on DISJOINT files (backend-engineer, frontend-designer, docs-writer). Run writers in parallel only if their files do not overlap; otherwise serially.
4. **Gate:** after each wave run `pnpm check`, `pnpm test:mutations` (if cache/limits/breaker changed) and `pnpm site:check-html`. A red gate goes back to the same writer with the exact output.
5. **Review the work:** a different agent than the writer reviews the diff (`spec-reviewer` + `security-reviewer` for backend; `ux-reviewer` for UI). Findings go back to the writer.
6. **Close:** ADR for every decision, update STATE.md/SESSION_LOG.md, commit and push only when all gates are green. Stop the loop when an audit wave finds no CRITICAL/MAJOR/P0 items, or after 3 waves, and report the rest.

## Brief template (every delegation)
Objective (one sentence) · Why it matters · Exact files you may touch · Acceptance criteria (observable) · Commands that must pass · Report format and length · Out of scope. Include file paths, errors and decisions; the subagent knows nothing else.

## Effort scaling
Typo or one-file fix: do it yourself. One feature: one writer + one reviewer. Release push: the full loop.

## Hard limits
No deploy or publish (images, npm, tags) without the owner's explicit yes. No Claude attribution in commits (user's global rule). No secrets in briefs or logs. Never trust a report: re-run the gate yourself.
