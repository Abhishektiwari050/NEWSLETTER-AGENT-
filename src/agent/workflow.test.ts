import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MemorySaver } from '@langchain/langgraph';
import { resume_newsletter_agent, run_newsletter_agent } from './graph.ts';
import type { NewsletterLLM, StructuredPromptOptions } from './llm.ts';

function buildMockFetch(articlesCount = 6, includeDuplicates = false, failAll = false): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (failAll) {
      throw new Error('Upstream research provider unreachable');
    }

    if (url.includes('hn.algolia.com')) {
      const distinctTitles = [
        'LangGraph Introduces Durable Execution Checkpoints for Long-Running Agents',
        'Model Context Protocol Expands Server Registry and OAuth Support',
        'Open-Weights Reasoning Models Evaluated on Software Engineering Benchmarks',
        'Browser Automation Agents Achieve Higher Reliability with Accessibility Trees',
        'Enterprise Teams Adopt Sandboxed Code Execution for Tool-Calling Workflows',
        'Hierarchical Memory Architectures Reduce Token Cost in Multi-Step Research',
      ];
      const hits = Array.from({ length: articlesCount }, (_, i) => ({
        objectID: `hn-${i + 1}`,
        title: distinctTitles[i % distinctTitles.length],
        url: `https://engineering.example.com/articles/agent-news-${i + 1}`,
        author: 'researcher',
        points: 120 - i * 10,
        created_at: '2026-12-16T10:00:00Z',
      }));
      if (includeDuplicates && hits.length > 0) {
        hits.push({
          ...hits[0],
          objectID: 'hn-dup',
          url: `${hits[0].url}?utm_source=hn`,
          points: 20,
        });
      }
      return new Response(JSON.stringify({ hits }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url.includes('news.google.com/rss')) {
      const itemXml = includeDuplicates
        ? `<item><title>LangGraph Introduces Durable Execution Checkpoints for Long-Running Agents - Example News</title><link>https://mirror.example.com/breakthrough-1</link><pubDate>Wed, 16 Dec 2026 09:00:00 GMT</pubDate><source>Example News</source><description>Duplicate headline coverage</description></item>`
        : '';
      return new Response(`<rss><channel>${itemXml}</channel></rss>`, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    }

    if (url.includes('export.arxiv.org')) {
      return new Response('<feed></feed>', {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      });
    }

    if (url.includes('engineering.example.com')) {
      return new Response(
        '<html><head><title>Article</title></head><body><main><p>Detailed technical analysis of autonomous agent architectures, structured tool invocations, evaluation harnesses, and multi-step planning loops in production systems.</p></main></body></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }

    return new Response('Not found', { status: 404 });
  }) as typeof fetch;
}

class DeterministicTestLLM implements NewsletterLLM {
  public readonly providerName = 'DeterministicTestLLM';
  public critiqueCallCount = 0;
  public forceCritiqueFailFirst = false;
  public failMalformedOnStage: 'plan' | null = null;
  public lastRevisionPrompt = '';

  async generateStructured<T>(options: StructuredPromptOptions): Promise<T> {
    if (this.failMalformedOnStage === 'plan' && options.prompt.includes('Create a focused research plan')) {
      throw new SyntaxError('Malformed JSON output from LLM');
    }

    if (options.prompt.includes('Create a focused research plan')) {
      return {
        topicFocus: 'Autonomous AI Agents & Tool Orchestration',
        targetAudience: 'AI Engineers and Engineering Leaders',
        searchQueries: ['AI agents', 'LangGraph multi-agent'],
        selectionCriteria: ['Technical depth', 'Verifiable primary source'],
        tone: 'Concise, analytical, engineering-first',
        targetArticleCount: 6,
      } as T;
    }

    if (options.prompt.includes('Candidates:')) {
      const marker = 'Candidates:\n';
      const jsonPart = options.prompt.slice(options.prompt.indexOf(marker) + marker.length);
      const candidates = JSON.parse(jsonPart) as Array<{ id: string }>;
      return {
        selected: candidates.slice(0, 6).map((c, idx) => ({
          id: c.id,
          relevanceScore: 9.2 - idx * 0.2,
          selectionReason: 'Directly covers recent production AI agent advances.',
        })),
      } as T;
    }

    if (options.prompt.includes('Verified Articles:') && !options.prompt.includes('Revision Instructions:')) {
      const marker = 'Verified Articles:\n';
      const articles = JSON.parse(
        options.prompt.slice(options.prompt.indexOf(marker) + marker.length),
      ) as Array<{ title: string; sourceName: string; url: string; publishedAt: string }>;

      return {
        subject: 'Agentic Engineering Weekly: Tool Calling & Durable Workflows',
        title: 'Agentic Engineering Weekly',
        subtitle: 'Curated developments in autonomous AI agents',
        introduction:
          'This week brought practical advances in durable multi-agent execution, tool-use reliability, and production evaluation.',
        articles: articles.map((a) => ({
          title: a.title,
          summary: `${a.title} examines how engineering teams structure multi-step agent loops with strict validation and reproducible state transitions.`,
          keyTakeaway: 'Deterministic state machines and verification loops improve agent reliability.',
          sourceName: a.sourceName,
          url: a.url,
          publishedAt: a.publishedAt,
        })),
        limitationNote:
          articles.length < 5
            ? `Only ${articles.length} verified articles met coverage standards this week.`
            : undefined,
        closing: 'Reply with feedback or topics you want covered in next week’s dispatch.',
      } as T;
    }

    if (options.prompt.includes('Programmatic checks found:')) {
      this.critiqueCallCount += 1;
      const shouldFail = this.forceCritiqueFailFirst && this.critiqueCallCount === 1;
      return {
        passed: !shouldFail,
        overallScore: shouldFail ? 6.2 : 8.9,
        dimensions: [
          { name: 'Relevance', score: shouldFail ? 7 : 9, feedback: 'Aligned with subscriber goal.' },
          { name: 'Source Attribution', score: 9, feedback: 'Every link maps to verified research.' },
          { name: 'Summary Completeness', score: shouldFail ? 5.5 : 8.8, feedback: shouldFail ? 'Introduction lacks concrete framing.' : 'Clear and concise summaries.' },
        ],
        issues: shouldFail ? ['Introduction needs sharper framing around production impact.'] : [],
        revisionInstructions: shouldFail
          ? 'Tighten the introduction and highlight concrete engineering takeaways.'
          : 'Ready for delivery.',
      } as T;
    }

    if (options.prompt.includes('Revision Instructions:')) {
      this.lastRevisionPrompt = options.prompt;
      const marker = 'Verified Articles:\n';
      const articles = JSON.parse(
        options.prompt.slice(options.prompt.indexOf(marker) + marker.length),
      ) as Array<{ title: string; sourceName: string; url: string; publishedAt: string }>;

      const hasHumanFeedback = options.prompt.includes('Human editor requested changes:');
      return {
        subject: hasHumanFeedback
          ? 'Agentic Engineering Weekly (Editor Revised Edition)'
          : 'Agentic Engineering Weekly: Refined Production Dispatch',
        title: 'Agentic Engineering Weekly',
        subtitle: 'Refined edition following editorial review',
        introduction: hasHumanFeedback
          ? 'Updated per editorial guidance: this dispatch focuses on developer benchmarks and durable agent orchestration.'
          : 'Refined introduction: engineering teams are standardizing on verifiable multi-step agent loops and structured tool contracts.',
        articles: articles.map((a) => ({
          title: a.title,
          summary: `${a.title} details practical patterns for building reliable autonomous workflows with measurable guardrails.`,
          keyTakeaway: 'Grounded tool integration and self-review loops raise output quality.',
          sourceName: a.sourceName,
          url: a.url,
          publishedAt: a.publishedAt,
        })),
        limitationNote:
          articles.length < 5
            ? `Only ${articles.length} verified articles met coverage standards this week.`
            : undefined,
        closing: 'Thank you for reading this week’s engineering briefing.',
      } as T;
    }

    throw new Error(`Unexpected prompt in DeterministicTestLLM: ${options.prompt.slice(0, 120)}`);
  }
}

test('1 & 9 & 10. Autonomous workflow runs end-to-end, performs self-review refinement, and saves delivered files', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'newsletter-auto-'));
  const llm = new DeterministicTestLLM();
  llm.forceCritiqueFailFirst = true;

  const result = await run_newsletter_agent(
    'Create a weekly newsletter on latest AI agent news and send it to our subscribers.',
    {
      mode: 'autonomous',
      llm,
      checkpointer: new MemorySaver(),
      searchDeps: { fetchImpl: buildMockFetch(6, false), outputDir: tempDir },
    },
  );

  assert.equal(result.status, 'completed');
  assert.equal(result.currentStage, 'completed');
  assert.equal(result.selectedArticles.length, 6);
  assert.equal(result.revisionCount, 1);
  assert.equal(result.critiqueHistory.length, 2);
  assert.equal(result.critiqueHistory[0].passed, false);
  assert.equal(result.critiqueHistory[1].passed, true);
  assert.ok(result.delivery);
  assert.equal(result.delivery.subject, 'Agentic Engineering Weekly: Refined Production Dispatch');

  const htmlStat = await fs.stat(result.delivery.htmlPath);
  const mdStat = await fs.stat(result.delivery.markdownPath);
  assert.ok(htmlStat.size > 200);
  assert.ok(mdStat.size > 100);
});

