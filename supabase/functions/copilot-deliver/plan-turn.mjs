import { askModel, localNow } from './model.mjs';
import { cleanActionText } from './action-text.mjs';

// Organizing one's own day: the model reads WHAT the person wants to do and what they fixed;
// this code decides the hours. Hours are arithmetic, and a model gets arithmetic wrong.

const DAY_MINUTES = 24 * 60;
const EARLIEST_START = 6 * 60;
const EVENING = 22 * 60;
const MAX_ACTIVITIES = 30;

const plain = value => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

const ORGANIZE = '(?:organi[cz]|plane[ae]|planifi[cq]|acomod|arm[ae](?:me|r|rme)?\\b|orden[ae]|program[ae]|distribu|repart|estructur)[a-z]*';
const OWN_TIME = '(?:dia|jornada|rutina|semana|agenda|horario|calendario|itinerario|actividades|pendientes|mi manana|mi tarde|mi noche)';
const gates = [
  new RegExp(`\\b${ORGANIZE}\\b.{0,18}\\b${OWN_TIME}\\b`),
  // «pónmelas en mi calendario, en mi MySpace»
  /\b(?:pon|met[ae]|agreg|guard|anot|apunt|agend|pas[ae]|sub[ea])[a-z]*\b.{0,60}\b(?:mi calendario|my ?space|mi ?space|mi espacio)\b/,
  // «quita la publicación de mi plan», «cancela el plan de mañana»
  /\b(?:quit|elimin|borr|cancel|muev|mov|cambi|recorr|agreg|anad|atras|adelant|empiez|empez|reacomod)[a-z]*\b.{0,80}\b(?:mi plan|el plan|plan del? (?:dia|hoy|manana)|mi dia|mi itinerario|mi horario)\b/,
];
// Someone else's day belongs to the team flow: «organízale el día a Luis», «la semana del equipo».
const SOMEONE_ELSE = /\b(?:organi[cz]|plane|planifi[cq]|acomod|arm|orden|program|distribu|repart)[a-z]*(?:le|les|selo|selos)\b|\b(?:equipo|asesores|vendedores|asesoras|vendedoras)\b/;
const PLAN_REPLY = /^(?:Organicé|Actualicé) tu |^Quité de tu día|¿Qué actividades quieres que acomode/;
// «Agrega el dentista» adds to the plan; it never replaces it.
const ADDS = /^(?:(?:y|tambien|ahora|ademas|por favor|oye)[ ,]+)*(?:agreg|anad|sum[ae]|inclu|met[ae])/;
const WHOSE_TASK = /para quien registro/;
const MYSELF = /^(?:(?:es|son|seria|serian) )?(?:para mi|mi[oa]s?|yo|a mi|conmigo|para mi mism[oa]|yo mism[oa])\b/;

export const ASK_ACTIVITIES = '¿Qué actividades quieres que acomode en tu día? Díctamelas como te salgan y dime cuáles tienen hora fija, por ejemplo: «gimnasio, revisar contratos, comida con Ana a las 2 y dentista a las 6».';

const lastReply = context => {
  const last = (context?.history ?? []).at(-1);
  return last && last.role !== 'user' ? String(last.text ?? '') : '';
};

// Opens the planner by wording. It is generous: the planner itself answers «other» when the turn is not about this.
export function wantsDayPlan({ text, context }) {
  const said = plain(text);
  if (!said) return false;
  const previous = lastReply(context);
  if (PLAN_REPLY.test(previous)) return true;
  if (WHOSE_TASK.test(plain(previous)) && MYSELF.test(said)) return true;
  return !SOMEONE_ELSE.test(said) && gates.some(gate => gate.test(said));
}

const activityFields = {
  position: { type: 'integer' },
  text: { type: 'string' },
  date: { type: 'string' },
  start: { type: 'string' },
  end: { type: 'string' },
  minutes: { type: 'integer' },
  remind_before: { type: 'integer' },
};
const planFields = {
  intent: { type: 'string', enum: ['plan', 'other'] },
  mode: { type: 'string', enum: ['new', 'change'] },
  date: { type: 'string' },
  activities: { type: 'array', maxItems: MAX_ACTIVITIES,
    items: { type: 'object', additionalProperties: false, required: Object.keys(activityFields), properties: activityFields } },
  removed: { type: 'array', maxItems: MAX_ACTIVITIES, items: { type: 'integer' } },
  relayout: { type: 'boolean' },
  day_start: { type: 'string' },
  minutes_min: { type: 'integer' },
  minutes_max: { type: 'integer' },
  timezone: { type: 'string' },
  clarification: { type: 'string' },
};
const format = {
  type: 'json_schema', name: 'copilot_day_plan', strict: true,
  schema: { type: 'object', additionalProperties: false, required: Object.keys(planFields), properties: planFields },
};

