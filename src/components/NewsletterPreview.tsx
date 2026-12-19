import React, { useMemo, useState } from 'react';
import { Check, Code, Copy, Download, Eye, FileText, MailCheck } from 'lucide-react';
import { renderNewsletterHtml, renderNewsletterMarkdown } from '../agent/render.ts';
import type { AgentRunRecord } from '../agent/types.ts';

interface NewsletterPreviewProps {
  run: AgentRunRecord;
}

type PreviewFormat = 'rendered' | 'markdown' | 'html';

function displayRelativePath(rawPath: string): string {
  const marker = 'output/newsletters/';
  const idx = rawPath.indexOf(marker);
  if (idx !== -1) return rawPath.slice(idx);
  const parts = rawPath.split('/');
  return parts[parts.length - 1] ?? rawPath;
}

export function NewsletterPreview({ run }: NewsletterPreviewProps) {
  const [viewFormat, setViewFormat] = useState<PreviewFormat>('rendered');
  const [copiedTarget, setCopiedTarget] = useState<'subject' | 'body' | null>(null);

  const htmlOutput = useMemo(() => {
    if (run.delivery?.htmlContent) return run.delivery.htmlContent;
    if (run.draft) return renderNewsletterHtml(run.draft);
    return '';
  }, [run.delivery, run.draft]);

  const markdownOutput = useMemo(() => {
    if (run.delivery?.markdownContent) return run.delivery.markdownContent;
    if (run.draft) return renderNewsletterMarkdown(run.draft);
    return '';
  }, [run.delivery, run.draft]);

  const copyText = async (target: 'subject' | 'body', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      setTimeout(() => {
        setCopiedTarget((curr) => (curr === target ? null : curr));
      }, 1800);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  };

  if (!run.draft) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center">
        <p className="text-sm font-medium text-slate-700">
          {run.status === 'running'
            ? 'The agent is researching and drafting the newsletter...'
            : 'No newsletter draft has been generated for this run yet.'}
        </p>
      </div>
    );
  }

  const bodyToCopy = viewFormat === 'html' ? htmlOutput : markdownOutput;
  const copyLabel = viewFormat === 'html' ? 'Copy HTML' : 'Copy Markdown';

  return (
    <div className="space-y-4">
      {run.delivery && (
        <div
          data-testid="delivery-confirmation"
          className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-xs text-emerald-950">
            <MailCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <div className="font-semibold">
                Simulated Delivery Saved &middot; {run.delivery.recipientSummary}
              </div>
              <div className="text-emerald-800 font-mono-tabular mt-0.5 break-all">
                Saved files: {displayRelativePath(run.delivery.htmlPath)} &amp;{' '}
                {displayRelativePath(run.delivery.markdownPath)}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href={`/api/runs/${encodeURIComponent(run.runId)}/download/html`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download HTML
            </a>
            <a
              href={`/api/runs/${encodeURIComponent(run.runId)}/download/md`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download Markdown
            </a>
          </div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-500">Email Subject</div>
            <div className="flex items-center gap-2 min-w-0">
              <div className="text-sm font-semibold text-slate-900 truncate">
                {run.draft.subject}
              </div>
              <button
                type="button"
                aria-label="Copy subject line"
                onClick={() => void copyText('subject', run.draft!.subject)}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:text-slate-900 rounded border border-slate-200 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                {copiedTarget === 'subject' ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-700" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" aria-hidden="true" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void copyText('body', bodyToCopy)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {copiedTarget === 'body' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  {copyLabel}
                </>
              )}
            </button>

            <div
              role="group"
              aria-label="Newsletter output format"
              className="inline-flex items-center p-1 bg-slate-100 rounded-md border border-slate-200 shrink-0"
            >
              <button
                type="button"
                aria-pressed={viewFormat === 'rendered'}
                onClick={() => setViewFormat('rendered')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                  viewFormat === 'rendered' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                Preview
              </button>
              <button
                type="button"
                aria-pressed={viewFormat === 'markdown'}
                onClick={() => setViewFormat('markdown')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                  viewFormat === 'markdown' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                Markdown
              </button>
              <button
                type="button"
                aria-pressed={viewFormat === 'html'}
                onClick={() => setViewFormat('html')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                  viewFormat === 'html' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                <Code className="w-3.5 h-3.5" aria-hidden="true" />
                HTML
              </button>
            </div>
          </div>
        </div>

        {viewFormat === 'rendered' ? (
          <iframe
            title="Rendered newsletter preview"
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            srcDoc={htmlOutput}
            className="w-full h-[680px] bg-slate-50 border-0"
          />
        ) : viewFormat === 'markdown' ? (
          <pre className="p-5 text-xs font-mono-tabular text-slate-800 whitespace-pre-wrap leading-relaxed overflow-x-auto max-h-[680px]">
            {markdownOutput}
          </pre>
        ) : (
          <pre className="p-5 text-xs font-mono-tabular text-slate-800 whitespace-pre-wrap leading-relaxed overflow-x-auto max-h-[680px]">
            {htmlOutput}
          </pre>
        )}
      </div>
    </div>
  );
}
