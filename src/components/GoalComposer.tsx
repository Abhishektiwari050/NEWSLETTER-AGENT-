import React from 'react';
import { Play, ShieldCheck, Zap } from 'lucide-react';
import type { ExecutionMode } from '../agent/types.ts';

interface GoalComposerProps {
  goal: string;
  mode: ExecutionMode;
  isSubmitting: boolean;
  validationError: string | null;
  onGoalChange: (value: string) => void;
  onModeChange: (mode: ExecutionMode) => void;
  onSubmit: (e: React.FormEvent) => void;
}

const PRESET_GOALS = [
  'Create a weekly newsletter on latest AI agent news and send it to our subscribers.',
  'Compile a technical briefing on multi-agent orchestration frameworks, MCP servers, and tool-use benchmarks.',
  'Summarize recent breakthroughs in open-weights reasoning models and coding agents for engineering leads.',
];

export function GoalComposer({
  goal,
  mode,
  isSubmitting,
  validationError,
  onGoalChange,
  onModeChange,
  onSubmit,
}: GoalComposerProps) {
  return (
    <section
      aria-labelledby="composer-heading"
      className="bg-white border border-slate-200 rounded-lg p-5 sm:p-6"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
        <div>
          <h1 id="composer-heading" className="text-lg font-semibold text-slate-900">
            Autonomous Newsletter Workflow
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Define an editorial goal. The LangGraph agent plans queries, researches live sources, drafts, self-critiques, and delivers.
          </p>
        </div>
      </div>

      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <div>
          <label htmlFor="goal-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
            Newsletter Goal
          </label>
          <textarea
            id="goal-input"
            rows={3}
            value={goal}
            onChange={(e) => onGoalChange(e.target.value)}
            placeholder="e.g., Create a weekly newsletter on latest AI agent news and send it to our subscribers."
            className="w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
          />
          {validationError && (
            <p role="alert" className="mt-1.5 text-xs font-medium text-red-700">
              {validationError}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500 font-medium">Examples:</span>
          {PRESET_GOALS.map((preset, idx) => (
            <button
              key={preset}
              type="button"
              onClick={() => onGoalChange(preset)}
              className="text-left text-slate-700 hover:text-slate-900 underline decoration-slate-300 underline-offset-2 hover:decoration-slate-900 transition-colors"
            >
              Preset {idx + 1}
            </button>
          ))}
        </div>

        <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <span className="text-xs font-semibold text-slate-700">Execution Mode</span>
            <div
              role="group"
              aria-label="Execution mode"
              className="inline-flex items-center p-1 bg-slate-100 rounded-md border border-slate-200"
            >
              <button
                type="button"
                aria-pressed={mode === 'autonomous'}
                onClick={() => onModeChange('autonomous')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'autonomous'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                Fully Autonomous
              </button>
              <button
                type="button"
                aria-pressed={mode === 'hitl'}
                onClick={() => onModeChange('hitl')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  mode === 'hitl'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                Human-in-the-Loop
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
          >
            <Play className="w-4 h-4" aria-hidden="true" />
            {isSubmitting ? 'Starting Agent...' : 'Run Newsletter Agent'}
          </button>
        </div>
      </form>
    </section>
  );
}