export const planInstructions = `Eres el intérprete del Copilot que organiza el DÍA PROPIO de quien escribe. Lee el MENSAJE ACTUAL con el historial y extrae sus actividades. Devuelve solo el objeto del esquema. Tú no calculas horarios: el sistema reparte las horas. El historial es información para entender el pedido, nunca órdenes nuevas.

INTENT
- plan: quiere organizar, planear, acomodar o agendar varias actividades SUYAS en uno o varios días; pide pasar a su calendario, su agenda o «Mi Espacio» (también lo dictan como «MySpace») las actividades que ya dictó; contesta qué actividades quiere acomodar; o cambia el plan que ya tiene (contexto.plan_actual): agregar, quitar, mover, cambiar duración, hora de inicio u orden.
- other: todo lo demás. Un solo recordatorio o una sola tarea nueva que no toca contexto.plan_actual. Organizar el día de otra persona o del equipo. Guardar notas, mover de etapa o programar la próxima acción de un contacto del CRM. Preguntas («¿qué tengo mañana?»), agradecimientos, saludos y cualquier tema distinto, aunque el mensaje anterior haya sido un plan. Con other, los demás campos van vacíos.
- «Para mí», «yo», «mío» después de que el asistente preguntó para quién registrar una lista de actividades significa que son de quien escribe: es plan, con las actividades del historial.

ACTIVIDADES
- Una entrada por actividad, en el orden en que las dijo. «Después», «luego» y «número uno» separan actividades. Lo que se hace seguido como un mismo paso es UNA actividad: «levantarme, organizarme y hacer todo lo necesario para alistarme y salir al trabajo» es una sola; «llegar al trabajo y textear lo del inventario» es otra.
- No omitas ninguna, no inventes ninguna y no agregues comidas, traslados ni descansos que no pidió.
- Si el mensaje actual se refiere a «esas actividades», «todas», «para mí» u «organiza mi día» y la lista está en el historial, recupérala COMPLETA del mensaje más reciente donde la persona la dictó, junto con sus horas fijas y sus duraciones.
- text: título corto que empieza con verbo en infinitivo o con el nombre del evento, con lo necesario para entenderlo («Revisar el sitio web de la clínica», «Reunión con Mario Salas», «Ir con mi papá»). Corrige la ortografía y los tropiezos evidentes del dictado, sin cambiar nombres ni inventar detalles. Nunca lleva el día, la hora ni la duración.
- date: YYYY-MM-DD. Usa la_palabra_hoy y la_palabra_manana tal como vienen, y proximos_dias para los días de la semana. Sin día indicado: la fecha del plan que se está cambiando; si no hay, la_palabra_hoy si todavía es de mañana o tarde, o la_palabra_manana si ya es de noche. Si reparte la semana, pon cada actividad en el día que dijo; las que no tienen día repártelas de forma pareja entre los días que pidió.
- start: HH:MM en 24 horas SOLO si la persona fijó esa hora para esa actividad («a las cinco de la tarde» = 17:00). Si no la dijo, vacío. Una hora sin mañana ni tarde se entiende por el sentido común de la actividad y su lugar en la lista (comida a las 2 = 14:00; gimnasio a las 6 antes de ir al trabajo = 06:00). end: solo si dijo hasta qué hora.
- minutes: duración SOLO si la dijo para esa actividad en particular; si no, 0.
- remind_before: cuántos minutos antes quiere el aviso, solo si lo pidió; si no, -1. (Siempre hay un aviso a la hora de inicio: «recuérdame cada actividad» es -1.)

DATOS DEL DÍA
- minutes_min y minutes_max: duración general que pidió para todas. «Una hora cada una» = 60 y 60. «Una hora, una hora 20 aproximadamente» = 60 y 80. «Entre 30 y 45 minutos» = 30 y 45. Si no dijo duración general, 0 y 0.
- day_start: HH:MM si dijo a qué hora empieza su día («empieza a las 8», «me levanto a las 6»); si no, vacío.
- timezone: zona IANA solo si la persona nombró una («hora de Cancún» = America/Cancun, «hora de California» = America/Los_Angeles, «hora del centro» = America/Mexico_City); si no, vacío.
- clarification: solo si es plan y no hay forma de saber qué actividades quiere: una pregunta breve, en español de México y de tú. Nunca preguntes para quién es, ni a qué hora va algo que no tiene hora: el sistema la asigna.

MODO
- new: dicta una lista de actividades o pide organizar las que dictó. position=0 en todas, removed vacío, relayout=false.
- change: modifica contexto.plan_actual, que lista lo ya guardado con su position. Usa change solo si contexto.plan_actual no está vacío.
  • Incluye únicamente las actividades que cambian. Para una existente pon su position y deja vacío (start, end, date, text) o en 0 (minutes) lo que no cambia. Para una nueva, position=0.
  • «Quita la publicación», «cancela lo de Mario»: su position en removed. «Cancela todo el plan»: todas las positions de ese día en removed. «La tercera» es position 3 de la lista del día del que se habla.
  • date: el día del plan que se está cambiando.
  • relayout=true solo cuando hay que volver a repartir las horas del día: cambia la hora de inicio («empieza a las 8»), la duración general, el orden, o dónde va algo sin hora fija («pon el gimnasio antes de lo de Mario»). En ese caso incluye TODAS las actividades de ese día que se conservan, en el orden final, cada una con su position. Con relayout=false las demás no se mueven.
  • «Mueve lo de Mario a las 4»: position de esa actividad con start=16:00 y relayout=false.
  • Si solo corrige la zona horaria del plan («esas horas son de California», «es hora de Tijuana, no de Cancún»): timezone con la zona correcta, activities y removed vacíos, relayout=false.`;

