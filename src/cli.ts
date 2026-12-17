import { createFreightAgent, priceFor } from './agent.js';
import { getModel } from './llm.js';

const prompt = process.argv.slice(2).join(' ');
if (!prompt) {
  console.error('Usage: pnpm start "Quanto custa enviar 2 kg (30x20x10 cm) de 01310-100 para 20040-020?"');
  process.exit(1);
}

const { model, modelId } = getModel();
const { run } = createFreightAgent({
  model,
  price: priceFor(modelId),
  maxSteps: Number(process.env.AGENT_MAX_STEPS ?? 8),
  budgetUsd: Number(process.env.AGENT_BUDGET_USD ?? 0.01),
});

const report = await run(prompt);
for (const c of report.calls) {
  const status = c.error ? ` -> ERROR ${c.error}` : '';
  console.log(`  step ${c.step} ${c.toolName}(${JSON.stringify(c.input)})${status}`);
}
const fallback = `(no answer: ${report.stopReason}${report.error ? ` - ${report.error}` : ''})`;
console.log(`\n${report.answer?.reply ?? fallback}\n`);
console.log(
  [
    report.stopReason,
    `${report.steps} steps`,
    `${report.inputTokens}+${report.outputTokens} tokens`,
    `$${report.costUsd.toFixed(5)}`,
    `${(report.latencyMs / 1000).toFixed(1)}s`,
  ].join(' | '),
);
