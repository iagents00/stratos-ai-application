// The few Marketing API calls the campaign agent needs. It reads campaigns and switches one on or off:
// it cannot create, edit budgets, change audiences or delete.

const VERSION = 'v26.0';
const DAY = 86_400_000;
const MAX_PAGES = 4;
// Meta counts these currencies in whole units; every other one, in cents.
const WHOLE_UNITS = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);
const LIST_FIELDS = 'id,name,account_id,status,effective_status,daily_budget,lifetime_budget,stop_time';
const AD_FIELDS = 'id,name,status,effective_status';
const SET_FIELDS = 'id,name,status,effective_status,daily_budget,lifetime_budget,budget_remaining,start_time,end_time';
const DETAIL_FIELDS = `id,name,account_id,objective,status,effective_status,daily_budget,lifetime_budget,budget_remaining,start_time,stop_time,issues_info,adsets.limit(100){${SET_FIELDS},ads.limit(100){${AD_FIELDS}}}`;

export function formatMoney(minor, currency) {
  const amount = Number(minor) / (WHOLE_UNITS.has(currency) ? 1 : 100);
  return `${currency} ${new Intl.NumberFormat('es-MX', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(amount)}`;
}
export const toMinor = (amount, currency) => Math.round(Number(amount) * (WHOLE_UNITS.has(currency) ? 1 : 100));

export function metaAds({ token, account, fetcher = fetch, version = VERSION }) {
  const call = async (path, { method = 'GET', params = {} } = {}) => {
    const url = new URL(`https://graph.facebook.com/${version}/${path}`);
    if (method === 'GET') for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    const response = await fetcher(url.toString(), {
      method,
      // In a header, so the token never lands in a logged address.
      headers: { Authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(params) } : {}),
      signal: AbortSignal.timeout(12_000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.error) {
      const error = data?.error ?? {};
      throw Object.assign(new Error('Meta rejected the request'), { name: 'MetaError', status: response.status, code: error.code ?? null,
        subcode: error.error_subcode ?? null, detail: String(error.error_user_msg || error.message || '').slice(0, 300) });
    }
    return data;
  };
  // A token can reach several accounts. Only the company's own one is ever touched.
  const own = campaign => {
    if (String(campaign?.account_id) !== String(account)) throw Object.assign(new Error('Campaign from another account'), { name: 'MetaError', code: 'other_account' });
    return campaign;
  };
  return {
    account: () => call(`act_${account}`, { params: { fields: 'id,name,currency,account_status,timezone_name' } }),
    async list() {
      const campaigns = [];
      let after = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const data = await call(`act_${account}/campaigns`, { params: { fields: LIST_FIELDS, limit: '50',
          effective_status: JSON.stringify(['ACTIVE', 'PAUSED', 'IN_PROCESS', 'WITH_ISSUES']), ...(after ? { after } : {}) } });
        campaigns.push(...(data.data ?? []));
        after = data.paging?.next ? data.paging?.cursors?.after : null;
        if (!after) return { campaigns, partial: false };
      }
      return { campaigns, partial: true };
    },
    detail: async id => own(await call(id, { params: { fields: DETAIL_FIELDS } })),
    state: async id => own(await call(id, { params: { fields: 'id,account_id,status,effective_status' } })),
    // rehearsal=true: Meta runs every validation and saves nothing.
    setStatus: (id, status, { rehearsal }) => call(id, { method: 'POST', params: { status, ...(rehearsal ? { execution_options: ['validate_only'] } : {}) } }),
  };
}

const number = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);
const time = value => { const at = Date.parse(String(value ?? '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2')); return Number.isNaN(at) ? null : at; };

// Money for a total budget is spread over the days it has left; under one day it could go out in one.
function perDay(remaining, start, end, now) {
  return Math.ceil(remaining / Math.max(1, (end - Math.max(now, start ?? now)) / DAY));
}

