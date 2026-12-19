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
import { extractArticleText, searchArxiv } from './tools.ts';
import type { NewsletterDraft, RawArticle } from './types.ts';

test('assertSafeExternalUrl allows public https/http URLs and blocks SSRF targets', () => {
  assert.equal(assertSafeExternalUrl('https://news.ycombinator.com/item?id=1').hostname, 'news.ycombinator.com');
  assert.throws(() => assertSafeExternalUrl('http://localhost:3000/api'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://127.0.0.1:8080'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://169.254.169.254/latest/meta-data'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://192.168.1.10/admin'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://10.0.0.5/secret'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://100.64.0.1/internal'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://224.0.0.1/multicast'), UnsafeUrlError);
  assert.throws(() => assertSafeExternalUrl('http://[::ffff:127.0.0.1]/secret'), UnsafeUrlError);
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

test('extractArticleText blocks SSRF redirects and extracts clean arXiv abstracts', async () => {
  const redirectMock: typeof fetch = async () =>
    new Response(null, {
      status: 302,
      headers: { location: 'http://127.0.0.1:3000/api/runs' },
    });

  await assert.rejects(
    () => extractArticleText('https://news.example.com/article', redirectMock),
    UnsafeUrlError,
  );

  const arxivMock: typeof fetch = async () =>
    new Response(
      '<html><head><title>Paper Title</title></head><body><blockquote class="abstract">Abstract: Multi-agent coordination benchmark evaluating tool-use reliability across real tasks.</blockquote><p>arXivLabs is a framework that allows collaborators to develop and share new arXiv features directly.</p></body></html>',
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
    );

  const extracted = await extractArticleText('https://arxiv.org/abs/2612.12345', arxivMock);
  assert.equal(extracted.text.includes('Multi-agent coordination benchmark'), true);
  assert.equal(extracted.text.toLowerCase().includes('arxivlabs'), false);
});

test('searchArxiv builds AND-joined keyword queries for higher relevance', async () => {
  let requestedUrl = '';
  const mockFetch: typeof fetch = async (input) => {
    requestedUrl = String(input);
    return new Response('<feed></feed>', {
      status: 200,
      headers: { 'content-type': 'application/xml' },
    });
  };

  await searchArxiv('multi-agent orchestration MCP servers', mockFetch);
  assert.equal(requestedUrl.includes('all:multi+AND+all:agent+AND+all:orchestration+AND+all:mcp'), true);
});

test('searchGoogleNewsRss assigns unique IDs to links sharing the same URL prefix', async () => {
  const { searchGoogleNewsRss } = await import('./tools.ts');
  const rss = `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
    <item><title>First Story - Source A</title><link>https://news.google.com/rss/articles/ARTICLE_ONE</link><source>Source A</source></item>
    <item><title>Second Story - Source B</title><link>https://news.google.com/rss/articles/ARTICLE_TWO</link><source>Source B</source></item>
  </channel></rss>`;
  const mockFetch: typeof fetch = async () =>
    new Response(rss, { status: 200, headers: { 'content-type': 'application/xml' } });
  const items = await searchGoogleNewsRss('ai agents', mockFetch);
  const itemsSecondQuery = await searchGoogleNewsRss('mcp servers', mockFetch);
  assert.equal(items.length, 2);
  assert.notEqual(items[0].id, items[1].id);
  assert.equal(items[0].id, itemsSecondQuery[0].id);
});
