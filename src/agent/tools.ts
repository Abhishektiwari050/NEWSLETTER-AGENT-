import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import {
  assertSafeExternalUrl,
  deduplicateAndRankArticles,
  renderNewsletterHtml,
  renderNewsletterMarkdown,
  resolveSafeOutputPath,
  tokenizeTitle,
} from './utils.ts';
import type { NewsletterLLM } from './llm.ts';
import type { DeliveryArtifact, NewsletterDraft, RawArticle } from './types.ts';

export interface SearchProvidersDeps {
  fetchImpl?: typeof fetch;
  llm?: NewsletterLLM;
  outputDir?: string;
}

const DEFAULT_TIMEOUT_MS = 7000;
const MAX_HTML_BYTES = 250_000;
const MAX_FEED_BYTES = 1_500_000;
const MAX_REDIRECTS = 3;

async function readBodyWithLimit(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    const remaining = maxBytes - total;
    if (remaining <= 0) {
      await reader.cancel().catch(() => {});
      break;
    }
    if (value.byteLength > remaining) {
      chunks.push(value.subarray(0, remaining));
      total += remaining;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

async function fetchTextWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = MAX_FEED_BYTES,
): Promise<{ status: number; ok: boolean; contentType: string; text: string; finalUrl: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let currentUrl = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const safe = assertSafeExternalUrl(currentUrl);
      const res = await fetchImpl(safe.toString(), {
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': 'NewsroomDispatchAgent/1.0 (+https://example.org)',
          Accept: 'application/json, application/xml, text/xml, text/html;q=0.9',
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) {
          throw new Error(`Too many or empty redirects fetching ${safe.hostname}`);
        }
        const resolved = new URL(location, safe.toString()).toString();
        assertSafeExternalUrl(resolved);
        currentUrl = resolved;
        continue;
      }

      const contentType = res.headers.get('content-type') ?? '';
      const text = await readBodyWithLimit(res, maxBytes);
      return { status: res.status, ok: res.ok, contentType, text, finalUrl: safe.toString() };
    }
    throw new Error('Exceeded redirect limit');
  } finally {
    clearTimeout(timer);
  }
}

export async function searchHackerNews(query: string, fetchImpl: typeof fetch): Promise<RawArticle[]> {
  const fortyFiveDaysAgoSec = Math.floor((Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000);
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&numericFilters=created_at_i>${fortyFiveDaysAgoSec}&hitsPerPage=12`;
  const res = await fetchTextWithTimeout(fetchImpl, url);
  if (!res.ok) {
    throw new Error(`Hacker News search failed with HTTP ${res.status}`);
  }
  const data = JSON.parse(res.text) as {
    hits?: Array<{
      objectID?: string;
      title?: string;
      url?: string | null;
      story_text?: string | null;
      author?: string;
      points?: number;
      created_at?: string;
    }>;
  };

  const results: RawArticle[] = [];
  for (const hit of data.hits ?? []) {
    const title = hit.title?.trim();
    const targetUrl = hit.url?.trim() || (hit.objectID ? `https://news.ycombinator.com/item?id=${hit.objectID}` : '');
    if (!title || !targetUrl) continue;
    try {
      assertSafeExternalUrl(targetUrl);
    } catch {
      continue;
    }

    let sourceName = 'Hacker News';
    try {
      sourceName = new URL(targetUrl).hostname.replace(/^www\./, '');
    } catch {
      // keep fallback
    }

    const snippet = hit.story_text
      ? hit.story_text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 360)
      : `Community discussion on ${sourceName} (${hit.points ?? 0} points): ${title}`;

    results.push({
      id: `hn-${hit.objectID ?? Math.random().toString(36).slice(2, 10)}`,
      title,
      url: targetUrl,
      sourceName,
      sourceProvider: 'hackernews',
      publishedAt: hit.created_at ? hit.created_at.slice(0, 10) : undefined,
      snippet,
      author: hit.author,
      scoreHint: hit.points ?? 10,
    });
  }
  return results;
}

export async function searchGoogleNewsRss(query: string, fetchImpl: typeof fetch): Promise<RawArticle[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const res = await fetchTextWithTimeout(fetchImpl, url);
  if (!res.ok) {
    throw new Error(`Google News RSS failed with HTTP ${res.status}`);
  }
  const xml = res.text;
  const $ = cheerio.load(xml, { xmlMode: true });
  const results: RawArticle[] = [];

  $('item').each((idx, el) => {
    if (idx >= 10) return;
    const rawTitle = $(el).find('title').first().text().trim();
    const link = $(el).find('link').first().text().trim();
    const pubDate = $(el).find('pubDate').first().text().trim();
    const sourceText = $(el).find('source').first().text().trim();
    const rawDesc = $(el).find('description').first().text().trim();

    if (!rawTitle || !link) return;
    try {
      assertSafeExternalUrl(link);
    } catch {
      return;
    }

    const cleanTitle = sourceText && rawTitle.endsWith(` - ${sourceText}`)
      ? rawTitle.slice(0, -(` - ${sourceText}`).length).trim()
      : rawTitle;
    const plainSnippet = cheerio.load(rawDesc).text().replace(/\s+/g, ' ').trim();
    const parsedDate = pubDate ? new Date(pubDate) : null;
    const publishedAt =
      parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString().slice(0, 10) : undefined;

    results.push({
      id: `gn-${crypto.createHash('sha256').update(link).digest('hex').slice(0, 12)}`,
      title: cleanTitle,
      url: link,
      sourceName: sourceText || 'Google News',
      sourceProvider: 'google_news',
      publishedAt,
      snippet: plainSnippet || cleanTitle,
      scoreHint: 25,
    });
  });

  return results;
}

