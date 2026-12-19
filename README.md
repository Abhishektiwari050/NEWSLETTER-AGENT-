# Newsroom Dispatch Agent

An autonomous AI Newsletter Agent built with **Pure LangGraph** (`@langchain/langgraph`), **Gemini** (`gemini-4-hydrogen` via `@google/genai` Interactions API), **Express**, and **React**.

Given a plain-English editorial goal, a single `run_newsletter_agent(goal, options)` call orchestrates:
1. **Planning** — Formulates targeted search queries, audience framing, and selection criteria.
2. **Multi-Source External Research** — Queries Hacker News Algolia API, Google News RSS, arXiv API, and Gemini Google Search grounding, deduplicates results, and safely extracts article content.
3. **Article Selection** — Selects 5–7 relevant, attributable articles (or honestly reports limited coverage if fewer than 5 reliable articles are found).
4. **Newsletter Writing** — Drafts structured newsletter content (subject, title, intro, 5–7 article summaries with source attribution and verified links, closing).
5. **Self-Review & Refinement** — Substantive quality evaluation across multiple editorial dimensions plus deterministic URL/coverage verification, triggering bounded refinement loops before delivery.
6. **Delivery / Human-in-the-Loop Checkpoint** — Supports both **Fully Autonomous** execution and **Human-in-the-Loop (HITL)** pausing via LangGraph `interrupt()` and `Command({ resume })` for approval or requested revisions, saving final `.html`, `.md`, and `.json` newsletters to `output/newsletters/`.

---

## Prerequisites

- **Node.js** `>= 22`
- **Gemini API Key** configured as `GEMINI_API_KEY` in the runtime environment (or Secrets panel).

---

## Installation & Running

1. Install dependencies:
   ```bash
   npm install
   ```

2. Configure environment variables (see `.env.example`):
   - `GEMINI_API_KEY`: Required for live Gemini `gemini-4-hydrogen` calls.

3. Start the full-stack development server (Express API + Vite frontend on port `3000`):
   ```bash
   npm run dev
   ```

4. Open `http://localhost:3000` in your browser.

5. Build and run in production mode:
   ```bash
   npm run build
   NODE_ENV=production npm start
   ```

---

## Running Tests

Deterministic unit and LangGraph workflow tests (using Node's built-in test runner via `tsx`) verify all 10 required paths—including autonomous execution, HITL pause/revise/approve, provider failures, deduplication, insufficient research, malformed LLM output, self-review refinement, and file delivery:

```bash
npm test
```

---

## Programmatic Usage

```ts
import { run_newsletter_agent, resume_newsletter_agent } from './src/agent/index.ts';

// Mode A: Fully Autonomous
const completedRun = await run_newsletter_agent(
  'Create a weekly newsletter on latest AI agent news and send it to our subscribers.',
  { mode: 'autonomous' },
);

// Mode B: Human-in-the-Loop
const pausedRun = await run_newsletter_agent(
  'Create a weekly newsletter on latest AI agent news and send it to our subscribers.',
  { mode: 'hitl' },
);

// Request changes or approve
const finalRun = await resume_newsletter_agent(pausedRun.threadId, {
  action: 'approve',
});
```

---

## Example Output

An example live-generated newsletter (created via Human-in-the-Loop workflow with real external web research, self-review critique, and human-requested refinement) is included in:

- `examples/example_newsletter.html`
- `examples/example_newsletter.md`

---

## Known Limitations

- **Checkpointer Storage**: LangGraph's `MemorySaver` stores active thread checkpoints in memory; persisted run history is stored on disk in `output/runs.json`. If the server restarts while a run is paused at the HITL checkpoint, approving delivers the persisted draft directly, while requesting an LLM revision requires starting a new run.
- **Google News RSS Redirect Links**: Google News RSS items link through Google News redirect URLs (`news.google.com/rss/articles/...`), which require client-side JS redirects; the scraper intentionally skips full-text scraping on those redirect wrappers and relies on RSS snippets plus direct links from Hacker News, arXiv, and Gemini Search Grounding.
- **Rate Limits & Upstream Availability**: External public feeds (Hacker News, Google News RSS, arXiv) and Gemini API quotas can experience transient rate limits; partial provider errors are captured transparently in `providerErrors` rather than fabricating articles.
