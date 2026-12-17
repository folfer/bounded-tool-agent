// Live eval: runs every task against the configured model and real BrasilAPI.
// Usage: pnpm eval            (EVAL_REPEATS=3 pnpm eval to repeat each task)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createFreightAgent, priceFor } from '../src/agent.js';
import { quote } from '../src/freight.js';
import { getModel } from '../src/llm.js';
import { estimateDistance, fetchCep } from '../src/tools.js';
import { type Expected, scoreRun, summarize, type Task, type TaskResult } from './score.js';

const tasks: Task[] = JSON.parse(readFileSync(new URL('./tasks.json', import.meta.url), 'utf8'));
const repeats = Number(process.env.EVAL_REPEATS ?? 1);

async function oracle(t: Task): Promise<Expected> {
  if (t.kind === 'address') return { city: (await fetchCep(t.cep!))!.city };
  if (t.kind === 'cannot_answer') return {};
  const d = await estimateDistance(t.from!, t.to!);
  const distanceKm = d.distanceKm;
  if (distanceKm === undefined) throw new Error(`oracle failed for ${t.id}: ${d.error}`);
  if (t.kind === 'distance') return { distanceKm };

  const [lengthCm, widthCm, heightCm] = t.dims!;
  const { quotes } = quote({ distanceKm, weightKg: t.weightKg!, lengthCm, widthCm, heightCm });
  const eligible = quotes.filter((q) => q.days <= (t.maxDays ?? Infinity));
  const best = t.pick === 'fastest' ? eligible.sort((a, b) => a.days - b.days || a.priceBRL - b.priceBRL)[0] : eligible[0];
  if (!best) throw new Error(`oracle: no carrier for ${t.id}`);
  return { carrier: best.carrier, priceBRL: Math.round(best.priceBRL * (t.boxes ?? 1) * 100) / 100 };
}

const { model, provider, modelId } = getModel();
const maxSteps = Number(process.env.AGENT_MAX_STEPS ?? 8);
const budgetUsd = Number(process.env.AGENT_BUDGET_USD ?? 0.01);
const { run } = createFreightAgent({ model, price: priceFor(modelId), maxSteps, budgetUsd });

// A laptop that suspends mid-run (lid closed) freezes the event loop and shows up as fake latency or a
// timeout. We watch the gap between 1 s ticks and re-run anything that spanned a host suspend.
async function runUnlessSuspended(prompt: string) {
  for (let attempt = 1; ; attempt++) {
    let last = Date.now();
    let maxGap = 0;
    const tick = setInterval(() => {
      maxGap = Math.max(maxGap, Date.now() - last);
      last = Date.now();
    }, 1000);
    const report = await run(prompt);
    clearInterval(tick);
    if (Math.max(maxGap, Date.now() - last) < 10_000 || attempt === 5) return { report, suspendRetries: attempt - 1 };
    console.log('  host suspended during the run, retrying');
  }
}

const results: (TaskResult & { repeat: number; suspendRetries: number })[] = [];
for (const t of tasks) {
  const expected = await oracle(t).catch(() => oracle(t)); // one retry: BrasilAPI hiccups
  for (let r = 1; r <= repeats; r++) {
    const { report, suspendRetries } = await runUnlessSuspended(t.prompt);
    const res = scoreRun(t, expected, report);
    results.push({ ...res, repeat: r, suspendRetries });
    const flag = res.correct ? 'PASS' : 'FAIL';
    const detail = res.reason ? ` (${res.reason})` : '';
    console.log(`${flag} ${t.id}#${r} ${res.steps} steps $${res.costUsd.toFixed(5)} ${(res.latencyMs / 1000).toFixed(1)}s${detail}`);
  }
}

const summary = summarize(results);
const out = { date: new Date().toISOString(), provider, modelId, maxSteps, budgetUsd, repeats, summary, results };
mkdirSync(new URL('./results/', import.meta.url), { recursive: true });
writeFileSync(new URL('./results/latest.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
console.log(`
| Metric | Value |
|---|---|
| Runs (tasks x repeats) | ${summary.runs} (${tasks.length} x ${repeats}) |
| Final answer accuracy | ${pct(summary.accuracy)} |
| Tool calls: right tool | ${pct(summary.rightToolRate)} of ${summary.toolCalls} |
| Tool calls: valid args | ${pct(summary.validArgsRate)} |
| Tool runtime errors (timeouts, HTTP) | ${summary.toolRuntimeErrors} |
| Required tools called | ${pct(summary.requiredToolsRate)} |
| Avg steps | ${summary.avgSteps.toFixed(2)} |
| Avg cost per run | $${summary.avgCostUsd.toFixed(5)} |
| Total cost | $${summary.totalCostUsd.toFixed(4)} |
| p50 / p95 latency | ${(summary.p50LatencyMs / 1000).toFixed(1)}s / ${(summary.p95LatencyMs / 1000).toFixed(1)}s |
| Share of wall time in tools | ${pct(summary.toolTimeShare)} |
| Stop reasons | ${JSON.stringify(summary.stopReasons)} |
`);