// Pure arithmetic over what Meta returned: what would start running and the most it is set to spend per day.
export function reviewCampaign({ campaign, account, config, now = new Date(), limit = null }) {
  const at = now.getTime(), blockers = [], warnings = [];
  const currency = account.currency;
  const sets = campaign.adsets?.data ?? [];
  const running = sets.filter(set => set.status === 'ACTIVE' && !(time(set.end_time) !== null && time(set.end_time) <= at));
  const ads = running.flatMap(set => set.ads?.data ?? []).filter(ad => ad.status === 'ACTIVE');
  const usable = ads.filter(ad => !['DISAPPROVED', 'ARCHIVED', 'DELETED', 'WITH_ISSUES'].includes(ad.effective_status));
  if (account.account_status !== 1) blockers.push('La cuenta publicitaria no está activa en Meta. Revisa pagos o restricciones en el Administrador de anuncios.');
  if (currency !== config.currency) blockers.push(`La cuenta está en ${currency} y el límite se configuró en ${config.currency}.`);
  if (campaign.adsets?.paging?.next || sets.some(set => set.ads?.paging?.next)) blockers.push('Tiene demasiados conjuntos o anuncios para revisarlos completos desde aquí.');
  if (campaign.effective_status === 'WITH_ISSUES' || campaign.issues_info?.length) blockers.push('Meta reporta un problema en esta campaña. Hay que resolverlo en el Administrador de anuncios.');
  if (!running.length) blockers.push('No tiene ningún conjunto de anuncios encendido y vigente, así que no se mostraría nada.');
  else if (!usable.length) blockers.push('No tiene ningún anuncio encendido y aprobado, así que no se mostraría nada.');

  const starts = running.map(set => time(set.start_time)).filter(value => value !== null);
  const ends = running.map(set => time(set.end_time));
  const open = ends.some(end => end === null);
  const lastEnd = open || !ends.length ? null : Math.max(...ends);
  const firstStart = starts.length ? Math.min(...starts) : null;
  let daily = 0, unknown = false;
  const add = (budget, start, end) => {
    if (number(budget.daily_budget)) daily += number(budget.daily_budget);
    else if (number(budget.lifetime_budget) && end !== null) daily += perDay(number(budget.budget_remaining) || number(budget.lifetime_budget), start, end, at);
    else unknown = true;
  };
  if (number(campaign.daily_budget) || number(campaign.lifetime_budget)) add(campaign, firstStart, time(campaign.stop_time) ?? lastEnd);
  else for (const set of running) add(set, time(set.start_time), time(set.end_time));
  if (running.length) {
    if (unknown || !daily) blockers.push('No pude calcular cuánto gastaría al día con su presupuesto actual.');
    else if (daily > config.max_daily_minor) blockers.push(`Gastaría hasta ${formatMoney(daily, currency)} al día y tu límite por campaña es ${formatMoney(config.max_daily_minor, config.currency)}.`);
    else if (limit !== null && daily > limit) blockers.push(`Está configurada para gastar ${formatMoney(daily, currency)} al día, más de los ${formatMoney(limit, currency)} que me dijiste. Cambia el presupuesto en el Administrador de anuncios y vuelve a pedírmelo.`);
    if (open) warnings.push('No tiene fecha de fin: sigue gastando hasta que la pauses.');
    if (firstStart !== null && firstStart > at) warnings.push('Empieza en la fecha programada, no en este momento.');
    if (usable.some(ad => ['PENDING_REVIEW', 'IN_PROCESS', 'PREAPPROVED'].includes(ad.effective_status))) warnings.push('Hay anuncios que Meta todavía está revisando.');
  }
  return { blockers, warnings, daily: unknown ? null : daily, end: lastEnd, start: firstStart, sets: running.length, ads: usable.length };
}

// What the person said yes to. If anything here changes before the tap, the yes no longer applies.
export async function fingerprint(campaign, action) {
  const set = ({ id, status, daily_budget, lifetime_budget, start_time, end_time, ads }) =>
    [id, status, daily_budget ?? '', lifetime_budget ?? '', start_time ?? '', end_time ?? '', (ads?.data ?? []).map(ad => [ad.id, ad.status]).sort()];
  const content = JSON.stringify([action, campaign.id, campaign.status, campaign.name, campaign.objective ?? '', campaign.daily_budget ?? '', campaign.lifetime_budget ?? '', campaign.stop_time ?? '',
    (campaign.adsets?.data ?? []).map(set).sort((a, b) => (a[0] < b[0] ? -1 : 1))]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
