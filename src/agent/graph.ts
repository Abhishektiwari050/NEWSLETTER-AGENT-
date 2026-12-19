import crypto from 'node:crypto';
import {
  Annotation,
  Command,
  END,
  MemorySaver,
  START,
  StateGraph,
  interrupt,
} from '@langchain/langgraph';
import { z } from 'zod';
import { GeminiInteractionLLM, type NewsletterLLM } from './llm.ts';
import { createNewsletterTools, type SearchProvidersDeps } from './tools.ts';
import { canonicalizeUrl, sanitizeHref } from './utils.ts';
import type {
  AgentRunRecord,
  DeliveryArtifact,
  ExecutionMode,
  HumanDecision,
  NewsletterDraft,
  RawArticle,
  ResearchPlan,
  ReviewCritique,
  SelectedArticle,
  TraceEvent,
  WorkflowStage,
} from './types.ts';

const ResearchPlanSchema = z.object({
  topicFocus: z.string().min(3),
  targetAudience: z.string().min(3),
  searchQueries: z.array(z.string().min(2)).min(1).max(4),
  selectionCriteria: z.array(z.string().min(2)).min(1).max(5),
  tone: z.string().min(2),
  targetArticleCount: z.number().int().min(5).max(7).default(6),
});

const SelectionResponseSchema = z.object({
  selected: z
    .array(
      z.object({
        id: z.string().min(1),
        relevanceScore: z.number().min(0).max(10),
        selectionReason: z.string().min(3),
      }),
    )
    .min(0)
    .max(7),
});

const NewsletterDraftSchema = z.object({
  subject: z.string().min(4),
  title: z.string().min(4),
  subtitle: z.string().optional(),
  introduction: z.string().min(20),
  articles: z.array(
    z.object({
      title: z.string().min(3),
      summary: z.string().min(20),
      keyTakeaway: z.string().min(8),
      sourceName: z.string().min(2),
      url: z.string().min(5),
      publishedAt: z.string().optional(),
    }),
  ),
  limitationNote: z.string().optional(),
  closing: z.string().min(10),
});

const CritiqueResponseSchema = z.object({
  passed: z.boolean(),
  overallScore: z.number().min(0).max(10),
  dimensions: z
    .array(
      z.object({
        name: z.string().min(2),
        score: z.number().min(0).max(10),
        feedback: z.string().min(3),
      }),
    )
    .min(3),
  issues: z.array(z.string()),
  revisionInstructions: z.string(),
});

function normalizeTenPointScore(score: number): number {
  if (score > 0 && score < 1) {
    return Number((score * 10).toFixed(1));
  }
  return Number(Math.min(10, Math.max(0, score)).toFixed(1));
}

