import test from 'node:test';
import assert from 'node:assert/strict';
import { wantsDayPlan, schedulePlan, planDayTurn, spokenDays, validZone, ASK_ACTIVITIES } from '../supabase/functions/copilot-deliver/plan-turn.mjs';

// The request that failed four times on 16-dic-2026, as it was dictated (names are fictitious).
const dictation = 'Organízame el día de mañana, necesito número uno levantarme, organizarme y hacer todo lo necesario para alistarme y salir al trabajo llegar al trabajo textear todo lo que se necesita del sistema después ir a lo del ministerio después revisar el sitio web después analizar la campaña y después hacer una primera publicación, después pedirle el dinero al ingeniero después reunirme con Mario y después ir con mi papá a las cinco de la tarde organízame todo esto de manera correcta, considerando una hora para cada actividad, una hora 20 approx';
const zone = 'America/Los_Angeles';
const now = new Date('2026-12-16T07:47:00Z');
const activity = (text, extra = {}) => ({ position: 0, text, date: '2026-12-16', start: '', end: '', minutes: 0, remind_before: -1, ...extra });
const change = (position, extra = {}) => activity('', { position, date: '', ...extra });
const request = extra => ({ intent: 'plan', mode: 'new', date: '', activities: [], removed: [], relayout: false, day_start: '', minutes_min: 0, minutes_max: 0, timezone: '', clarification: '', ...extra });
const list = ['Levantarme y alistarme', 'Textear lo del sistema', 'Ir al ministerio', 'Revisar el sitio web', 'Analizar la campaña', 'Hacer una primera publicación', 'Pedirle el dinero al ingeniero', 'Reunión con Mario'];
const day = request({ minutes_min: 60, minutes_max: 80, activities: [...list.map(text => activity(text)), activity('Ir con mi papá', { start: '17:00' })] });
const hours = schedule => schedule.items.map(item => `${item.local.slice(11)} ${item.text}`);
// What would be read back after saving a schedule.
const saved = schedule => schedule.items.map((item, index) => ({ ...item, id: item.id ?? `id-${index}` })).sort((a, b) => a.local.localeCompare(b.local))
  .map((item, index) => ({ ...item, position: index + 1, date: item.local.slice(0, 10), start: item.local.slice(11) }));

test('the wording gate opens for the person\'s own day and stays closed for other requests', () => {
  const open = text => wantsDayPlan({ text, context: { history: [] } });
  for (const text of [dictation, 'Todas esas actividades, pónmemelas en mi calendario en mi MySpace, 1 × 1 de la mejor manera posible', 'Tú tienes que organizar el día en mi espacio y recordarme Kaudda actividad',
    'Planéame la semana', 'acomódame mis pendientes de hoy', 'Ármame mi agenda de mañana: gym, banco, comida', 'ayúdame a organizar mi tarde', 'quita la publicación de mi plan', 'cancela el plan de mañana', 'Distribúyeme las actividades del lunes']) {
    assert.equal(open(text), true, text);
  }
  for (const text of ['Organízale el día a Luis', 'Planea la semana del equipo', '¿Qué tengo mañana?', 'Agenda un Zoom con Ana el lunes a las 12', 'Registra a Pedro, 998 123 4567', 'Recuérdame llamar a Ana en una hora', 'mueve a Diana a primer contacto',
    'busca en mi espacio el contrato', 'Hola', '', 'Confirma la cita de mañana']) {
    assert.equal(open(text), false, text);
  }
  const after = (text, reply) => wantsDayPlan({ text, context: { history: [{ role: 'user', text: 'x' }, { role: 'ai', text: reply }] } });
  assert.equal(after('empieza a las 8', 'Organicé tu miércoles 16 de diciembre (hora de Cancún):\n• 7:00 a.m. Levantarme'), true);
  assert.equal(after('gimnasio, banco y comida con Ana', ASK_ACTIVITIES), true);
  assert.equal(after('Para mí', 'Listo — ¿para quién registro «Organizar el día»? Dime el nombre, o «todos» si es para todo el equipo.'), true);
  assert.equal(after('Luis', 'Listo — ¿para quién registro «Revisar contratos»? Dime el nombre.'), false);
  assert.equal(after('Para mí', '¿A qué etapa lo paso?'), false);
});

test('the dictated day keeps its order, its own length and the fixed hour', () => {
  const schedule = schedulePlan({ plan: day, now, zone });
  assert.deepEqual(hours(schedule), ['07:00 Levantarme y alistarme', '08:15 Textear lo del sistema', '09:30 Ir al ministerio', '10:45 Revisar el sitio web', '12:00 Analizar la campaña',
    '13:15 Hacer una primera publicación', '14:30 Pedirle el dinero al ingeniero', '15:45 Reunión con Mario', '17:00 Ir con mi papá']);
  assert.ok(schedule.items.every(item => item.minutes >= 60 && item.minutes <= 80));
  assert.deepEqual(schedule.notes, ['Te dejé 1 h 15 min por actividad.']);
  assert.equal(schedule.replace, true);
});