export async function searchArxiv(query: string, fetchImpl: typeof fetch): Promise<RawArticle[]> {
  const tokens = Array.from(new Set(tokenizeTitle(query))).slice(0, 4);
  const expr =
    tokens.length > 0
      ? tokens.map((t) => `all:${t}`).join('+AND+')
      : `all:${encodeURIComponent(query)}`;
  const url = `https://export.arxiv.org/api/query?search_query=${expr}&sortBy=submittedDate&sortOrder=descending&max_results=6`;
  const res = await fetchTextWithTimeout(fetchImpl, url);
  if (!res.ok) {
    throw new Error(`arXiv API failed with HTTP ${res.status}`);
  }
  const xml = res.text;
  const $ = cheerio.load(xml, { xmlMode: true });
  const results: RawArticle[] = [];

  $('entry').each((idx, el) => {
    const title = $(el).find('title').first().text().replace(/\s+/g, ' ').trim();
    const link = $(el).find('id').first().text().trim();
    const summary = $(el).find('summary').first().text().replace(/\s+/g, ' ').trim();
    const published = $(el).find('published').first().text().trim();
    const author = $(el).find('author > name').first().text().trim();

    if (!title || !link) return;
    try {
      assertSafeExternalUrl(link);
    } catch {
      return;
    }

    results.push({
      id: `arxiv-${crypto.createHash('sha256').update(link).digest('hex').slice(0, 12)}`,
      title,
      url: link,
      sourceName: 'arXiv',
      sourceProvider: 'arxiv',
      publishedAt: published ? published.slice(0, 10) : undefined,
      snippet: summary.slice(0, 420),
      author: author || undefined,
      scoreHint: 30,
    });
  });

  return results;
}

