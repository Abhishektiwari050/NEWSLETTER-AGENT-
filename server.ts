import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import {
  createNewsletterTools,
  resolveSafeOutputPath,
  resume_newsletter_agent,
  run_newsletter_agent,
  type AgentRunRecord,
  type ExecutionMode,
  type HumanDecision,
} from './src/agent/index.ts';

const PORT = 3000;
const MAX_CONCURRENT_RUNS = 3;
const RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,32}$/;
const OUTPUT_ROOT = path.resolve(process.cwd(), 'output');
const RUNS_FILE = path.resolve(OUTPUT_ROOT, 'runs.json');
const NEWSLETTERS_DIR = path.resolve(OUTPUT_ROOT, 'newsletters');

const CreateRunSchema = z.object({
  goal: z.string().trim().min(5, 'Please enter a newsletter goal of at least 5 characters.').max(600),
  mode: z.enum(['autonomous', 'hitl']).default('autonomous'),
});

const ResumeRunSchema = z.object({
  action: z.enum(['approve', 'revise']),
  feedback: z.string().trim().max(1000).optional(),
});

const runsStore = new Map<string, AgentRunRecord>();
const sseSubscribers = new Map<string, Set<Response>>();
let writeQueue = Promise.resolve();

async function loadPersistedRuns(): Promise<void> {
  try {
    await fs.mkdir(NEWSLETTERS_DIR, { recursive: true });
    const raw = await fs.readFile(RUNS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as AgentRunRecord[];
    if (Array.isArray(parsed)) {
      let mutated = false;
      for (const item of parsed) {
        if (item?.runId) {
          if (item.status === 'running') {
            item.status = 'failed';
            item.currentStage = 'failed';
            item.error = item.error ?? 'Execution interrupted by server restart.';
            mutated = true;
          }
          runsStore.set(item.runId, item);
        }
      }
      if (mutated) {
        persistRunsSoon();
      }
    }
  } catch {
    // No persisted runs yet
  }
}

function persistRunsSoon(): void {
  writeQueue = writeQueue
    .then(async () => {
      await fs.mkdir(OUTPUT_ROOT, { recursive: true });
      const ordered = Array.from(runsStore.values())
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, 40);
      const tmpFile = `${RUNS_FILE}.tmp`;
      await fs.writeFile(tmpFile, JSON.stringify(ordered, null, 2), 'utf8');
      await fs.rename(tmpFile, RUNS_FILE);
    })
    .catch((err) => {
      console.error('Failed to persist runs:', err);
    });
}

function activeRunningCount(): number {
  let count = 0;
  for (const run of runsStore.values()) {
    if (run.status === 'running') count += 1;
  }
  return count;
}

function updateAndBroadcastRun(record: AgentRunRecord): void {
  runsStore.set(record.runId, record);
  persistRunsSoon();

  const listeners = sseSubscribers.get(record.runId);
  if (listeners && listeners.size > 0) {
    const payload = `data: ${JSON.stringify(record)}\n\n`;
    for (const res of listeners) {
      res.write(payload);
    }
  }
}