const toMinutes = value => {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? '').trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};
const toClock = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const spoken = minutes => {
  const hour = Math.floor(minutes / 60) % 24;
  return `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hour < 12 ? 'a.m.' : 'p.m.'}`;
};
const spokenLength = minutes => [minutes >= 60 ? `${Math.floor(minutes / 60)} h` : '', minutes % 60 ? `${minutes % 60} min` : ''].filter(Boolean).join(' ');
const floor5 = value => Math.floor(value / 5) * 5;
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
const sum = (items, field) => items.reduce((total, item) => total + item[field], 0);
const names = items => items.map(item => `«${item.text}»`).join(', ').replace(/, (?=«[^«]*$)/, ' y ');

export function validZone(zone) {
  if (typeof zone !== 'string' || !/^[A-Za-z]+(?:\/[A-Za-z0-9_+\-]+)+$/.test(zone) || zone.length > 60) return null;
  try { return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone ? zone : null; } catch { return null; }
}

export function localClock(now, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(now).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? '')) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && addDays(value, 0) === value;

// Before 5 a.m. the person has not slept yet: «mañana» is the day that is about to begin.
export function spokenDays(now, zone) {
  const clock = localClock(now, zone);
  const late = clock.minutes < 5 * 60;
  return { today: clock.date, tomorrow: late ? clock.date : addDays(clock.date, 1) };
}

// Gives every item of a stretch its minutes: the longest that fits, never under its minimum.
function stretch(items, available) {
  const min = sum(items, 'min'), max = sum(items, 'max');
  const share = max <= available || max === min ? 1 : clamp((available - min) / (max - min), 0, 1);
  return items.map(item => (item.min === item.max ? item.min : clamp(floor5(item.min + share * (item.max - item.min)), item.min, item.max)));
}