const NewsletterAgentState = Annotation.Root({
  runId: Annotation<string>(),
  threadId: Annotation<string>(),
  goal: Annotation<string>(),
  mode: Annotation<ExecutionMode>(),
  currentStage: Annotation<WorkflowStage>(),
  plan: Annotation<ResearchPlan | undefined>(),
  rawArticles: Annotation<RawArticle[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  selectedArticles: Annotation<SelectedArticle[]>({
    reducer: (_, next) => next,
    default: () => [],
  }),
  duplicatesRemoved: Annotation<number>({
    reducer: (_, next) => next,
    default: () => 0,
  }),
  providerErrors: Annotation<string[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  insufficientResearch: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  draft: Annotation<NewsletterDraft | undefined>(),
  critiqueHistory: Annotation<ReviewCritique[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  revisionCount: Annotation<number>({
    reducer: (_, next) => next,
    default: () => 0,
  }),
  maxRevisions: Annotation<number>({
    reducer: (_, next) => next,
    default: () => 2,
  }),
  humanApproved: Annotation<boolean>({
    reducer: (_, next) => next,
    default: () => false,
  }),
  humanFeedback: Annotation<string | undefined>(),
  humanFeedbackHistory: Annotation<string[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  delivery: Annotation<DeliveryArtifact | undefined>(),
  trace: Annotation<TraceEvent[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  error: Annotation<string | undefined>(),
});

type GraphState = typeof NewsletterAgentState.State;

function makeTrace(
  stage: WorkflowStage,
  message: string,
  status: TraceEvent['status'] = 'info',
  toolName?: string,
  detail?: string,
): TraceEvent {
  return {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    stage,
    message,
    toolName,
    detail,
    status,
  };
}

function formatAgentError(err: unknown): string {
  if (err instanceof z.ZodError) {
    return err.issues.map((i) => `${i.path.join('.') || 'output'}: ${i.message}`).join('; ');
  }
  return err instanceof Error ? err.message : String(err);
}

function groundNewsletterDraft(
  draft: z.infer<typeof NewsletterDraftSchema>,
  selectedArticles: SelectedArticle[],
  insufficientResearch: boolean,
): NewsletterDraft {
  const byCanonUrl = new Map<string, SelectedArticle>();
  const byTitle = new Map<string, SelectedArticle>();
  for (const art of selectedArticles) {
    byCanonUrl.set(canonicalizeUrl(art.url), art);
    byTitle.set(art.title.toLowerCase().trim(), art);
  }

  const seenUrls = new Set<string>();
  const groundedArticles = draft.articles
    .map((item) => {
      const matched =
        byCanonUrl.get(canonicalizeUrl(item.url)) ??
        byTitle.get(item.title.toLowerCase().trim());
      if (!matched) {
        return null;
      }
      const canon = canonicalizeUrl(matched.url);
      if (seenUrls.has(canon)) return null;
      seenUrls.add(canon);

      return {
        title: item.title.trim(),
        summary: item.summary.trim(),
        keyTakeaway: item.keyTakeaway.trim(),
        sourceName: matched.sourceName,
        url: sanitizeHref(matched.url),
        publishedAt: matched.publishedAt ?? item.publishedAt,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  let limitationNote = draft.limitationNote?.trim() || undefined;
  if (insufficientResearch && !limitationNote) {
    limitationNote = `Only ${selectedArticles.length} verifiable articles met reliability criteria for this topic. No additional articles were fabricated.`;
  }

  return {
    subject: draft.subject.trim(),
    title: draft.title.trim(),
    subtitle: draft.subtitle?.trim() || undefined,
    introduction: draft.introduction.trim(),
    articles: groundedArticles,
    limitationNote,
    closing: draft.closing.trim(),
    generatedAt: new Date().toISOString(),
  };
}

export interface AgentRuntimeConfig {
  llm?: NewsletterLLM;
  searchDeps?: SearchProvidersDeps;
  checkpointer?: MemorySaver;
  maxRevisions?: number;
}

export interface RunNewsletterAgentOptions extends AgentRuntimeConfig {
  mode?: ExecutionMode;
  threadId?: string;
  runId?: string;
  onProgress?: (record: AgentRunRecord) => void;
}

function buildWorkflow(config: AgentRuntimeConfig = {}) {
  const llm = config.llm ?? new GeminiInteractionLLM();
  const tools = createNewsletterTools({
    ...config.searchDeps,
    llm: config.searchDeps?.llm ?? llm,
  });
  const checkpointer = config.checkpointer ?? new MemorySaver();

  const planNode = async (state: GraphState) => {
    const rawPlan = await llm.generateStructured<unknown>({
      systemInstruction:
        'You are a Principal Editorial Strategist planning an autonomous research and newsletter creation workflow. Return strict JSON matching the schema. Generate concise, focused search queries suitable for Hacker News, news feeds, and technical search.',
      prompt: `User goal: "${state.goal}"\n\nCreate a focused research plan with 2-3 targeted search queries, clear selection criteria, editorial tone, and a target count between 5 and 7 articles.`,
      thinkingLevel: 'minimal',
      tier: 'fast',
      schema: {
        type: 'object',
        properties: {
          topicFocus: { type: 'string' },
          targetAudience: { type: 'string' },
          searchQueries: { type: 'array', items: { type: 'string' } },
          selectionCriteria: { type: 'array', items: { type: 'string' } },
          tone: { type: 'string' },
          targetArticleCount: { type: 'integer' },
        },
        required: [
          'topicFocus',
          'targetAudience',
          'searchQueries',
          'selectionCriteria',
          'tone',
          'targetArticleCount',
        ],
      },
    });

    const plan = ResearchPlanSchema.parse(rawPlan);
    return {
      currentStage: 'research' as WorkflowStage,
      plan,
      trace: [
        makeTrace(
          'planning',
          `Planned research around "${plan.topicFocus}" with ${plan.searchQueries.length} search queries.`,
          'success',
          undefined,
          `Queries: ${plan.searchQueries.join(' | ')}`,
        ),
      ],
    };
  };

  const researchNode = async (state: GraphState) => {
    const queries = state.plan?.searchQueries ?? [state.goal];
    const searchRaw = await tools.webSearchNewsTool.invoke({ queries });
    const searchResult = JSON.parse(String(searchRaw)) as {
      articles: RawArticle[];
      providerErrors: string[];
    };

    const dedupRaw = await tools.deduplicateAndRankTool.invoke({
      articles: searchResult.articles,
      queries,
    });
    const dedupResult = JSON.parse(String(dedupRaw)) as {
      articles: RawArticle[];
      duplicatesRemoved: number;
    };

    const topUrls = dedupResult.articles.slice(0, 8).map((a) => a.url);
    const enrichedRaw =
      topUrls.length > 0
        ? await tools.fetchArticleContentTool.invoke({ urls: topUrls })
        : '{}';
    const enrichedMap = JSON.parse(String(enrichedRaw)) as Record<
      string,
      { title?: string; text: string }
    >;

    const enrichedArticles = dedupResult.articles.map((article) => {
      const scraped = enrichedMap[article.url];
      if (!scraped) return article;
      return {
        ...article,
        fullText: scraped.text,
      };
    });

    const traces: TraceEvent[] = [
      makeTrace(
        'research',
        `Discovered ${searchResult.articles.length} raw items across external sources; retained ${enrichedArticles.length} unique candidates (${dedupResult.duplicatesRemoved} duplicates removed).`,
        enrichedArticles.length > 0 ? 'success' : 'warning',
        'web_search_news + deduplicate_and_rank_articles + fetch_article_content',
      ),
    ];

    if (searchResult.providerErrors.length > 0) {
      traces.push(
        makeTrace(
          'research',
          `${searchResult.providerErrors.length} provider request(s) encountered errors.`,
          'warning',
          'web_search_news',
          searchResult.providerErrors.join('; '),
        ),
      );
    }

    return {
      currentStage: 'article_selection' as WorkflowStage,
      rawArticles: enrichedArticles,
      duplicatesRemoved: dedupResult.duplicatesRemoved,
      providerErrors: searchResult.providerErrors,
      trace: traces,
    };
  };

  const selectArticlesNode = async (state: GraphState) => {
    const candidates = state.rawArticles.slice(0, 12);
    if (candidates.length === 0) {
      return {
        currentStage: 'writing' as WorkflowStage,
        selectedArticles: [],
        insufficientResearch: true,
        trace: [
          makeTrace(
            'article_selection',
            'No verifiable external articles were returned by research providers.',
            'warning',
          ),
        ],
      };
    }

    const targetCount = Math.min(7, Math.max(5, state.plan?.targetArticleCount ?? 6));
    const candidateBriefs = candidates.map((a) => ({
      id: a.id,
      title: a.title,
      sourceName: a.sourceName,
      publishedAt: a.publishedAt ?? 'unknown',
      url: a.url,
      excerpt: (a.fullText || a.snippet).slice(0, 200),
    }));

    const rawSelection = await llm.generateStructured<unknown>({
      systemInstruction:
        'You are a Senior Research Editor. Select the best 5 to 7 distinct, high-signal articles from the provided candidates ONLY. Never invent article IDs. Rate relevanceScore on a 1 to 10 scale (e.g., 8.5). If fewer than 5 candidates are genuinely relevant and reliable, return only the truly relevant ones.',
      prompt: `Goal: "${state.goal}"\nTarget count: ${targetCount} (aim for 5-7 when available)\nSelection criteria: ${(state.plan?.selectionCriteria ?? []).join('; ')}\n\nCandidates:\n${JSON.stringify(candidateBriefs, null, 2)}`,
      tier: 'fast',
      schema: {
        type: 'object',
        properties: {
          selected: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                relevanceScore: { type: 'number', description: 'Score from 1 to 10' },
                selectionReason: { type: 'string' },
              },
              required: ['id', 'relevanceScore', 'selectionReason'],
            },
          },
        },
        required: ['selected'],
      },
    });

    const parsed = SelectionResponseSchema.parse(rawSelection);
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const selected: SelectedArticle[] = [];
    const seenIds = new Set<string>();

    for (const pick of parsed.selected) {
      const original = byId.get(pick.id);
      if (!original || seenIds.has(original.id)) continue;
      seenIds.add(original.id);
      selected.push({
        ...original,
        relevanceScore: normalizeTenPointScore(pick.relevanceScore),
        selectionReason: pick.selectionReason,
      });
    }

    const insufficientResearch = selected.length < 5;
    return {
      currentStage: 'writing' as WorkflowStage,
      selectedArticles: selected,
      insufficientResearch,
      trace: [
        makeTrace(
          'article_selection',
          insufficientResearch
            ? `Selected ${selected.length} verifiable articles (fewer than 5 reliable matches available; limitation will be noted).`
            : `Selected ${selected.length} attributable articles for the newsletter.`,
          insufficientResearch ? 'warning' : 'success',
        ),
      ],
    };
  };

  const writeNewsletterNode = async (state: GraphState) => {
    const articlesPayload = state.selectedArticles.map((a) => ({
      title: a.title,
      sourceName: a.sourceName,
      url: a.url,
      publishedAt: a.publishedAt ?? '',
      selectionReason: a.selectionReason,
      evidence: (a.fullText || a.snippet).slice(0, 750),
    }));

    const rawDraft = await llm.generateStructured<unknown>({
      systemInstruction:
        'You are an executive technology newsletter writer. Write a crisp, informative, publication-ready newsletter grounded STRICTLY in the provided articles. Use the exact `url` and `sourceName` from each provided article—NEVER invent or alter URLs, publication dates, or facts. If fewer than 5 articles are provided, include an honest `limitationNote` explaining the research coverage gap.',
      prompt: `Goal: "${state.goal}"\nTone: ${state.plan?.tone ?? 'Analytical, concise, engineering-first'}\nAudience: ${state.plan?.targetAudience ?? 'AI engineers and technical leaders'}\nInsufficient research flag: ${state.insufficientResearch}\n\nVerified Articles:\n${JSON.stringify(articlesPayload, null, 2)}`,
      thinkingLevel: 'low',
      schema: {
        type: 'object',
        properties: {
          subject: { type: 'string' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          introduction: { type: 'string' },
          articles: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                summary: { type: 'string' },
                keyTakeaway: { type: 'string' },
                sourceName: { type: 'string' },
                url: { type: 'string' },
                publishedAt: { type: 'string' },
              },
              required: ['title', 'summary', 'keyTakeaway', 'sourceName', 'url'],
            },
          },
          limitationNote: { type: 'string' },
          closing: { type: 'string' },
        },
        required: ['subject', 'title', 'introduction', 'articles', 'closing'],
      },
    });

    const parsed = NewsletterDraftSchema.parse(rawDraft);
    const grounded = groundNewsletterDraft(
      parsed,
      state.selectedArticles,
      state.insufficientResearch,
    );

    return {
      currentStage: 'self_review' as WorkflowStage,
      draft: grounded,
      trace: [
        makeTrace(
          'writing',
          `Drafted newsletter "${grounded.subject}" covering ${grounded.articles.length} grounded article(s).`,
          'success',
        ),
      ],
    };
  };

  const selfReviewNode = async (state: GraphState) => {
    const draft = state.draft;
    if (!draft) {
      throw new Error('Cannot run self-review without a newsletter draft.');
    }

    const revisionNumber = state.revisionCount;
    const programmaticIssues: string[] = [];

    // Deterministic checks so self-review never misses structural or grounding defects
    const allowedUrls = new Set(state.selectedArticles.map((a) => canonicalizeUrl(a.url)));
    for (const item of draft.articles) {
      if (!allowedUrls.has(canonicalizeUrl(item.url))) {
        programmaticIssues.push(`Unverified URL detected in draft: ${item.url}`);
      }
      if (item.summary.trim().length < 40) {
        programmaticIssues.push(`Summary too brief for "${item.title}".`);
      }
    }
    if (state.selectedArticles.length > 0 && draft.articles.length === 0) {
      programmaticIssues.push(
        'No verified article URLs remained in the draft after grounding checks.',
      );
    }
    if (!state.insufficientResearch && draft.articles.length < 5 && state.selectedArticles.length >= 5) {
      programmaticIssues.push(
        `Draft includes only ${draft.articles.length} of ${state.selectedArticles.length} selected articles; target is 5-7.`,
      );
    }
    if (state.insufficientResearch && !draft.limitationNote) {
      programmaticIssues.push(
        'Insufficient research (< 5 articles) must include an explicit limitationNote.',
      );
    }

    const rawCritique = await llm.generateStructured<unknown>({
      systemInstruction:
        'You are a demanding Managing Editor conducting a substantive quality audit of a newsletter draft. Evaluate Relevance, Source Attribution, Summary Completeness, Readability, Deduplication, and Coverage using a 1 to 10 scale (e.g., 8.5). Identify real weaknesses and provide concrete revisionInstructions whenever score < 8 or any flaw exists. Do not rubber-stamp weak drafts.',
      prompt: `Goal: "${state.goal}"\nRevision number: ${revisionNumber}\nSelected article count: ${state.selectedArticles.length}\nInsufficient research: ${state.insufficientResearch}\nProgrammatic checks found: ${programmaticIssues.length > 0 ? programmaticIssues.join('; ') : 'None'}\n\nDraft:\n${JSON.stringify(draft, null, 2)}`,
      thinkingLevel: 'low',
      schema: {
        type: 'object',
        properties: {
          passed: { type: 'boolean' },
          overallScore: { type: 'number', description: 'Overall quality score from 1 to 10' },
          dimensions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                score: { type: 'number', description: 'Dimension score from 1 to 10' },
                feedback: { type: 'string' },
              },
              required: ['name', 'score', 'feedback'],
            },
          },
          issues: { type: 'array', items: { type: 'string' } },
          revisionInstructions: { type: 'string' },
        },
        required: ['passed', 'overallScore', 'dimensions', 'issues', 'revisionInstructions'],
      },
    });

    const parsed = CritiqueResponseSchema.parse(rawCritique);
    const normalizedOverallScore = normalizeTenPointScore(parsed.overallScore);
    const normalizedDimensions = parsed.dimensions.map((d) => ({
      ...d,
      score: normalizeTenPointScore(d.score),
    }));
    const combinedIssues = Array.from(new Set([...programmaticIssues, ...parsed.issues]));
    const passed = parsed.passed && programmaticIssues.length === 0 && normalizedOverallScore >= 7.5;

    const critique: ReviewCritique = {
      passed,
      overallScore: normalizedOverallScore,
      dimensions: normalizedDimensions,
      issues: combinedIssues,
      revisionInstructions:
        parsed.revisionInstructions ||
        (combinedIssues.length > 0
          ? `Address these issues: ${combinedIssues.join('; ')}`
          : 'Quality criteria satisfied.'),
      revisionNumber,
    };

    const willRefine = !critique.passed && state.revisionCount < state.maxRevisions;
    const nextStage: WorkflowStage = willRefine
      ? 'refinement'
      : state.mode === 'hitl'
        ? 'human_approval'
        : 'delivery';

    return {
      currentStage: nextStage,
      critiqueHistory: [critique],
      trace: [
        makeTrace(
          'self_review',
          critique.passed
            ? `Self-review passed (score ${critique.overallScore.toFixed(1)}/10).`
            : `Self-review flagged ${critique.issues.length} issue(s) (score ${critique.overallScore.toFixed(1)}/10)${willRefine ? ' — routing to refinement.' : ' — revision limit reached.'}`,
          critique.passed ? 'success' : 'warning',
          undefined,
          critique.issues.join(' | ') || undefined,
        ),
      ],
    };
  };

  const refineNewsletterNode = async (state: GraphState) => {
    const latestCritique = state.critiqueHistory[state.critiqueHistory.length - 1];
    const articlesPayload = state.selectedArticles.map((a) => ({
      title: a.title,
      sourceName: a.sourceName,
      url: a.url,
      publishedAt: a.publishedAt ?? '',
      evidence: (a.fullText || a.snippet).slice(0, 750),
    }));

    const feedbackBlock = [
      latestCritique ? `Self-review issues: ${latestCritique.issues.join('; ')}` : '',
      latestCritique ? `Self-review instructions: ${latestCritique.revisionInstructions}` : '',
      state.humanFeedback ? `Human editor requested changes: ${state.humanFeedback}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const rawRevised = await llm.generateStructured<unknown>({
      systemInstruction:
        'You are a Senior Newsletter Editor revising a draft based on editorial critique and human feedback. Fix every identified issue while staying strictly grounded in the verified articles and preserving exact URLs and source attributions.',
      prompt: `Goal: "${state.goal}"\n\nRevision Instructions:\n${feedbackBlock}\n\nCurrent Draft:\n${JSON.stringify(state.draft, null, 2)}\n\nVerified Articles:\n${JSON.stringify(articlesPayload, null, 2)}`,
      thinkingLevel: 'low',
      schema: {
        type: 'object',
        properties: {
          subject: { type: 'string' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          introduction: { type: 'string' },
          articles: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                summary: { type: 'string' },
                keyTakeaway: { type: 'string' },
                sourceName: { type: 'string' },
                url: { type: 'string' },
                publishedAt: { type: 'string' },
              },
              required: ['title', 'summary', 'keyTakeaway', 'sourceName', 'url'],
            },
          },
          limitationNote: { type: 'string' },
          closing: { type: 'string' },
        },
        required: ['subject', 'title', 'introduction', 'articles', 'closing'],
      },
    });

    const parsed = NewsletterDraftSchema.parse(rawRevised);
    const grounded = groundNewsletterDraft(
      parsed,
      state.selectedArticles,
      state.insufficientResearch,
    );

    const nextRevisionCount = state.revisionCount + 1;
    const reason = state.humanFeedback ? 'human editorial feedback' : 'self-review critique';

    return {
      currentStage: 'self_review' as WorkflowStage,
      draft: grounded,
      revisionCount: nextRevisionCount,
      humanFeedback: undefined,
      trace: [
        makeTrace(
          'refinement',
          `Completed revision #${nextRevisionCount} addressing ${reason}.`,
          'info',
          undefined,
          state.humanFeedback ?? latestCritique?.revisionInstructions,
        ),
      ],
    };
  };

  const humanApprovalNode = async (state: GraphState) => {
    const decision = interrupt({
      type: 'human_approval_required',
      runId: state.runId,
      draft: state.draft,
      latestCritique: state.critiqueHistory[state.critiqueHistory.length - 1],
      selectedArticlesCount: state.selectedArticles.length,
    }) as HumanDecision;

    if (decision?.action === 'revise') {
      const feedback = decision.feedback?.trim() || 'Improve clarity, depth, and editorial polish.';
      return {
        currentStage: 'refinement' as WorkflowStage,
        humanApproved: false,
        humanFeedback: feedback,
        humanFeedbackHistory: [feedback],
        // Execute one targeted revision + self-review pass per human change request
        maxRevisions: state.revisionCount + 1,
        trace: [
          makeTrace(
            'human_approval',
            'Human editor requested changes before delivery.',
            'warning',
            undefined,
            feedback,
          ),
        ],
      };
    }

    return {
      currentStage: 'delivery' as WorkflowStage,
      humanApproved: true,
      humanFeedback: undefined,
      trace: [
        makeTrace(
          'human_approval',
          'Human editor approved the newsletter for simulated delivery.',
          'success',
        ),
      ],
    };
  };

  const deliverNode = async (state: GraphState) => {
    if (!state.draft) {
      throw new Error('Cannot deliver newsletter: draft is missing.');
    }

    const recipientSummary = `Simulated send to subscribers (${state.mode === 'hitl' ? 'Human-Approved' : 'Fully Autonomous'})`;
    const deliveryRaw = await tools.deliverNewsletterFileTool.invoke({
      runId: state.runId,
      draft: state.draft,
      recipientSummary,
    });
    const delivery = JSON.parse(String(deliveryRaw)) as DeliveryArtifact;

    return {
      currentStage: 'completed' as WorkflowStage,
      delivery,
      trace: [
        makeTrace(
          'delivery',
          `Simulated delivery complete: "${delivery.subject}" saved as HTML and Markdown.`,
          'success',
          'deliver_newsletter_file',
          `HTML: ${delivery.htmlPath} | MD: ${delivery.markdownPath}`,
        ),
      ],
    };
  };

  const routeAfterReview = (state: GraphState): string => {
    const latest = state.critiqueHistory[state.critiqueHistory.length - 1];
    if (latest && !latest.passed && state.revisionCount < state.maxRevisions) {
      return 'refine_newsletter';
    }
    if (state.mode === 'hitl') {
      return 'human_approval';
    }
    return 'deliver';
  };

  const routeAfterHumanApproval = (state: GraphState): string => {
    return state.humanApproved ? 'deliver' : 'refine_newsletter';
  };

  const workflow = new StateGraph(NewsletterAgentState)
    .addNode('plan_research', planNode)
    .addNode('run_research', researchNode)
    .addNode('select_articles', selectArticlesNode)
    .addNode('write_newsletter', writeNewsletterNode)
    .addNode('self_review', selfReviewNode)
    .addNode('refine_newsletter', refineNewsletterNode)
    .addNode('human_approval', humanApprovalNode)
    .addNode('deliver_newsletter', deliverNode)
    .addEdge(START, 'plan_research')
    .addEdge('plan_research', 'run_research')
    .addEdge('run_research', 'select_articles')
    .addEdge('select_articles', 'write_newsletter')
    .addEdge('write_newsletter', 'self_review')
    .addConditionalEdges('self_review', routeAfterReview, {
      refine_newsletter: 'refine_newsletter',
      human_approval: 'human_approval',
      deliver: 'deliver_newsletter',
    })
    .addEdge('refine_newsletter', 'self_review')
    .addConditionalEdges('human_approval', routeAfterHumanApproval, {
      deliver: 'deliver_newsletter',
      refine_newsletter: 'refine_newsletter',
    })
    .addEdge('deliver_newsletter', END);

  return {
    app: workflow.compile({ checkpointer }),
    checkpointer,
  };
}

