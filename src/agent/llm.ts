import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { MalformedLLMOutputError, parseJsonSafely } from './utils.ts';
import type { RawArticle } from './types.ts';

export interface StructuredPromptOptions {
  systemInstruction: string;
  prompt: string;
  schema?: Record<string, unknown>;
  thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  tier?: 'fast' | 'standard';
}

export interface NewsletterLLM {
  readonly providerName: string;
  generateStructured<T>(options: StructuredPromptOptions): Promise<T>;
  researchWithSearchGrounding?(query: string): Promise<RawArticle[]>;
}

const STANDARD_MODEL = 'gemini-4-hydrogen';
const FAST_MODEL = 'gemini-3.5-flash-lite';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDailyQuotaError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes('per day') ||
    message.includes('requests per day') ||
    (message.includes('429') && message.includes('Please retry in'))
  );
}

function isCapacityOrTimeoutError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  return (
    message.includes('503') ||
    message.includes('502') ||
    message.includes('504') ||
    message.includes('ETIMEDOUT') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('unavailable')
  );
}

function isTransientError(err: unknown): boolean {
  if (isDailyQuotaError(err)) return false;
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes('429') ||
    isCapacityOrTimeoutError(err) ||
    message.includes('ECONNRESET') ||
    message.includes('RESOURCE_EXHAUSTED')
  );
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`ETIMEDOUT: ${label} exceeded ${timeoutMs}ms`));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export class GeminiInteractionLLM implements NewsletterLLM {
  public readonly providerName = 'Gemini (gemini-4-hydrogen / gemini-3.5-flash-lite)';
  private readonly client: GoogleGenAI;
  private readonly model: string;
  private primaryQuotaExhausted = false;

  constructor(apiKey?: string, model = STANDARD_MODEL) {
    const resolvedKey = apiKey ?? process.env.GEMINI_API_KEY;
    if (!resolvedKey || !resolvedKey.trim()) {
      throw new Error(
        'GEMINI_API_KEY is not configured. Add GEMINI_API_KEY in Settings > Secrets to run the Gemini-powered agent.',
      );
    }
    this.client = new GoogleGenAI({
      apiKey: resolvedKey,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
        timeout: 45_000,
      },
    });
    this.model = model;
  }

  private async invokeModel(modelName: string, options: StructuredPromptOptions): Promise<string> {
    const thinkingLevel =
      modelName === FAST_MODEL && options.thinkingLevel === undefined
        ? 'minimal'
        : options.thinkingLevel;
    const timeoutMs = modelName === FAST_MODEL ? 45_000 : 35_000;

    const interaction = await withTimeout(
      this.client.interactions.create({
        model: modelName,
        system_instruction: options.systemInstruction,
        input: options.prompt,
        generation_config: thinkingLevel
          ? { thinking_level: thinkingLevel }
          : undefined,
        response_format: options.schema
          ? {
              type: 'text',
              mime_type: 'application/json',
              schema: options.schema,
            }
          : {
              type: 'text',
              mime_type: 'application/json',
            },
        store: false,
      }),
      timeoutMs,
      `Gemini interaction (${modelName})`,
    );

    return interaction.output_text ?? '';
  }

  async generateStructured<T>(options: StructuredPromptOptions): Promise<T> {
    const maxAttempts = 3;
    let activeModel =
      options.tier === 'fast' || this.primaryQuotaExhausted ? FAST_MODEL : this.model;
    let modelAttempts = 0;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      modelAttempts += 1;
      try {
        const rawText = await this.invokeModel(activeModel, options);
        return parseJsonSafely<T>(rawText);
      } catch (err) {
        lastError = err;
        if (
          activeModel !== FAST_MODEL &&
          (isDailyQuotaError(err) || isCapacityOrTimeoutError(err))
        ) {
          if (isDailyQuotaError(err)) {
            this.primaryQuotaExhausted = true;
          }
          activeModel = FAST_MODEL;
          modelAttempts = 0;
          continue;
        }
        if (err instanceof MalformedLLMOutputError && modelAttempts < 2 && attempt < maxAttempts) {
          await sleep(300 * modelAttempts);
          continue;
        }
        if (isTransientError(err) && modelAttempts < 2 && attempt < maxAttempts) {
          await sleep(600 * modelAttempts);
          continue;
        }
        throw err;
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async researchWithSearchGrounding(query: string): Promise<RawArticle[]> {
    const runSearch = async (modelName: string) =>
      withTimeout(
        this.client.interactions.create({
          model: modelName,
          system_instruction:
            'You are a factual news research assistant. Use Google Search to find recent, authoritative articles, announcements, and engineering posts matching the query. Summarize what each source covers accurately without inventing URLs.',
          input: `Find recent news articles and technical updates about: ${query}. Provide concise factual notes on each discovered item.`,
          tools: [{ type: 'google_search' }],
          generation_config: { thinking_level: modelName === FAST_MODEL ? 'minimal' : 'low' },
          store: false,
        }),
        40_000,
        `Gemini search grounding (${modelName})`,
      );

    let interaction;
    const preferredModel = this.primaryQuotaExhausted ? FAST_MODEL : this.model;
    try {
      interaction = await runSearch(preferredModel);
    } catch (err) {
      if (
        preferredModel !== FAST_MODEL &&
        (isDailyQuotaError(err) || isCapacityOrTimeoutError(err))
      ) {
        if (isDailyQuotaError(err)) {
          this.primaryQuotaExhausted = true;
        }
        interaction = await runSearch(FAST_MODEL);
      } else {
        throw err;
      }
    }

    const summaryText = interaction.output_text ?? '';
    const articles: RawArticle[] = [];
    const seen = new Set<string>();

    for (const step of interaction.steps ?? []) {
      if (step.type === 'model_output') {
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            for (const ann of block.annotations ?? []) {
              if (ann.type === 'url_citation' && ann.url && !seen.has(ann.url)) {
                seen.add(ann.url);
                let host = 'Web Source';
                try {
                  host = new URL(ann.url).hostname.replace(/^www\./, '');
                } catch {
                  // ignore malformed host
                }
                const title = ann.title?.trim() || `Source report from ${host}`;
                articles.push({
                  id: `gs-${crypto.createHash('sha256').update(ann.url).digest('hex').slice(0, 12)}`,
                  title,
                  url: ann.url,
                  sourceName: host,
                  sourceProvider: 'gemini_search',
                  snippet: summaryText.slice(0, 380) || title,
                  scoreHint: 40,
                });
              }
            }
          }
        }
      }
    }

    return articles;
  }
}
