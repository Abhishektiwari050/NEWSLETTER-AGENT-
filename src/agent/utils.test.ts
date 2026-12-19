import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  MalformedLLMOutputError,
  UnsafeUrlError,
  assertSafeExternalUrl,
  canonicalizeUrl,
  deduplicateAndRankArticles,
  escapeHtml,
  parseJsonSafely,
  renderNewsletterHtml,
  renderNewsletterMarkdown,
  resolveSafeOutputPath,
  sanitizeHref,
} from './utils.ts';
import type { NewsletterDraft, RawArticle } from './types.ts';

test('assertSafeExternalUrl allows public https/http URLs and blocks SSRF targets', () => {
  assert.equal(assertSafeExternalUrl('https://news.ycombinator.com/item?id=1').hostname, 'news.ycombinator.com');
  assert.throws(() => assertSafeExternalUrl('http://localhost:3000/api'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://127.0.0.1:8080'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://169.254.169.254/latest/meta-data'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://192.168.1.10/admin'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://10.0.0.5/secret'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('file:///etc/passwd'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('javascript:alert(1)'), UnsafeUrlError);
});

test('canonicalizeUrl strips tracking query params and trailing slashes', () => {
  const a = canonicalizeUrl('https://Example.com/post/ai-agents/?utm_source=hn&utm_medium=web');
  const b = canonicalizeUrl('https://example.com/post/ai-agents');
  assert.equal(a, b);
});

test('deduplicateAndRankArticles removes canonical URL and near-duplicate title stories', () => {
  const input: RawArticle[] = [
    {
      id: '1',
      title: 'LangGraph Introduces Durable Execution for Multi-Agent Workflows',
      url: 'https://blog.example.com/langgraph-durable?utm_source=rss',
      sourceName: 'Example Blog',
      sourceProvider: 'google_news',
      snippet: 'Short snippet',
      scoreHint: 20,
    },
    {
      id: '2',
      title: 'LangGraph Introduces Durable Execution for Multi-Agent Workflows',
      url: 'https://blog.example.com/langgraph-durable',
      sourceName: 'Hacker News',
      sourceProvider: 'hackernews',
      snippet: 'Much longer enriched snippet describing durable execution checkpoints and human-in-the-loop interrupts.',
      scoreHint: 90,
    },
    {
      id: '3',
      title: 'LangGraph Launches Durable Execution in Multi-Agent Workflows',
      url: 'https://syndicated.other.com/langgraph-durable',
      sourceName: 'Other News',
      sourceProvider: 'google_news',
      snippet: 'Syndicated copy',
      scoreHint: 10,
    },
    {
      id: '4',
      title: 'Open-Weights Tool-Use Benchmark Evaluates Coding Agents',
      url: 'https://arxiv.org/abs/2612.00123',
      sourceName: 'arXiv',
      sourceProvider: 'arxiv',
      snippet: 'Empirical evaluation of tool calling across 12 agent benchmarks.',
      scoreHint: 50,
    },
  ];

  const { articles, duplicatesRemoved } = deduplicateAndRankArticles(input, ['LangGraph agents']);
  assert.equal(articles.length, 2);
  assert.equal(duplicatesRemoved, 2);
  assert.equal(articles[0].id, '2');
});

test('parseJsonSafely handles fenced JSON and throws MalformedLLMOutputError on garbage', () => {
  const parsed = parseJsonSafely<{ ok: boolean }>('```json\n{"ok": true}\n```');
  assert.equal(parsed.ok, true);

  const extracted = parseJsonSafely<{ count: number }>('Here is the JSON:\n{"count": 5}\nThanks!');
  assert.equal(extracted.count, 5);

  assert.throws(() => parseJsonSafely('not valid json at all'), MalformedLLMOutputError);
  assert.throws(() => parseJsonSafely('   '), MalformedLLMOutputError);
});

test('renderNewsletterHtml and renderNewsletterMarkdown sanitize XSS and unsafe links', () => {
  const draft: NewsletterDraft = {
    subject: 'AI Agents Weekly <script>alert(1)</script>',
    title: 'Agent Engineering Dispatch',
    introduction: 'Weekly engineering summary covering agent frameworks.',
    articles: [
      {
        title: 'Safe Title <img src=x onerror=alert(1)>',
        summary: 'Detailed summary of the release.',
        keyTakeaway: 'Deterministic checkpoints prevent lost state.',
        sourceName: 'Example Source',
        url: 'javascript:alert(1)',
        publishedAt: '2026-12-16',
      },
    ],
    closing: 'See you next week.',
    generatedAt: '2026-12-17T00:00:00.000Z',
  };

  const html = renderNewsletterHtml(draft);
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('javascript:alert(1)'), false);
  assert.equal(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);

  const md = renderNewsletterMarkdown(draft);
  assert.equal(md.includes('javascript:alert(1)'), false);
  assert.equal(md.includes('[Read original article](#)'), true);
  assert.equal(sanitizeHref('https://openai.com/news'), 'https://openai.com/news');
  assert.equal(escapeHtml('a & b'), 'a &amp; b');
});

test('resolveSafeOutputPath blocks directory traversal', () => {
  const base = path.resolve(process.cwd(), 'output', 'newsletters');
  const safe = resolveSafeOutputPath(base, 'newsletter-123.html');
  assert.equal(safe.startsWith(base + path.sep), true);
  // Path basename neutralization prevents traversal outside base
  const neutralized = resolveSafeOutputPath(base, '../../etc/passwd');
  assert.equal(neutralized.startsWith(base + path.sep), true);
  assert.equal(path.basename(neutralized), 'passwd');
});
