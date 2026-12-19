# Architecture Documentation

## System Overview

The Newsletter Agent is structured as a modular full-stack TypeScript application:

- **Agent Core (`src/agent/`)**:
  - `graph.ts`: Pure LangGraph `StateGraph` (`Annotation.Root`) with `MemorySaver` checkpointer and native `interrupt()` / `Command({ resume })` HITL orchestration. Exposes `run_newsletter_agent(goal, options)` and `resume_newsletter_agent(threadId, decision, options)`.
  - `tools.ts`: Four LangChain tools (`@langchain/core/tools`):
    1. `web_search_news`: Parallel live search across Hacker News Algolia, Google News RSS, arXiv API, and Gemini Google Search grounding.
    2. `deduplicate_and_rank_articles`: Canonical URL normalization + Jaccard title similarity deduplication and multi-factor ranking.
    3. `fetch_article_content`: SSRF-protected HTML fetcher and `cheerio` text extractor to ground summaries in real page content.
    4. `deliver_newsletter_file`: Renders HTML & Markdown newsletters and writes `.html`, `.md`, and `.json` artifacts safely inside `output/newsletters/`.
  - `llm.ts`: `NewsletterLLM` interface and `GeminiInteractionLLM` implementation using `@google/genai` `ai.interactions.create` (`gemini-4-hydrogen`) with JSON schema enforcement and exponential backoff retries.
  - `utils.ts` & `render.ts`: Pure, unit-tested logic for URL safety (`assertSafeExternalUrl`), XSS escaping, Markdown/HTML rendering, JSON repair/validation, and path traversal confinement.

## LangGraph Workflow Topology

```text
START
  │
  ▼
plan_research
  │
  ▼
run_research (web_search_news -> deduplicate_and_rank_articles -> fetch_article_content)
  │
  ▼
select_articles (5-7 attributable articles, or honest insufficientResearch flag)
  │
  ▼
write_newsletter (strict URL & source grounding)
  │
  ▼
self_review ──[!passed && revisionCount < maxRevisions]──▶ refine_newsletter ──┐
  │                                                                             │
  │ [passed || revisionCount >= maxRevisions]                                   │
  ├────(mode === 'hitl')────▶ human_approval (LangGraph interrupt)              │
  │                             ├──[action === 'revise']────────────────────────┘
  │                             └──[action === 'approve']──▶ deliver_newsletter ─▶ END
  │
  └────(mode === 'autonomous')─────────────────────────────▶ deliver_newsletter ─▶ END
```

## Full-Stack Server & Frontend

- `server.ts`: Express server on port `3000` mounting Vite middleware in development and serving `dist/` in production. Exposes REST endpoints (`/api/runs`, `/api/runs/:runId/resume`, `/api/runs/:runId/download/:format`) and live Server-Sent Events (`/api/runs/:runId/stream`), persisting run history to `output/runs.json`.
- `src/App.tsx` & `src/components/`: React + Tailwind CSS editorial workspace displaying goal entry, mode toggle, live LangGraph pipeline progress, HITL approval/feedback controls, sandboxed HTML iframe preview, Markdown/HTML source views, research attribution table, self-review critique scorecard, and execution trace.