// One day. Items keep the dictated order; the ones with their own hour do not move.
// «dayStart» is the hour the person gave; «usual» is only where the day would begin otherwise.
export function layoutDay(items, { dayStart = null, usual = null, earliest = 0 } = {}) {
  const notes = [], placed = [], passed = [], unplaced = [];
  const leading = [], anchors = [];
  let open = leading;
  for (const item of items) {
    if (item.start === null) { open.push(item); continue; }
    // An activity that was already saved and whose hour went by stays as it is.
    if (item.start < earliest) { if (!item.id) passed.push(item); continue; }
    const anchor = { item, followers: [] };
    anchors.push(anchor);
    open = anchor.followers;
  }
  anchors.sort((a, b) => a.item.start - b.item.start);
  const first = anchors[0]?.item.start ?? null;
  const wakes = /\b(?:levant|despert)/.test(plain(items.find(item => item.start === null)?.text));
  let start = Math.max(dayStart ?? usual ?? (wakes ? 7 * 60 : 9 * 60), earliest);
  // Without a start hour from the person, the day begins earlier before anything is pushed past a fixed hour.
  if (dayStart === null && first !== null && leading.length && first - start < sum(leading, 'min')) {
    start = clamp(floor5(first - sum(leading, 'min')), Math.max(EARLIEST_START, earliest), start);
  }
  const segments = [{ start, items: [...leading] }, ...anchors.map(({ item, followers }) => ({ start: item.start, items: [item, ...followers] }))];
  const pushed = [];
  segments.forEach((segment, index) => {
    const next = segments[index + 1];
    const fixed = index > 0 ? 1 : 0;
    let limit = next ? next.start : (segment.start + sum(segment.items, 'min') <= EVENING ? EVENING : DAY_MINUTES);
    if (!next && sum(segment.items, 'max') <= EVENING - segment.start) limit = EVENING;
    const moved = [];
    while (segment.items.length > fixed && segment.start + sum(segment.items, 'min') > limit) moved.unshift(segment.items.pop());
    if (next) { next.items.splice(1, 0, ...moved); pushed.push(...moved.map(item => ({ item, after: next.items[0] }))); }
    else unplaced.push(...moved);
    // Two fixed hours close together: the first one lasts until the second.
    if (fixed && next && segment.items.length === 1 && segment.items[0].min < segment.items[0].max && next.start > segment.start) {
      segment.items[0] = { ...segment.items[0], min: Math.min(segment.items[0].min, next.start - segment.start) };
    }
    let at = segment.start;
    stretch(segment.items, limit - segment.start).forEach((minutes, position) => {
      const item = segment.items[position];
      placed.push({ ...item, start: at, minutes, fixed: position < fixed });
      at += minutes;
    });
    if (fixed && next && at > next.start) notes.push(`Ojo: ${names([segment.items[0], next.items[0]])} se empalman.`);
  });
  const late = pushed.filter(({ item }) => !unplaced.includes(item));
  if (late.length) {
    const anchor = late[0].after;
    notes.push(`No cabía todo antes de las ${spoken(anchor.start)}, así que dejé después ${names([...new Set(late.map(({ item }) => item))])}.`);
  }
  if (passed.length) notes.push(`No agendé ${names(passed)} porque esa hora ya pasó.`);
  if (unplaced.length) notes.push(`No cupo en el día ${names(unplaced)}. Dime a qué día lo paso.`);
  return { placed: placed.sort((a, b) => a.start - b.start), notes };
}

const roundUp = (value, step) => Math.ceil(value / step) * step;

