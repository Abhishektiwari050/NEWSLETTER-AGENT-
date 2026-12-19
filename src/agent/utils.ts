import path from 'node:path';
import {
  escapeHtml,
  renderNewsletterHtml,
  renderNewsletterMarkdown,
  sanitizePublicHref,
} from './render.ts';
import type { RawArticle } from './types.ts';

export { escapeHtml, renderNewsletterHtml, renderNewsletterMarkdown, sanitizePublicHref };

export class MalformedLLMOutputError extends Error {
  public readonly rawOutput: string;
  constructor(message: string, rawOutput: string) {
    super(message);
    this.name = 'MalformedLLMOutputError';
    this.rawOutput = rawOutput;
  }
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
]);

const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'of',
  'in',
  'on',
  'to',
  'for',
  'with',
  'by',
  'is',
  'are',
  'as',
  'at',
  'from',
  'how',
  'what',
  'why',
  'new',
  'ai',
]);

function isPrivateOrLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.localhost')
  ) {
    return true;
  }

  // IPv6 private/link-local/mapped ranges
  if (lower.includes(':')) {
    if (
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('::ffff:') ||
      lower === '::'
    ) {
      return true;
    }
  }

  // IPv4 dotted quad checks
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }

  return false;
}

export function assertSafeExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new UnsafeUrlError(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeUrlError(`Blocked disallowed URL protocol: ${parsed.protocol}`);
  }

  if (!parsed.hostname || isPrivateOrLoopbackHostname(parsed.hostname)) {
    throw new UnsafeUrlError(`Blocked private or loopback host: ${parsed.hostname}`);
  }

  return parsed;
}

export function sanitizeHref(rawUrl: string): string {
  try {
    const safe = assertSafeExternalUrl(rawUrl);
    return safe.toString();
  } catch {
    return '#';
  }
}

export function canonicalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hostname = parsed.hostname.toLowerCase();
    parsed.hash = '';
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    const serialized = parsed.toString();
    return serialized.endsWith('/') ? serialized.slice(0, -1) : serialized;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export function tokenizeTitle(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

export function jaccardSimilarity(tokensA: string[], tokensB: string[]): number {
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function computeArticleScore(article: RawArticle, queries: string[]): number {
  const queryTokens = new Set(queries.flatMap((q) => tokenizeTitle(q)));
  const titleTokens = tokenizeTitle(article.title);
  const snippetTokens = tokenizeTitle(article.snippet);

  let overlap = 0;
  for (const token of titleTokens) {
    if (queryTokens.has(token)) overlap += 2;
  }
  for (const token of snippetTokens) {
    if (queryTokens.has(token)) overlap += 0.5;
  }

  let recencyScore = 1;
  if (article.publishedAt) {
    const publishedMs = Date.parse(article.publishedAt);
    if (!Number.isNaN(publishedMs)) {
      const ageDays = Math.max(0, (Date.now() - publishedMs) / (1000 * 60 * 60 * 24));
      recencyScore = Math.max(0, 5 - ageDays * 0.25);
    }
  }

  const contentRichness = Math.min(3, ((article.fullText?.length ?? article.snippet.length) / 400));
  const popularity = Math.min(3, (article.scoreHint ?? 0) / 50);

  return Number((overlap + recencyScore + contentRichness + popularity).toFixed(2));
}

export function deduplicateAndRankArticles(
  articles: RawArticle[],
  queries: string[],
): { articles: RawArticle[]; duplicatesRemoved: number } {
  const unique: RawArticle[] = [];
  const seenUrls = new Set<string>();
  const tokenLists: string[][] = [];
  let duplicatesRemoved = 0;

  // Prefer richer articles first when merging duplicates
  const sortedInput = [...articles].sort((a, b) => {
    const lenDiff = (b.fullText?.length ?? b.snippet.length) - (a.fullText?.length ?? a.snippet.length);
    if (lenDiff !== 0) return lenDiff;
    return (b.scoreHint ?? 0) - (a.scoreHint ?? 0);
  });

  for (const candidate of sortedInput) {
    const canon = canonicalizeUrl(candidate.url);
    if (seenUrls.has(canon)) {
      duplicatesRemoved += 1;
      continue;
    }

    const tokens = tokenizeTitle(candidate.title);
    const isNearDuplicate = tokenLists.some((existing) => jaccardSimilarity(existing, tokens) >= 0.65);
    if (isNearDuplicate) {
      duplicatesRemoved += 1;
      continue;
    }

    seenUrls.add(canon);
    tokenLists.push(tokens);
    unique.push(candidate);
  }

  const ranked = unique.sort((a, b) => computeArticleScore(b, queries) - computeArticleScore(a, queries));
  return { articles: ranked, duplicatesRemoved };
}

export function parseJsonSafely<T>(raw: string): T {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new MalformedLLMOutputError('LLM returned an empty response instead of JSON.', raw);
  }

  const withoutFences = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(withoutFences) as T;
  } catch {
    // Attempt extracting the outermost JSON object or array
    const firstObj = withoutFences.indexOf('{');
    const lastObj = withoutFences.lastIndexOf('}');
    const firstArr = withoutFences.indexOf('[');
    const lastArr = withoutFences.lastIndexOf(']');

    let candidate = '';
    if (firstObj !== -1 && lastObj > firstObj && (firstArr === -1 || firstObj < firstArr)) {
      candidate = withoutFences.slice(firstObj, lastObj + 1);
    } else if (firstArr !== -1 && lastArr > firstArr) {
      candidate = withoutFences.slice(firstArr, lastArr + 1);
    }

    if (candidate) {
      try {
        return JSON.parse(candidate) as T;
      } catch {
        // fall through to throw MalformedLLMOutputError
      }
    }

    throw new MalformedLLMOutputError('Failed to parse valid JSON from LLM output.', raw);
  }
}

export function resolveSafeOutputPath(baseDir: string, filename: string): string {
  const normalizedBase = path.resolve(baseDir);
  const cleanName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleanName || cleanName === '.' || cleanName === '..') {
    throw new Error(`Invalid output filename: ${filename}`);
  }
  const resolved = path.resolve(normalizedBase, cleanName);
  if (!resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error(`Path traversal blocked for filename: ${filename}`);
  }
  return resolved;
}