export async function extractArticleText(
  rawUrl: string,
  fetchImpl: typeof fetch,
): Promise<{ title?: string; text: string }> {
  const safeUrl = assertSafeExternalUrl(rawUrl);
  const res = await fetchTextWithTimeout(fetchImpl, safeUrl.toString(), 5500, MAX_HTML_BYTES);
  if (!res.ok) {
    throw new Error(`Fetch returned HTTP ${res.status}`);
  }

  if (!res.contentType.includes('text/html') && !res.contentType.includes('text/plain')) {
    return { text: '' };
  }

  const $ = cheerio.load(res.text);
  $('script, style, noscript, iframe, nav, footer, header, aside, [role="contentinfo"], [role="navigation"]').remove();

  const pageTitle = $('title').first().text().replace(/\s+/g, ' ').trim() || undefined;

  // Prefer the real paper abstract on arXiv instead of site chrome/boilerplate
  if (safeUrl.hostname.endsWith('arxiv.org') && safeUrl.pathname.startsWith('/abs/')) {
    const abstractText = $('blockquote.abstract')
      .first()
      .text()
      .replace(/^Abstract:\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (abstractText.length > 40) {
      return { title: pageTitle, text: abstractText.slice(0, 1600) };
    }
  }

  const metaDesc = $('meta[name="description"]').attr('content')?.trim() ?? '';
  const paragraphs = $('article p, main p, p')
    .map((_, p) => $(p).text().replace(/\s+/g, ' ').trim())
    .get()
    .filter((p) => p.length > 45 && !p.toLowerCase().includes('arxivlabs'))
    .slice(0, 6);

  const combined = [metaDesc, ...paragraphs].filter(Boolean).join(' ').slice(0, 1600);
  return { title: pageTitle, text: combined };
}

export function createNewsletterTools(deps: SearchProvidersDeps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const outputDir = deps.outputDir ?? path.resolve(process.cwd(), 'output', 'newsletters');

  const webSearchNewsTool = tool(
    async ({ queries }: { queries: string[] }) => {
      const allArticles: RawArticle[] = [];
      const providerErrors: string[] = [];

      const activeQueries = queries.slice(0, 3);
      await Promise.all(
        activeQueries.map(async (query, idx) => {
          const tasks: Array<{ name: string; promise: Promise<RawArticle[]> }> = [
            { name: 'Hacker News', promise: searchHackerNews(query, fetchImpl) },
            { name: 'Google News RSS', promise: searchGoogleNewsRss(query, fetchImpl) },
          ];
          if (idx === 0) {
            tasks.push({ name: 'arXiv', promise: searchArxiv(query, fetchImpl) });
          }

          const settled = await Promise.allSettled(tasks.map((t) => t.promise));
          settled.forEach((result, taskIdx) => {
            if (result.status === 'fulfilled') {
              allArticles.push(...result.value);
            } else {
              const reason =
                result.reason instanceof Error ? result.reason.message : String(result.reason);
              providerErrors.push(`${tasks[taskIdx].name} (${query}): ${reason}`);
            }
          });
        }),
      );

      // Only invoke Gemini Google Search grounding if public feeds yielded fewer than 6 articles
      if (allArticles.length < 6 && deps.llm?.researchWithSearchGrounding && activeQueries[0]) {
        try {
          const grounded = await deps.llm.researchWithSearchGrounding(activeQueries[0]);
          allArticles.push(...grounded);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          providerErrors.push(`Gemini Web Search (${activeQueries[0]}): ${reason}`);
        }
      }

      return JSON.stringify({
        articles: allArticles,
        providerErrors,
      });
    },
    {
      name: 'web_search_news',
      description:
        'Searches external news and technical sources (Hacker News, Google News RSS, arXiv, and web search grounding) for recent articles matching planned queries.',
      schema: z.object({
        queries: z.array(z.string().min(2)).min(1).max(5),
      }),
    },
  );

  const deduplicateAndRankTool = tool(
    async ({ articles, queries }: { articles: RawArticle[]; queries: string[] }) => {
      const result = deduplicateAndRankArticles(articles, queries);
      return JSON.stringify(result);
    },
    {
      name: 'deduplicate_and_rank_articles',
      description:
        'Deduplicates discovered articles by canonical URL and title similarity, then scores and ranks them by query relevance, recency, and richness.',
      schema: z.object({
        articles: z.array(z.any()),
        queries: z.array(z.string()),
      }),
    },
  );

  const fetchArticleContentTool = tool(
    async ({ urls }: { urls: string[] }) => {
      const enriched: Record<string, { title?: string; text: string }> = {};
      const limited = urls.slice(0, 8);
      await Promise.all(
        limited.map(async (targetUrl) => {
          try {
            // Skip Google News redirect wrapper URLs that require JS redirects or return generic HTML
            if (targetUrl.includes('news.google.com/rss/articles')) {
              return;
            }
            const extracted = await extractArticleText(targetUrl, fetchImpl);
            if (extracted.text.length > 60) {
              enriched[targetUrl] = extracted;
            }
          } catch {
            // Non-fatal: individual article pages can block bots or time out
          }
        }),
      );
      return JSON.stringify(enriched);
    },
    {
      name: 'fetch_article_content',
      description:
        'Safely fetches and extracts main readable text from external article URLs with SSRF protection to ground newsletter summaries.',
      schema: z.object({
        urls: z.array(z.string()).max(12),
      }),
    },
  );

  const deliverNewsletterFileTool = tool(
    async ({
      runId,
      draft,
      recipientSummary,
    }: {
      runId: string;
      draft: NewsletterDraft;
      recipientSummary: string;
    }) => {
      await fs.mkdir(outputDir, { recursive: true });
      const newsletterId = `newsletter-${runId}`;
      const htmlContent = renderNewsletterHtml(draft);
      const markdownContent = renderNewsletterMarkdown(draft);

      const htmlPath = resolveSafeOutputPath(outputDir, `${newsletterId}.html`);
      const markdownPath = resolveSafeOutputPath(outputDir, `${newsletterId}.md`);
      const jsonPath = resolveSafeOutputPath(outputDir, `${newsletterId}.json`);

      const deliveredAt = new Date().toISOString();
      const artifact: DeliveryArtifact = {
        newsletterId,
        subject: draft.subject,
        htmlPath,
        markdownPath,
        jsonPath,
        htmlContent,
        markdownContent,
        deliveredAt,
        recipientSummary,
      };

      await Promise.all([
        fs.writeFile(htmlPath, htmlContent, 'utf8'),
        fs.writeFile(markdownPath, markdownContent, 'utf8'),
        fs.writeFile(jsonPath, JSON.stringify({ ...draft, deliveredAt, recipientSummary }, null, 2), 'utf8'),
      ]);

      return JSON.stringify(artifact);
    },
    {
      name: 'deliver_newsletter_file',
      description:
        'Renders final newsletter HTML and Markdown artifacts and simulates subscriber delivery by saving them securely to disk.',
      schema: z.object({
        runId: z.string().min(1),
        draft: z.any(),
        recipientSummary: z.string(),
      }),
    },
  );

  return {
    webSearchNewsTool,
    deduplicateAndRankTool,
    fetchArticleContentTool,
    deliverNewsletterFileTool,
  };
}
