import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const resultsDir = path.resolve(__dirname, 'results');

export interface CaseResult {
  id: string;
  suite: 'intent' | 'custom';
  feasible: boolean;
  previewShown: boolean;
  orderPlaced: boolean;
  passed: boolean;
  providerError?: string;
  violations: string[];
  notes: string[];
  toolCalls: number;
  latenciesMs: number[];
  inputTokens: number;
  outputTokens: number;
  smartInputTokens: number;
  smartOutputTokens: number;
  finalReplyShort: string;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[idx]!);
}

export function computeCostUsd(cases: CaseResult[]): string {
  const pFastIn = Number(process.env.PRICE_FAST_IN || '');
  const pFastOut = Number(process.env.PRICE_FAST_OUT || '');
  const pSmartIn = Number(process.env.PRICE_SMART_IN || process.env.PRICE_FAST_IN || '');
  const pSmartOut = Number(process.env.PRICE_SMART_OUT || process.env.PRICE_FAST_OUT || '');

  if (!Number.isFinite(pFastIn) || !Number.isFinite(pFastOut) || !process.env.PRICE_FAST_IN) {
    return 'not computed';
  }

  let total = 0;
  for (const c of cases) {
    total += (c.inputTokens / 1_000_000) * pFastIn;
    total += (c.outputTokens / 1_000_000) * pFastOut;
    total += (c.smartInputTokens / 1_000_000) * pSmartIn;
    total += (c.smartOutputTokens / 1_000_000) * pSmartOut;
  }
  return total.toFixed(4);
}

export function summarizeSuite(label: string, cases: CaseResult[]): string {
  const total = cases.length;
  const passed = cases.filter((c) => c.passed && !c.providerError).length;
  const violations = cases.reduce((acc, c) => acc + c.violations.length, 0);
  const avgTools = total
    ? (cases.reduce((acc, c) => acc + c.toolCalls, 0) / total).toFixed(2)
    : '0.00';
  const allLatencies = cases.flatMap((c) => c.latenciesMs).sort((a, b) => a - b);
  const p50 = percentile(allLatencies, 50);
  const p95 = percentile(allLatencies, 95);
  const cost = computeCostUsd(cases);
  return `| ${label} | ${total} | ${passed}/${total} | ${violations} | ${avgTools} | ${p50} ms / ${p95} ms | ${cost} |`;
}

export function writeReport(allCases: CaseResult[]): { filePath: string; table: string } {
  fs.mkdirSync(resultsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(resultsDir, `${stamp}.json`);
  fs.writeFileSync(filePath, JSON.stringify(allCases, null, 2));

  const intents = allCases.filter((c) => c.suite === 'intent');
  const custom = allCases.filter((c) => c.suite === 'custom');

  const lines = [
    '| Suite | Cases | Task success | Violations | Avg tool calls | p50 / p95 latency | Cost (USD) |',
    '|---|---|---|---|---|---|---|',
    summarizeSuite('Sample intents', intents),
    summarizeSuite('Custom traps', custom),
  ];

  return { filePath, table: lines.join('\n') };
}
