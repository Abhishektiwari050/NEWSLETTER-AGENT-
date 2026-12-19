export type ExecutionMode = 'autonomous' | 'hitl';

export type WorkflowStage =
  | 'planning'
  | 'research'
  | 'article_selection'
  | 'writing'
  | 'self_review'
  | 'refinement'
  | 'human_approval'
  | 'delivery'
  | 'completed'
  | 'failed';

export type RunStatus = 'running' | 'awaiting_approval' | 'completed' | 'failed';

export interface ResearchPlan {
  topicFocus: string;
  targetAudience: string;
  searchQueries: string[];
  selectionCriteria: string[];
  tone: string;
  targetArticleCount: number;
}

export interface RawArticle {
  id: string;
  title: string;
  url: string;
  sourceName: string;
  sourceProvider: 'hackernews' | 'google_news' | 'arxiv' | 'gemini_search' | 'custom';
  publishedAt?: string;
  snippet: string;
  fullText?: string;
  author?: string;
  scoreHint?: number;
}

export interface SelectedArticle extends RawArticle {
  relevanceScore: number;
  selectionReason: string;
}

export interface NewsletterArticleItem {
  title: string;
  summary: string;
  keyTakeaway: string;
  sourceName: string;
  url: string;
  publishedAt?: string;
}

export interface NewsletterDraft {
  subject: string;
  title: string;
  subtitle?: string;
  introduction: string;
  articles: NewsletterArticleItem[];
  limitationNote?: string;
  closing: string;
  generatedAt: string;
}

export interface CritiqueDimension {
  name: string;
  score: number;
  feedback: string;
}

export interface ReviewCritique {
  passed: boolean;
  overallScore: number;
  dimensions: CritiqueDimension[];
  issues: string[];
  revisionInstructions: string;
  revisionNumber: number;
}

export interface DeliveryArtifact {
  newsletterId: string;
  subject: string;
  htmlPath: string;
  markdownPath: string;
  jsonPath: string;
  htmlContent: string;
  markdownContent: string;
  deliveredAt: string;
  recipientSummary: string;
}

export interface TraceEvent {
  id: string;
  timestamp: string;
  stage: WorkflowStage;
  message: string;
  toolName?: string;
  detail?: string;
  status: 'info' | 'success' | 'warning' | 'error';
}

export interface HumanDecision {
  action: 'approve' | 'revise';
  feedback?: string;
}

export interface AgentRunRecord {
  runId: string;
  threadId: string;
  goal: string;
  mode: ExecutionMode;
  status: RunStatus;
  currentStage: WorkflowStage;
  plan?: ResearchPlan;
  rawArticles: RawArticle[];
  selectedArticles: SelectedArticle[];
  duplicatesRemoved: number;
  providerErrors: string[];
  insufficientResearch: boolean;
  draft?: NewsletterDraft;
  critiqueHistory: ReviewCritique[];
  revisionCount: number;
  humanFeedbackHistory: string[];
  delivery?: DeliveryArtifact;
  trace: TraceEvent[];
  error?: string;
  createdAt: string;
  updatedAt: string;
}
