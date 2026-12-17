import { DEEPSEEK_API_RATES, DEEPSEEK_MODEL_ALIASES, DEEPSEEK_MODELS } from "../../../shared/deepseekModels.js";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 3 });

/** Core records peak USD per thousand tokens. DeepSeek quotes per million. */
export function DeepSeekLimits({ model, showCost }: { model: string | null; showCost: boolean }) {
  const entry = DEEPSEEK_MODELS.find(row => row.model === model)
    ?? (DEEPSEEK_MODEL_ALIASES.some(row => row.model === model) ? DEEPSEEK_MODELS[0] : undefined);
  if (!entry) return null;
  const rates = DEEPSEEK_API_RATES[entry.model];
  const rows = [
    ["Uncached input", rates.inputUsdPer1K],
    ["Cached input", rates.cachedInputUsdPer1K],
    ["Output", rates.outputUsdPer1K],
  ] as const;
  return <details className="tcore-model-usage">
    <summary>DeepSeek {showCost ? "limits and rates" : "limits"} <span>{entry.maxOutputTokensUpperLimit.toLocaleString("en-US")} max output</span></summary>
    <p className="tcore-note">Core requests {entry.maxOutputTokens.toLocaleString("en-US")} output tokens by default.</p>
    {showCost && <>
      <table className="tcore-deepseek-rates">
        <thead><tr><th scope="col">Per million tokens</th><th scope="col">Peak</th><th scope="col">Off-peak</th></tr></thead>
        <tbody>{rows.map(([label, rate]) => {
          const peak = rate * 1000;
          return <tr key={label}><th scope="row">{label}</th><td>{usd.format(peak)}</td><td>{usd.format(peak / 2)}</td></tr>;
        })}</tbody>
      </table>
      <p className="tcore-note">Peak hours are weekdays from 01:00 to 04:00 and 06:00 to 10:00 UTC. All other hours and Chinese public holidays cost half.</p>
    </>}
  </details>;
}