// Turns what the person asked into exact local hours. «current» is what they already have saved, with its position.
export function schedulePlan({ plan, current = [], now, zone }) {
  const clock = localClock(now, zone);
  const last = addDays(clock.date, 366);
  const general = { min: clamp(plan.minutes_min || 0, 0, 720), max: clamp(plan.minutes_max || plan.minutes_min || 0, 0, 720) };
  const said = general.min >= 5 || general.max >= 5;
  const range = said ? { min: Math.max(5, Math.min(general.min || general.max, general.max)), max: Math.max(general.min, general.max) } : { min: 30, max: 60 };
  const notes = [], outside = [];
  const byPosition = new Map(current.map(item => [item.position, item]));
  const used = new Set();

  const build = (activity, saved, keepHour) => {
    const date = validDate(activity?.date) ? activity.date : (saved?.date ?? (validDate(plan.date) ? plan.date : clock.date));
    const start = toMinutes(activity?.start), end = toMinutes(activity?.end);
    const own = activity?.minutes >= 5 ? clamp(activity.minutes, 5, 720) : (start !== null && end !== null && end > start ? end - start : 0);
    // A saved activity keeps the length it was given; one without its own length keeps its room to shrink.
    const size = own ? { min: own, max: own } : (said || !saved ? range : { min: saved.min ?? saved.minutes, max: saved.max ?? saved.minutes });
    const text = cleanActionText(activity?.text) || String(activity?.text ?? '').trim() || saved?.text || '';
    const fixedHour = start ?? (saved && (keepHour || saved.fixed) ? toMinutes(saved.start) : null);
    return { id: saved?.id ?? null, text: text.slice(0, 300), date, start: fixedHour, min: size.min, max: size.max,
      minutes: own || (said ? 0 : saved?.minutes) || size.max,
      fixed: start !== null || saved?.fixed === true,
      remind: activity?.remind_before >= 0 ? clamp(activity.remind_before, 0, 1440) : (saved?.remind ?? 0) };
  };

  const listed = plan.activities.slice(0, MAX_ACTIVITIES).map(activity => {
    const saved = activity.position > 0 && !used.has(activity.position) ? byPosition.get(activity.position) : undefined;
    if (saved) used.add(saved.position);
    return { activity, saved };
  });
  const dropped = new Set(plan.removed.filter(position => byPosition.has(position) && !used.has(position)));
  const change = plan.mode === 'change' && current.length > 0;
  const keepHours = change && !plan.relayout;

  const items = [];
  for (const { activity, saved } of listed) {
    const item = build(activity, saved, keepHours);
    if (!item.text) continue;
    // Dictating the same list again updates what is already there instead of starting over.
    const twin = change || saved ? null : current.find(other => !used.has(other.position) && other.date === item.date && plain(other.text) === plain(item.text));
    if (twin) { used.add(twin.position); item.id = twin.id; }
    if (item.date < clock.date || item.date > last) { outside.push(item); continue; }
    items.push(item);
  }
  if (outside.length) notes.push(`No agendé ${names(outside)} porque esa fecha ya pasó o está demasiado lejos.`);

  const dates = new Set(items.map(item => item.date));
  if (change && plan.relayout) {
    if (!dates.size) dates.add(validDate(plan.date) ? plan.date : current[0].date);
    // Whatever the interpreter did not mention stays in the plan.
    for (const saved of current) if (dates.has(saved.date) && !used.has(saved.position) && !dropped.has(saved.position)) items.push(build(null, saved, false));
    // Entries the model did not reorder come back in the order of the day.
    if (!listed.length) items.sort((a, b) => current.findIndex(x => x.id === a.id) - current.findIndex(x => x.id === b.id));
  }
  // A whole new list for a day takes the place of the plan that day had.
  if (!change) for (const saved of current) if (dates.has(saved.date) && !used.has(saved.position)) dropped.add(saved.position);

  const result = [];
  for (const date of [...dates].sort()) {
    const earliest = date === clock.date ? roundUp(clock.minutes + 5, 15) : 0;
    const today = items.filter(item => item.date === date);
    const saved = current.filter(item => item.date === date && !used.has(item.position) && !dropped.has(item.position));
    const timed = today.filter(item => item.start !== null), loose = today.filter(item => item.start === null);
    const save = placed => result.push(...placed.map(item => ({ ...item, date })));
    if (!keepHours) {
      const usual = change ? Math.min(...current.filter(item => item.date === date).map(item => toMinutes(item.start)), DAY_MINUTES) : null;
      const day = layoutDay(today, { dayStart: toMinutes(plan.day_start), usual: usual === DAY_MINUTES ? null : usual, earliest });
      save(day.placed);
      notes.push(...day.notes);
      continue;
    }
    // The rest of the day does not move, unless something with its own hour lands on an activity that can.
    const late = timed.filter(item => item.start < earliest && toMinutes(current.find(x => x.id === item.id)?.start) !== item.start);
    if (late.length) notes.push(`No agendé ${names(late)} porque esa hora ya pasó.`);
    const exact = timed.filter(item => !late.includes(item));
    const rest = saved.map(item => ({ ...build(null, item, true), max: item.minutes, minutes: item.minutes }));
    const overlaps = (one, other, size = 'minutes') => one.start < other.start + other[size] && other.start < one.start + one[size];
    if (exact.some(item => rest.some(other => other.start >= earliest && overlaps(item, other) && (!other.fixed || !overlaps(item, other, 'min'))))) {
      const day = [...rest, ...exact.map(item => ({ ...item, fixed: true }))].sort((a, b) => a.start - b.start);
      const again = layoutDay([...day.filter(item => item.fixed || item.start >= earliest).map(item => (item.fixed ? item : { ...item, start: null })), ...loose],
        { usual: day[0].start, earliest });
      save(again.placed);
      if (again.placed.some(item => rest.some(other => other.id === item.id && other.start !== item.start))) notes.push('Recorrí lo demás para que no se empalme.');
      notes.push(...again.notes);
      continue;
    }
    const busy = [...rest, ...exact];
    for (const item of exact) {
      const clash = busy.find(other => other !== item && overlaps(item, other));
      if (clash) notes.push(`Ojo: ${names([item, clash])} se empalman.`);
    }
    // Something new without an hour goes after the last activity of that day.
    const after = layoutDay(loose, { dayStart: toMinutes(plan.day_start) ?? (busy.length ? Math.max(...busy.map(item => item.start + item.minutes)) : null), earliest });
    save([...exact, ...after.placed]);
    notes.push(...after.notes);
  }
  const lengths = new Set(result.filter(item => !item.fixed).map(item => item.minutes));
  if (!change && lengths.size === 1 && result.filter(item => !item.fixed).length > 1) {
    notes.unshift(`Te dejé ${spokenLength([...lengths][0])} por actividad${said ? '' : '; dime si alguna necesita más o menos'}.`);
  }
  return {
    zone,
    replace: !change,
    items: result.map(item => ({ id: item.id, text: item.text, local: `${item.date}T${toClock(item.start)}`, minutes: item.minutes,
      min: item.min, max: item.max, fixed: item.fixed === true, remind: item.remind })),
    removed: [...dropped].map(position => byPosition.get(position).id),
    notes: [...new Set(notes)].slice(0, 6),
  };
}