// Shared runtime registry so HITL runs started via run_newsletter_agent can be resumed by threadId
const MAX_ACTIVE_CONFIGS = 25;
const sharedCheckpointer = new MemorySaver();
const activeConfigs = new Map<string, AgentRuntimeConfig>();

function rememberThreadConfig(threadId: string, cfg: AgentRuntimeConfig): void {
  activeConfigs.delete(threadId);
  activeConfigs.set(threadId, cfg);
  while (activeConfigs.size > MAX_ACTIVE_CONFIGS) {
    const oldestKey = activeConfigs.keys().next().value;
    if (!oldestKey) break;
    activeConfigs.delete(oldestKey);
  }
}

function stateToRunRecord(
  state: GraphState,
  createdAt: string,
  interrupted: boolean,
  error?: string,
): AgentRunRecord {
  const status = error
    ? 'failed'
    : interrupted
      ? 'awaiting_approval'
      : state.delivery
        ? 'completed'
        : 'running';

  return {
    runId: state.runId,
    threadId: state.threadId,
    goal: state.goal,
    mode: state.mode,
    status,
    currentStage: interrupted
      ? 'human_approval'
      : error
        ? 'failed'
        : state.delivery
          ? 'completed'
          : state.currentStage,
    plan: state.plan,
    rawArticles: state.rawArticles,
    selectedArticles: state.selectedArticles,
    duplicatesRemoved: state.duplicatesRemoved,
    providerErrors: state.providerErrors,
    insufficientResearch: state.insufficientResearch,
    draft: state.draft,
    critiqueHistory: state.critiqueHistory,
    revisionCount: state.revisionCount,
    humanFeedbackHistory: state.humanFeedbackHistory,
    delivery: state.delivery,
    trace: state.trace,
    error,
    createdAt,
    updatedAt: new Date().toISOString(),
  };
}