test('2 & 3 & 4. HITL workflow pauses at checkpoint, applies human revision feedback, and delivers on approval', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'newsletter-hitl-'));
  const llm = new DeterministicTestLLM();
  const checkpointer = new MemorySaver();

  const paused = await run_newsletter_agent(
    'Create a weekly newsletter on latest AI agent news.',
    {
      mode: 'hitl',
      llm,
      checkpointer,
      searchDeps: { fetchImpl: buildMockFetch(5, false), outputDir: tempDir },
    },
  );

  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(paused.currentStage, 'human_approval');
  assert.equal(paused.delivery, undefined);
  assert.ok(paused.draft);

  // Request human modifications
  const afterRevision = await resume_newsletter_agent(
    paused.threadId,
    { action: 'revise', feedback: 'Focus the intro on developer benchmarks.' },
    { llm, checkpointer, searchDeps: { fetchImpl: buildMockFetch(5, false), outputDir: tempDir } },
  );

  assert.equal(afterRevision.status, 'awaiting_approval');
  assert.equal(afterRevision.revisionCount, 1);
  assert.ok(afterRevision.humanFeedbackHistory.includes('Focus the intro on developer benchmarks.'));
  assert.equal(
    afterRevision.draft?.subject,
    'Agentic Engineering Weekly (Editor Revised Edition)',
  );

  // Approve and complete simulated delivery
  const delivered = await resume_newsletter_agent(
    paused.threadId,
    { action: 'approve' },
    { llm, checkpointer, searchDeps: { fetchImpl: buildMockFetch(5, false), outputDir: tempDir } },
  );

  assert.equal(delivered.status, 'completed');
  assert.equal(delivered.currentStage, 'completed');
  assert.ok(delivered.delivery);
  const mdContent = await fs.readFile(delivered.delivery.markdownPath, 'utf8');
  assert.ok(mdContent.includes('developer benchmarks'));
});

