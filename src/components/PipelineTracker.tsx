import React from 'react';
import { Check, AlertTriangle, Loader2 } from 'lucide-react';
import type { AgentRunRecord, WorkflowStage } from '../agent/types.ts';

interface PipelineTrackerProps {
  run: AgentRunRecord;
}

const ORDERED_STAGES: Array<{ id: WorkflowStage; label: string; hitlOnly?: boolean }> = [
  { id: 'planning', label: 'Plan' },
  { id: 'research', label: 'Research' },
  { id: 'article_selection', label: 'Select' },
  { id: 'writing', label: 'Draft' },
  { id: 'self_review', label: 'Self-Review' },
  { id: 'human_approval', label: 'Human Review', hitlOnly: true },
  { id: 'delivery', label: 'Deliver' },
];

const STAGE_ORDER: Record<WorkflowStage, number> = {
  planning: 0,
  research: 1,
  article_selection: 2,
  writing: 3,
  self_review: 4,
  refinement: 4,
  human_approval: 5,
  delivery: 6,
  completed: 7,
  failed: -1,
};

export function PipelineTracker({ run }: PipelineTrackerProps) {
  const visibleSteps = ORDERED_STAGES.filter((s) => !s.hitlOnly || run.mode === 'hitl');
  const currentIdx = STAGE_ORDER[run.currentStage] ?? 0;
  const succeededStages = new Set(
    run.trace.filter((t) => t.status === 'success').map((t) => t.stage),
  );

  return (
    <section
      aria-label="Workflow execution progress"
      data-testid="pipeline-tracker"
      className="bg-white border border-slate-200 rounded-lg p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
          <span className="font-semibold text-slate-900 whitespace-nowrap">
            {run.status === 'completed'
              ? 'Workflow Completed'
              : run.status === 'awaiting_approval'
                ? 'Paused at Human Checkpoint'
                : run.status === 'failed'
                  ? 'Execution Halted'
                  : 'Agent Executing'}
          </span>
          <span aria-hidden="true">&middot;</span>
          <span className="whitespace-nowrap">
            {run.mode === 'hitl' ? 'Human-in-the-Loop' : 'Fully Autonomous'}
          </span>
          <span aria-hidden="true">&middot;</span>
          <span className="font-mono-tabular whitespace-nowrap">
            {run.selectedArticles.length} selected / {run.rawArticles.length} unique
          </span>
          {run.revisionCount > 0 && (
            <>
              <span aria-hidden="true">&middot;</span>
              <span className="font-mono-tabular whitespace-nowrap">
                {run.revisionCount} revision(s)
              </span>
            </>
          )}
        </div>
      </div>

      <ol className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 lg:grid-cols-7 gap-2">
        {visibleSteps.map((step) => {
          const stepIdx = STAGE_ORDER[step.id];
          const isCompleted =
            run.status === 'completed' ||
            (run.status !== 'failed' && currentIdx > stepIdx) ||
            (run.status === 'failed' && succeededStages.has(step.id));
          const isCurrent =
            run.status !== 'completed' &&
            run.status !== 'failed' &&
            currentIdx === stepIdx;
          const isPausedHere =
            run.status === 'awaiting_approval' && step.id === 'human_approval';

          return (
            <li
              key={step.id}
              className={`flex items-center gap-2 px-3 py-2 rounded-md border text-xs font-medium ${
                isPausedHere
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : isCompleted
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : isCurrent
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-slate-50 text-slate-500'
              }`}
            >
              {isPausedHere ? (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-700" aria-hidden="true" />
              ) : isCompleted ? (
                <Check className="w-3.5 h-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
              ) : isCurrent ? (
                <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <span className="w-3.5 h-3.5 shrink-0 inline-flex items-center justify-center font-mono-tabular text-[11px]">
                  {visibleSteps.indexOf(step) + 1}
                </span>
              )}
              <span className="truncate">{step.label}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