test('every activity is scheduled or reported, and nothing overlaps or lands in the past', () => {
  for (const hour of ['07:47', '16:10', '20:05', '23:10']) {
    const at = new Date(`2026-12-16T${hour}:00Z`);
    for (const date of ['2026-12-15', '2026-12-16', '2026-12-17']) {
      const plan = { ...day, activities: day.activities.map(item => ({ ...item, date })) };
      const { items, notes } = schedulePlan({ plan, now: at, zone });
      for (const { text } of plan.activities) assert.ok(items.some(item => item.text === text) || notes.join(' ').includes(`«${text}»`), `${hour} ${date} ${text}`);
      const ordered = [...items].sort((a, b) => a.local.localeCompare(b.local));
      const minutes = item => Number(item.local.slice(11, 13)) * 60 + Number(item.local.slice(14));
      ordered.slice(1).forEach((item, index) => assert.ok(minutes(item) >= minutes(ordered[index]) + ordered[index].minutes, `${hour} ${date} ${item.text}`));
      const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' }).format(at).replace(' ', 'T');
      for (const item of items) { assert.ok(item.local > clock); assert.ok(minutes(item) + item.minutes <= 1440); }
    }
  }
});

test('without lengths each activity gets up to an hour, and it says so', () => {
  const schedule = schedulePlan({ plan: request({ activities: [activity('Revisar contratos'), activity('Comida con Ana', { start: '14:00' }), activity('Banco')] }), now, zone });
  assert.deepEqual(hours(schedule), ['09:00 Revisar contratos', '14:00 Comida con Ana', '15:00 Banco']);
  assert.match(schedule.notes[0], /1 h por actividad; dime si alguna necesita más o menos/);
  // Two fixed hours close together are respected as dictated.
  const close = schedulePlan({ plan: request({ activities: [activity('Junta', { start: '10:00' }), activity('Llamada', { start: '10:30' })] }), now, zone });
  assert.deepEqual(close.items.map(item => [item.local.slice(11), item.minutes]), [['10:00', 30], ['10:30', 60]]);
  const clash = schedulePlan({ plan: request({ activities: [activity('Junta', { start: '10:00', end: '12:00' }), activity('Llamada', { start: '11:00' })] }), now, zone });
  assert.deepEqual(clash.notes, ['Ojo: «Junta» y «Llamada» se empalman.']);
});

test('what does not fit is moved after the fixed hour or reported, never dropped in silence', () => {
  const long = schedulePlan({ plan: { ...day, minutes_min: 120, minutes_max: 120 }, now, zone });
  assert.match(long.notes.join(' '), /No cabía todo antes de las 5:00 p\.m\., así que dejé después/);
  assert.match(long.notes.join(' '), /No cupo en el día «Reunión con Mario»\. Dime a qué día lo paso\./);
  const past = schedulePlan({ plan: request({ activities: [activity('Desayuno', { start: '08:00', date: '2026-12-16' }), activity('Cena', { start: '20:00' })] }), now: new Date('2026-12-16T20:00:00Z'), zone });
  assert.deepEqual(hours(past), ['20:00 Cena']);
  assert.match(past.notes[0], /No agendé «Desayuno» porque esa hora ya pasó/);
});

test('changes touch only what the person asked to change', () => {
  const current = saved(schedulePlan({ plan: day, now, zone }));
  const apply = extra => schedulePlan({ plan: request({ mode: 'change', date: '2026-12-16', ...extra }), current, now, zone });
  const remove = apply({ removed: [6] });
  assert.deepEqual([remove.items, remove.removed, remove.replace], [[], [current[5].id], false]);
  const evening = apply({ activities: [change(8, { start: '19:00' })] });
  assert.deepEqual(evening.items.map(item => [item.id, item.local.slice(11), item.text]), [[current[7].id, '19:00', 'Reunión con Mario']]);
  const added = apply({ activities: [activity('Gimnasio')] });
  assert.deepEqual(hours(added), ['18:20 Gimnasio']);
  assert.equal(added.items[0].id, null);
  const start = apply({ relayout: true, day_start: '08:00' });
  assert.equal(start.items.length, 9);
  assert.equal(hours(start)[0], '08:00 Levantarme y alistarme');
  assert.equal(hours(start)[8], '17:00 Ir con mi papá');
  assert.deepEqual(new Set(start.items.map(item => item.id)), new Set(current.map(item => item.id)));
  // A fixed hour that lands on a movable activity makes room for itself.
  const lunch = apply({ activities: [activity('Comida con Ana', { start: '14:00' })] });
  assert.equal(lunch.items.length, 10);
  assert.ok(hours(lunch).includes('14:00 Comida con Ana'));
  assert.ok(hours(lunch).includes('17:00 Ir con mi papá'));
  assert.ok(lunch.notes.includes('Recorrí lo demás para que no se empalme.'));
  // A whole new list takes the place of the old one; the same titles keep their rows.
  const again = schedulePlan({ plan: { ...day, activities: day.activities.slice(0, 4) }, current, now, zone });
  assert.deepEqual(again.items.map(item => item.id), current.slice(0, 4).map(item => item.id));
  assert.deepEqual(again.removed, current.slice(4).map(item => item.id));
});