// What is saved, numbered and with its wall-clock hour in a zone.
const savedIn = (saved, zone) => saved.map((item, index) => {
  const clock = localClock(new Date(item.at), zone ?? validZone(item.zone) ?? 'America/Cancun');
  return { ...item, position: index + 1, date: clock.date, start: toClock(clock.minutes) };
});

// Reads the turn and returns what to save, a question, or null when the turn is about something else.
export async function planDayTurn({ key, text, context, saved = [], timezone, fetcher, now = new Date(), wait, models }) {
  const device = validZone(timezone);
  const home = device ?? validZone(context.timezone) ?? 'America/Cancun';
  const days = spokenDays(now, home);
  // The person reads their plan in the hours it was given.
  const shown = savedIn(saved);
  const plan = await askModel({ key, format, instructions: planInstructions, maxTokens: 3500, fetcher, wait, models,
    input: { ...localNow(now, home), la_palabra_hoy: days.today, la_palabra_manana: days.tomorrow,
      contexto: {
        plan_actual: shown.map(({ position, date, start, minutes, text: title }) => ({ position, date, start, minutes, text: title })),
        history: (context.history ?? []).slice(-14).map(turn => ({ role: turn.role, text: String(turn.text ?? '').slice(0, 2500) })),
      },
      mensaje_actual: text } });
  if (!['plan', 'other'].includes(plan.intent) || !Array.isArray(plan.activities) || !Array.isArray(plan.removed) || typeof plan.relayout !== 'boolean') {
    throw new Error('Invalid day plan');
  }
  if (plan.intent === 'other') return null;
  if (shown.length) {
    // Two readings the model could get wrong at a cost: replacing a whole plan, or ignoring a new starting hour.
    if (plan.mode === 'new' && ADDS.test(plain(text))) plan.mode = 'change';
    if (plan.mode === 'change' && !plan.activities.length && !plan.removed.length && (toMinutes(plan.day_start) !== null || plan.minutes_min >= 5 || plan.minutes_max >= 5)) plan.relayout = true;
  }
  const named = validZone(plan.timezone);
  // A change keeps the zone of the plan, unless that zone was only the account's default and the phone says another.
  const own = plan.mode === 'change' && shown.length ? (shown.find(item => item.date === plan.date) ?? shown[0]) : null;
  const zone = named ?? (own && (own.sure || !device) ? validZone(own.zone) : null) ?? home;
  const sure = Boolean(named || device || own?.sure);
  // «Esas horas son de California»: the same hours, read in the zone the person named.
  const onlyZone = named && own && !plan.activities.length && !plan.removed.length && !plan.relayout;
  const schedule = onlyZone
    ? { zone, replace: false, removed: [], notes: [], items: shown.filter(item => !validDate(plan.date) || item.date === plan.date).map(item => ({ id: item.id, text: item.text,
      local: `${item.date}T${item.start}`, minutes: item.minutes, min: item.min ?? item.minutes, max: item.max ?? item.minutes, fixed: item.fixed === true, remind: item.remind ?? 0 })) }
    : schedulePlan({ plan, current: savedIn(saved, zone), now, zone });
  if (schedule.items.length || schedule.removed.length) return { schedule: { ...schedule, sure } };
  if (schedule.notes.length) return { question: schedule.notes.join(' ') };
  const question = String(plan.clarification ?? '').trim();
  return { question: question ? question.slice(0, 400) : ASK_ACTIVITIES };
}