async function startServer() {
  await loadPersistedRuns();

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      activeRuns: activeRunningCount(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/runs', (_req, res) => {
    const runs = Array.from(runsStore.values()).sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
    );
    res.json({ runs });
  });

  app.get('/api/runs/:runId', (req, res) => {
    const run = runsStore.get(req.params.runId);
    if (!run) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }
    res.json({ run });
  });

  app.get('/api/runs/:runId/stream', (req, res) => {
    const runId = req.params.runId;
    const run = runsStore.get(runId);
    if (!run) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let listeners = sseSubscribers.get(runId);
    if (!listeners) {
      listeners = new Set();
      sseSubscribers.set(runId, listeners);
    }
    listeners.add(res);

    res.write(`data: ${JSON.stringify(run)}\n\n`);

    req.on('close', () => {
      listeners?.delete(res);
      if (listeners && listeners.size === 0) {
        sseSubscribers.delete(runId);
      }
    });
  });

  app.post('/api/runs', (req: Request, res: Response) => {
    if (activeRunningCount() >= MAX_CONCURRENT_RUNS) {
      res.status(429).json({
        error: `Maximum of ${MAX_CONCURRENT_RUNS} concurrent newsletter runs reached. Please wait for one to finish.`,
      });
      return;
    }

    const parsed = CreateRunSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid request payload.',
      });
      return;
    }

    const { goal, mode } = parsed.data;
    const runId = crypto.randomUUID().slice(0, 8);
    const threadId = `thread-${runId}`;
    const now = new Date().toISOString();

    const initialRecord: AgentRunRecord = {
      runId,
      threadId,
      goal,
      mode: mode as ExecutionMode,
      status: 'running',
      currentStage: 'planning',
      rawArticles: [],
      selectedArticles: [],
      duplicatesRemoved: 0,
      providerErrors: [],
      insufficientResearch: false,
      critiqueHistory: [],
      revisionCount: 0,
      humanFeedbackHistory: [],
      trace: [
        {
          id: crypto.randomUUID(),
          timestamp: now,
          stage: 'planning',
          message: `Queued newsletter run in ${mode === 'hitl' ? 'Human-in-the-Loop' : 'Fully Autonomous'} mode.`,
          status: 'info',
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    updateAndBroadcastRun(initialRecord);
    res.status(202).json({ run: initialRecord });

    // Execute LangGraph workflow asynchronously and stream updates via SSE
    void run_newsletter_agent(goal, {
      mode: mode as ExecutionMode,
      runId,
      threadId,
      searchDeps: { outputDir: NEWSLETTERS_DIR },
      onProgress: (snapshot) => {
        updateAndBroadcastRun(snapshot);
      },
    })
      .then((finalRecord) => {
        updateAndBroadcastRun(finalRecord);
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        const current = runsStore.get(runId) ?? initialRecord;
        updateAndBroadcastRun({
          ...current,
          status: 'failed',
          currentStage: 'failed',
          error: message,
          updatedAt: new Date().toISOString(),
          trace: [
            ...current.trace,
            {
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              stage: 'failed',
              message: `Agent error: ${message}`,
              status: 'error',
            },
          ],
        });
      });
  });

  app.post('/api/runs/:runId/resume', async (req: Request, res: Response) => {
    const runId = req.params.runId;
    const existing = runsStore.get(runId);
    if (!existing) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }
    if (existing.status !== 'awaiting_approval') {
      res.status(409).json({ error: 'Run is not currently awaiting human approval.' });
      return;
    }

    const parsed = ResumeRunSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid decision payload.',
      });
      return;
    }

    const decision: HumanDecision = {
      action: parsed.data.action,
      feedback: parsed.data.feedback,
    };

    if (decision.action === 'revise' && !decision.feedback?.trim()) {
      res.status(400).json({ error: 'Please provide specific change instructions when requesting revisions.' });
      return;
    }

    const runningSnapshot: AgentRunRecord = {
      ...existing,
      status: 'running',
      currentStage: decision.action === 'approve' ? 'delivery' : 'refinement',
      updatedAt: new Date().toISOString(),
    };
    updateAndBroadcastRun(runningSnapshot);
    res.status(202).json({ run: runningSnapshot });

    try {
      const updated = await resume_newsletter_agent(existing.threadId, decision, {
        createdAt: existing.createdAt,
        searchDeps: { outputDir: NEWSLETTERS_DIR },
        onProgress: (snapshot) => {
          updateAndBroadcastRun(snapshot);
        },
      });
      updateAndBroadcastRun(updated);
    } catch (err) {
      // Fallback if server restarted and in-memory LangGraph checkpoint is no longer resident
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('No checkpointed workflow found') && decision.action === 'approve' && existing.draft) {
        const tools = createNewsletterTools({ outputDir: NEWSLETTERS_DIR });
        const deliveryRaw = await tools.deliverNewsletterFileTool.invoke({
          runId: existing.runId,
          draft: existing.draft,
          recipientSummary: 'Simulated send to subscribers (Human-Approved)',
        });
        const delivery = JSON.parse(String(deliveryRaw));
        updateAndBroadcastRun({
          ...existing,
          status: 'completed',
          currentStage: 'completed',
          delivery,
          updatedAt: new Date().toISOString(),
          trace: [
            ...existing.trace,
            {
              id: crypto.randomUUID(),
              timestamp: new Date().toISOString(),
              stage: 'delivery',
              message: `Human approved newsletter "${delivery.subject}" and simulated delivery completed.`,
              toolName: 'deliver_newsletter_file',
              status: 'success',
            },
          ],
        });
        return;
      }

      const latest = runsStore.get(runId) ?? existing;
      updateAndBroadcastRun({
        ...latest,
        status: 'failed',
        currentStage: 'failed',
        error: message,
        updatedAt: new Date().toISOString(),
        trace: [
          ...latest.trace,
          {
            id: crypto.randomUUID(),
            timestamp: new Date().toISOString(),
            stage: 'failed',
            message: `Failed to resume run: ${message}`,
            status: 'error',
          },
        ],
      });
    }
  });

  app.delete('/api/runs/:runId', async (req: Request, res: Response) => {
    const runId = req.params.runId;
    if (!RUN_ID_PATTERN.test(runId)) {
      res.status(400).json({ error: 'Invalid run ID.' });
      return;
    }
    const existing = runsStore.get(runId);
    if (!existing) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }
    if (existing.status === 'running') {
      res.status(409).json({ error: 'Cannot delete a dispatch while it is actively executing.' });
      return;
    }

    runsStore.delete(runId);
    const listeners = sseSubscribers.get(runId);
    if (listeners) {
      for (const listener of listeners) {
        listener.end();
      }
      sseSubscribers.delete(runId);
    }
    persistRunsSoon();

    // Clean up saved artifact files safely within NEWSLETTERS_DIR
    const baseName = `newsletter-${runId}`;
    await Promise.all(
      ['html', 'md', 'json'].map(async (ext) => {
        try {
          const target = resolveSafeOutputPath(NEWSLETTERS_DIR, `${baseName}.${ext}`);
          await fs.unlink(target);
        } catch {
          // File may not exist for failed/draft runs
        }
      }),
    );

    res.json({ ok: true, deletedRunId: runId });
  });

  app.get('/api/runs/:runId/download/:format', async (req, res) => {
    const runId = req.params.runId;
    if (!RUN_ID_PATTERN.test(runId)) {
      res.status(400).json({ error: 'Invalid run ID.' });
      return;
    }
    const run = runsStore.get(runId);
    if (!run || !run.delivery) {
      res.status(404).json({ error: 'Delivered newsletter not found for this run.' });
      return;
    }

    const format = req.params.format;
    if (format === 'html') {
      let content = run.delivery.htmlContent;
      if (!content) {
        try {
          const htmlPath = resolveSafeOutputPath(NEWSLETTERS_DIR, `newsletter-${run.runId}.html`);
          content = await fs.readFile(htmlPath, 'utf8');
        } catch {
          res.status(404).json({ error: 'Newsletter HTML artifact not found on disk.' });
          return;
        }
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="newsletter-${run.runId}.html"`,
      );
      res.send(content);
      return;
    }

    if (format === 'md') {
      let content = run.delivery.markdownContent;
      if (!content) {
        try {
          const mdPath = resolveSafeOutputPath(NEWSLETTERS_DIR, `newsletter-${run.runId}.md`);
          content = await fs.readFile(mdPath, 'utf8');
        } catch {
          res.status(404).json({ error: 'Newsletter Markdown artifact not found on disk.' });
          return;
        }
      }
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="newsletter-${run.runId}.md"`,
      );
      res.send(content);
      return;
    }

    res.status(400).json({ error: 'Format must be html or md.' });
  });

  // Always return structured JSON 404 for unknown API paths
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Newsroom Dispatch server running at http://localhost:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => {
      void writeQueue.finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

void startServer();