async function executeGraphStream(
  app: ReturnType<typeof buildWorkflow>['app'],
  input: Record<string, unknown> | Command,
  threadId: string,
  createdAt: string,
  onProgress?: (record: AgentRunRecord) => void,
): Promise<AgentRunRecord> {
  const threadConfig = { configurable: { thread_id: threadId } };
  const stream = await app.stream(input as never, {
    ...threadConfig,
    streamMode: 'updates',
  });

  let sawInterrupt = false;
  for await (const chunk of stream) {
    const chunkObj = chunk as Record<string, unknown>;
    if ('__interrupt__' in chunkObj) {
      sawInterrupt = true;
    }
    const snapshot = await app.getState(threadConfig);
    const values = snapshot.values as GraphState;
    if (values?.runId && onProgress) {
      const hasPendingInterrupt = sawInterrupt || (snapshot.tasks?.some((t) => t.interrupts?.length > 0) ?? false);
      onProgress(stateToRunRecord(values, createdAt, hasPendingInterrupt));
    }
  }

  const finalSnapshot = await app.getState(threadConfig);
  const finalValues = finalSnapshot.values as GraphState;
  const isWaitingForHuman =
    sawInterrupt ||
    (finalSnapshot.tasks?.some((t) => (t.interrupts?.length ?? 0) > 0) ?? false) ||
    finalSnapshot.next.includes('human_approval');

  return stateToRunRecord(finalValues, createdAt, isWaitingForHuman);
}