test('after midnight «mañana» is the day about to begin, and hours follow the phone', async () => {
  assert.deepEqual(spokenDays(now, zone), { today: '2026-12-15', tomorrow: '2026-12-16' });
  assert.deepEqual(spokenDays(now, 'America/Cancun'), { today: '2026-12-16', tomorrow: '2026-12-16' });
  assert.deepEqual(spokenDays(new Date('2026-12-16T15:00:00Z'), 'America/Cancun'), { today: '2026-12-16', tomorrow: '2026-12-17' });
  for (const bad of ['', 'Marte', 'America/Nowhere', "x'; drop", null, 5, 'A/'.repeat(80)]) assert.equal(validZone(bad), null);
  let asked;
  const model = plan => async (_url, options) => { asked = JSON.parse(JSON.parse(options.body).input); return Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(plan) }] }] }); };
  const turn = (plan, extra = {}) => planDayTurn({ key: 'k', text: dictation, context: { timezone: 'America/Cancun', history: [] }, now, fetcher: model(plan), ...extra });
  const phone = await turn(day, { timezone: zone });
  assert.equal(asked.la_palabra_manana, '2026-12-16');
  assert.deepEqual([phone.schedule.zone, phone.schedule.sure], [zone, true]);
  // An installed app that does not send its zone uses the account's, and the plan remembers it was only a default.
  const old = await turn(day);
  assert.deepEqual([old.schedule.zone, old.schedule.sure], ['America/Cancun', false]);
  const rows = (schedule, at) => schedule.items.map((item, index) => ({ ...item, id: `id-${index}`, at: at(item), zone: schedule.zone, sure: schedule.sure }));
  const cancun = rows(old.schedule, item => new Date(`${item.local}:00-05:00`).toISOString());
  // «Esas horas son del Pacífico»: same hours on the wall, other zone.
  const moved = await turn(request({ mode: 'change', timezone: zone }), { saved: cancun });
  assert.deepEqual([moved.schedule.zone, moved.schedule.sure], [zone, true]);
  assert.deepEqual(moved.schedule.items.map(item => item.local), old.schedule.items.map(item => item.local));
  // A plan made in a zone the person named stays in it when they change it from another phone.
  const pacific = rows({ ...moved.schedule }, item => new Date(`${item.local}:00-08:00`).toISOString());
  const kept = await turn(request({ mode: 'change', date: '2026-12-16', activities: [change(9, { start: '18:00' })] }), { saved: pacific, timezone: 'America/Cancun' });
  assert.equal(kept.schedule.zone, zone);
  assert.deepEqual(kept.schedule.items.map(item => item.local), ['2026-12-16T18:00']);
  // «Agrega…» read as a whole new list still keeps the plan, and a new starting hour always moves the day.
  const added = await turn(request({ activities: [activity('Dentista', { start: '19:00' })] }), { saved: pacific, text: 'Agrega el dentista a las 7 de la noche' });
  assert.deepEqual([added.schedule.replace, added.schedule.removed, added.schedule.items.map(item => item.text)], [false, [], ['Dentista']]);
  const eight = await turn(request({ mode: 'change', date: '2026-12-16', day_start: '08:00' }), { saved: pacific, text: 'empieza a las 8' });
  assert.equal(eight.schedule.items.length, 9);
  assert.equal(eight.schedule.items[0].local, '2026-12-16T08:00');
});

test('the planner steps aside for other topics, asks once when there is nothing to schedule, and rejects a broken answer', async () => {
  const model = plan => async () => Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(plan) }] }] });
  const turn = plan => planDayTurn({ key: 'k', text: 'x', context: {}, now, fetcher: model(plan), wait: async () => {} });
  assert.equal(await turn(request({ intent: 'other' })), null);
  assert.deepEqual(await turn(request()), { question: ASK_ACTIVITIES });
  assert.deepEqual(await turn(request({ clarification: '¿Qué quieres hacer mañana?' })), { question: '¿Qué quieres hacer mañana?' });
  await assert.rejects(turn({ intent: 'plan' }), /Invalid day plan/);
});