test('5 & 7. Research provider failure and insufficient research are reported honestly without fabrication', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'newsletter-insuff-'));
  const llm = new DeterministicTestLLM();

  // Total provider failure -> 0 articles, honest insufficientResearch report
  const failedProvidersRun = await run_newsletter_agent(
    'Weekly AI agent roundup',
    {
      mode: 'autonomous',
      llm,
      checkpointer: new MemorySaver(),
      searchDeps: { fetchImpl: buildMockFetch(6, false, true), outputDir: tempDir },
    },
  );

  assert.equal(failedProvidersRun.status, 'completed');
  assert.ok(failedProvidersRun.providerErrors.length > 0);
  assert.equal(failedProvidersRun.insufficientResearch, true);
  assert.equal(failedProvidersRun.selectedArticles.length, 0);
  assert.ok(failedProvidersRun.draft?.limitationNote);

  // Insufficient research (< 5 articles available)
  const sparseRun = await run_newsletter_agent(
    'Niche AI agent hardware roundup',
    {
      mode: 'autonomous',
      llm,
      checkpointer: new MemorySaver(),
      searchDeps: { fetchImpl: buildMockFetch(2, false, false), outputDir: tempDir },
    },
  );

  assert.equal(sparseRun.insufficientResearch, true);
  assert.equal(sparseRun.selectedArticles.length, 2);
  assert.equal(sparseRun.draft?.articles.length, 2);
  assert.ok(sparseRun.draft?.limitationNote);
});

test('6. Duplicate articles from multiple providers are deduplicated before selection', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'newsletter-dup-'));
  const llm = new DeterministicTestLLM();

  const result = await run_newsletter_agent(
    'Weekly AI agent roundup',
    {
      mode: 'autonomous',
      llm,
      checkpointer: new MemorySaver(),
      searchDeps: { fetchImpl: buildMockFetch(5, true, false), outputDir: tempDir },
    },
  );

  assert.equal(result.status, 'completed');
  assert.ok(result.duplicatesRemoved >= 2);
  assert.equal(result.selectedArticles.length, 5);
});

test('8. Malformed LLM output produces clean failed run status with error message', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'newsletter-malformed-'));
  const llm = new DeterministicTestLLM();
  llm.failMalformedOnStage = 'plan';

  const result = await run_newsletter_agent(
    'Weekly AI agent roundup',
    {
      mode: 'autonomous',
      llm,
      checkpointer: new MemorySaver(),
      searchDeps: { fetchImpl: buildMockFetch(5, false, false), outputDir: tempDir },
    },
  );

  assert.equal(result.status, 'failed');
  assert.equal(result.currentStage, 'failed');
  assert.ok(result.error?.includes('Malformed JSON'));
});