/**
 * Primary single-function entry point required by the Newsletter Agent specification.
 * Orchestrates Planning -> Research -> Selection -> Writing -> Self-Review -> Refinement -> Output (or HITL checkpoint).
 */
export async function run_newsletter_agent(
  goal: string,
  options: RunNewsletterAgentOptions = {},
): Promise<AgentRunRecord> {
  const trimmedGoal = goal.trim();
  if (!trimmedGoal) {
    throw new Error('A non-empty newsletter goal is required.');
  }

  const mode: ExecutionMode = options.mode ?? 'autonomous';
  const runId = options.runId ?? crypto.randomUUID().slice(0, 8);
  const threadId = options.threadId ?? `thread-${runId}`;
  const createdAt = new Date().toISOString();

  const runtimeConfig: AgentRuntimeConfig = {
    llm: options.llm,
    searchDeps: options.searchDeps,
    checkpointer: options.checkpointer ?? sharedCheckpointer,
    maxRevisions: options.maxRevisions ?? 2,
  };
  rememberThreadConfig(threadId, runtimeConfig);

  const { app } = buildWorkflow(runtimeConfig);

  const initialState = {
    runId,
    threadId,
    goal: trimmedGoal,
    mode,
    currentStage: 'planning' as WorkflowStage,
    maxRevisions: runtimeConfig.maxRevisions ?? 2,
    trace: [
      makeTrace(
        'planning',
        `Started Newsletter Agent in ${mode === 'hitl' ? 'Human-in-the-Loop' : 'Fully Autonomous'} mode.`,
        'info',
      ),
    ],
  };

  if (options.onProgress) {
    options.onProgress({
      runId,
      threadId,
      goal: trimmedGoal,
      mode,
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
      trace: initialState.trace,
      createdAt,
      updatedAt: createdAt,
    });
  }

  try {
    const result = await executeGraphStream(app, initialState, threadId, createdAt, options.onProgress);
    if (result.status === 'completed' || result.status === 'failed') {
      activeConfigs.delete(threadId);
    }
    return result;
  } catch (err) {
    activeConfigs.delete(threadId);
    const message = formatAgentError(err);
    const snapshot = await app.getState({ configurable: { thread_id: threadId } }).catch(() => null);
    const values = (snapshot?.values ?? initialState) as GraphState;
    const failedRecord = stateToRunRecord(
      {
        ...values,
        trace: [
          ...(values.trace ?? initialState.trace),
          makeTrace(values.currentStage ?? 'failed', `Execution failed: ${message}`, 'error'),
        ],
      },
      createdAt,
      false,
      message,
    );
    options.onProgress?.(failedRecord);
    return failedRecord;
  }
}

