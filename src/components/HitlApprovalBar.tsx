import React, { useState } from 'react';
import { CheckCircle2, MessageSquareWarning } from 'lucide-react';

interface HitlApprovalBarProps {
  isSubmitting: boolean;
  onApprove: () => Promise<void>;
  onRequestChanges: (feedback: string) => Promise<void>;
}

export function HitlApprovalBar({
  isSubmitting,
  onApprove,
  onRequestChanges,
}: HitlApprovalBarProps) {
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState<string | null>(null);

  const handleRequestChanges = async () => {
    const trimmed = feedback.trim();
    if (!trimmed) {
      setError('Enter specific revision notes before requesting changes.');
      return;
    }
    setError(null);
    await onRequestChanges(trimmed);
    setFeedback('');
  };

  return (
    <section
      aria-labelledby="hitl-heading"
      data-testid="hitl-approval-panel"
      className="bg-amber-50 border border-amber-300 rounded-lg p-5 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h2 id="hitl-heading" className="text-sm font-semibold text-amber-950">
            Human Approval Checkpoint
          </h2>
          <p className="text-xs text-amber-900 mt-0.5">
            The LangGraph agent paused before simulated delivery. Review the draft and critique below, then approve or request targeted changes.
          </p>
        </div>
      </div>

      <div>
        <label htmlFor="hitl-feedback" className="block text-xs font-semibold text-amber-950 mb-1">
          Editorial Feedback (required when requesting changes)
        </label>
        <textarea
          id="hitl-feedback"
          rows={2}
          value={feedback}
          onChange={(e) => {
            setFeedback(e.target.value);
            if (error) setError(null);
          }}
          placeholder="e.g., Tighten the introduction and emphasize developer benchmarks in article 2."
          className="w-full rounded-md border border-amber-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
        />
        {error && (
          <p role="alert" className="mt-1 text-xs font-medium text-red-700">
            {error}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={isSubmitting}
          onClick={() => void onApprove()}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
        >
          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
          {isSubmitting ? 'Processing...' : 'Approve & Deliver'}
        </button>
        <button
          type="button"
          disabled={isSubmitting}
          onClick={() => void handleRequestChanges()}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
        >
          <MessageSquareWarning className="w-3.5 h-3.5" aria-hidden="true" />
          Request Changes
        </button>
      </div>
    </section>
  );
}
