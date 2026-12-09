// The first model reasons about the conversation. The second has its own quota,
// so a saturated or retired model does not leave the person without an answer.
// gpt-4.1 and gpt-4o-mini shut down on 2027-01-14. On the live batteries (115 dictations)
// gpt-5.4-mini matched them within 3 cases at the same speed; gpt-6-luna is cheaper but dropped dates.
export const MODELS = ['gpt-5.4-mini', 'gpt-6-luna'];

// GPT-5 and later reason before answering: they take an effort level instead of a temperature.
// «model:effort» picks the level; planning needs a quick, exact answer, so the default is none.
export function modelRequest(entry) {
  const [model, effort] = String(entry).split(':');
  return /^gpt-(?:[5-9]|\d{2})/.test(model) ? { model, reasoning: { effort: effort || 'none' } } : { model, temperature: 0 };
}

// Weekday and local date prevent the model from deriving "el lunes" from a UTC string.
export function localNow(now, timezone) {
  const zone = timezone || 'America/Cancun';
  return {
    ahora: now.toISOString(),
    ahora_local: new Intl.DateTimeFormat('es-MX', { timeZone: zone, dateStyle: 'full', timeStyle: 'short', hourCycle: 'h23' }).format(now),
    proximos_dias: Array.from({ length: 8 }, (_, day) => {
      const date = new Date(now.getTime() + day * 86_400_000);
      return new Intl.DateTimeFormat('es-MX', { timeZone: zone, weekday: 'long' }).format(date) + ' '
        + new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(date);
    }),
  };
}

// Planning has no CRM effects, so every attempt can be repeated safely.
export async function askModel({ key, format, instructions, input, maxTokens, timeout = 16_000, models = MODELS, fetcher = fetch, wait = ms => new Promise(r => setTimeout(r, ms)) }) {
  let failure;
  for (const [index, model] of models.entries()) {
    if (index) await wait(400);
    let response;
    try {
      response = await fetcher('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(timeout),
        body: JSON.stringify({ ...modelRequest(model), store: false, max_output_tokens: maxTokens, instructions, text: { format }, input: JSON.stringify(input) }),
      });
      if (response.status === 401) throw Object.assign(new Error('Model key rejected'), { status: 401, final: true });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        const code = detail?.error?.code ?? detail?.error?.type ?? null;
        // An exhausted balance affects every model of the account: trying another one only adds delay.
        if (code === 'insufficient_quota' || code === 'credit_balance_exhausted') throw Object.assign(new Error('Model quota exhausted'), { status: 429, code, quota: true, final: true, planning: true });
        throw Object.assign(new Error('Model unavailable'), { status: response.status, code });
      }
      const data = await response.json();
      const output = (data.output ?? []).flatMap(item => item.content ?? []).find(item => item.type === 'output_text')?.text;
      if (data.status !== 'completed' || !output) throw new Error('Model returned an incomplete response');
      return JSON.parse(output);
    } catch (error) {
      if (error.final) throw error;
      console.warn('Copilot model attempt failed', model, error.status ?? error.name, error.code ?? '');
      failure = error;
    }
  }
  throw Object.assign(failure, { planning: true });
}