export async function resume_newsletter_agent(
  threadId: string,
  decision: HumanDecision,
  options: Pick<RunNewsletterAgentOptions, 'onProgress' | 'llm' | 'searchDeps' | 'checkpointer'> & {
    createdAt?: string;
  } = {},
): Promise<AgentRunRecord> {
  const existingConfig = activeConfigs.get(threadId) ?? {};
  const runtimeConfig: AgentRuntimeConfig = {
    llm: options.llm ?? existingConfig.llm,
    searchDeps: options.searchDeps ?? existingConfig.searchDeps,
    checkpointer: options.checkpointer ?? existingConfig.checkpointer ?? sharedCheckpointer,
    maxRevisions: existingConfig.maxRevisions ?? 2,
  };

  const { app } = buildWorkflow(runtimeConfig);
  const threadConfig = { configurable: { thread_id: threadId } };
  const prior = await app.getState(threadConfig);
  const priorValues = prior.values as GraphState;
  const createdAt = options.createdAt ?? new Date().toISOString();

  if (!priorValues?.runId) {
    throw new Error(`No checkpointed workflow found for thread "${threadId}".`);
  }

  try {
    const result = await executeGraphStream(
      app,
      new Command({ resume: decision }),
      threadId,
      createdAt,
      options.onProgress,
    );
    if (result.status === 'completed' || result.status === 'failed') {
      activeConfigs.delete(threadId);
    }
    return result;
  } catch (err) {
    const message = formatAgentError(err);
    const snapshot = await app.getState(threadConfig).catch(() => null);
    const values = (snapshot?.values ?? priorValues) as GraphState;
    const failedRecord = stateToRunRecord(
      {
        ...values,
        trace: [
          ...(values.trace ?? []),
          makeTrace(values.currentStage ?? 'failed', `Resume failed: ${message}`, 'error'),
        ],
      },
      createdAt,
      false,
      message,
    );
    options.onProgress?.(failedRecord);
    return failedRecord;
  }
}

export const runNewsletterAgent = run_newsletter_agent;
export const resumeNewsletterAgent = resume_newsletter_agent;
