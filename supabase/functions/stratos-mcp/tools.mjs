// Herramientas del conector de IA de Stratos (MCP).
//
// Cada herramienta recibe `db`: un cliente de Supabase creado con el token del
// usuario que autorizó el conector. NO se usa service_role en ningún punto: lo
// que el usuario no puede ver en el CRM, tampoco lo puede ver su asistente,
// porque decide RLS, no este archivo.
//
// Módulo puro (sin Deno ni red propia) para poder probarlo con `node --test`.

const MAX_TEXT = 4000;
const PAGE = 1000;
const MAX_SCAN = 20000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_TZ = 'America/Cancun';

export class ToolError extends Error {}

const clip = (value, max = MAX_TEXT) => {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max)}… [recortado]` : text;
};

// PostgREST interpreta , ( ) * % \ " dentro de or=(); se quitan del texto libre.
export const cleanTerm = value => String(value ?? '').replace(/[,()*%\\"':]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

const intBetween = (value, min, max, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const compact = object => Object.fromEntries(Object.entries(object).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));

const must = (result, what) => {
  if (result.error) throw new ToolError(`No se pudo consultar ${what}. Intenta de nuevo en un momento.`);
  return result.data;
};

const isHot = row => Boolean(row.hot || row.hot_auto);
const noContact = row => Boolean(row.do_not_contact || row.opt_out);

const LIST_COLUMNS = 'id,name,stage,asesor_name,phone,email,score,hot,hot_auto,presupuesto,budget,budget_currency,project,source,next_action,next_action_at,next_action_date,updated_at,created_at,do_not_contact,opt_out';

const listRow = row => compact({
  id: row.id,
  nombre: row.name,
  etapa: row.stage,
  asesor: row.asesor_name,
  telefono: row.phone,
  email: row.email,
  score: row.score,
  caliente: isHot(row) || null,
  presupuesto: row.presupuesto ?? row.budget,
  moneda: row.budget_currency,
  proyecto: row.project,
  origen: row.source,
  proxima_accion: row.next_action,
  proxima_accion_fecha: row.next_action_at || row.next_action_date,
  ultimo_cambio: row.updated_at,
  creado: row.created_at,
  no_contactar: noContact(row) || null,
});

function localDayBounds(now, timeZone) {
  // Inicio y fin del día local del usuario, expresados como instantes UTC.
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offset = asUtc - Math.floor(now.getTime() / 1000) * 1000;
  const start = Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset;
  return { start: new Date(start), end: new Date(start + 86400000), fecha: `${parts.year}-${parts.month}-${parts.day}`, hora: `${parts.hour}:${parts.minute}` };
}

function safeTimeZone(value) {
  try { new Intl.DateTimeFormat('en-CA', { timeZone: value }); return value; } catch { return DEFAULT_TZ; }
}

function leadsQuery(db, columns, options) {
  return db.from('leads').select(columns, options).is('deleted_at', null);
}

async function stagesOf(db) {
  const stages = must(await db.from('org_stages').select('nombre,orden,grupo').is('deleted_at', null).eq('activo', true).order('orden'), 'las etapas');
  return stages.map(s => compact({ nombre: s.nombre, orden: s.orden, grupo: s.grupo }));
}

// ─── Herramientas ────────────────────────────────────────────────────────────

async function miContexto(_args, { db, profile, now }) {
  const tz = safeTimeZone(profile.timezone || DEFAULT_TZ);
  const day = localDayBounds(now, tz);
  const [org, stages, team, docs] = await Promise.all([
    db.from('organizations').select('name').eq('id', profile.organization_id).maybeSingle(),
    stagesOf(db).catch(() => []),
    db.from('profiles').select('name,role').eq('organization_id', profile.organization_id).eq('active', true).order('name').limit(200),
    db.from('org_brain_docs').select('titulo').is('deleted_at', null).order('titulo').limit(100),
  ]);
  const verTodo = profile.scope === 'organizacion';
  return {
    usuario: { nombre: profile.name, rol: profile.role },
    empresa: org.data?.name || null,
    alcance: verTodo ? 'Ve a todos los clientes de su empresa.' : 'Ve únicamente los clientes que tiene asignados.',
    fecha_local: day.fecha,
    hora_local: day.hora,
    zona_horaria: tz,
    etapas_del_pipeline: stages.length ? stages : 'Esta empresa usa el pipeline estándar; las etapas reales aparecen en resumen_pipeline.',
    equipo: verTodo ? (team.data || []).map(p => ({ nombre: p.name, rol: p.role })) : undefined,
    documentos_de_conocimiento: (docs.data || []).map(d => d.titulo),
  };
}

async function buscarClientes(args, { db }) {
  const limit = intBetween(args.limite, 1, 50, 20);
  const offset = intBetween(args.desde, 0, 100000, 0);
  let query = leadsQuery(db, LIST_COLUMNS, { count: 'exact' });
  const term = cleanTerm(args.texto);
  if (term) {
    const digits = term.replace(/\D/g, '');
    const fields = ['name', 'email', 'phone', 'project', 'campaign'].map(f => `${f}.ilike.*${term}*`);
    if (digits.length >= 4) fields.push(`phone_normalized.ilike.*${digits}*`);
    query = query.or(fields.join(','));
  }
  const stage = cleanTerm(args.etapa);
  if (stage) query = query.ilike('stage', stage);
  const advisor = cleanTerm(args.asesor);
  if (advisor) query = query.ilike('asesor_name', `%${advisor}%`);
  if (args.solo_calientes === true) query = query.or('hot.is.true,hot_auto.is.true');
  if (args.sin_cambios_dias != null) {
    const days = intBetween(args.sin_cambios_dias, 1, 3650, 7);
    query = query.lt('updated_at', new Date(Date.now() - days * 86400000).toISOString());
  }
  const order = { prioridad: ['score', false], proxima_accion: ['next_action_at', true], antiguos: ['updated_at', true] }[args.orden] || ['updated_at', false];
  const result = await query.order(order[0], { ascending: order[1], nullsFirst: false }).order('id').range(offset, offset + limit - 1);
  const rows = must(result, 'los clientes');
  return { total: result.count ?? rows.length, mostrando: rows.length, desde: offset, clientes: rows.map(listRow) };
}

async function verCliente(args, { db }) {
  if (!UUID.test(String(args.cliente_id || ''))) throw new ToolError('cliente_id debe ser el id que devuelve buscar_clientes.');
  const id = args.cliente_id;
  const lead = must(await leadsQuery(db, '*').eq('id', id).maybeSingle(), 'el cliente');
  if (!lead) throw new ToolError('No encontré ese cliente o no tienes acceso a él.');
  const maxNotes = intBetween(args.max_notas, 0, 40, 15);
  const [notes, contacts, discovery, comms, messages] = await Promise.all([
    maxNotes ? db.from('expediente_items').select('tipo,titulo,descripcion,created_at').eq('lead_id', id).is('deleted_at', null).in('tipo', ['nota', 'texto', 'nota_ia']).order('created_at', { ascending: false }).limit(maxNotes) : { data: [] },
    db.from('lead_related_contacts').select('name,relationship,phone,email,notas').eq('lead_id', id).limit(20),
    db.from('discovery_data').select('data').eq('lead_id', id).maybeSingle(),
    db.from('comunicaciones').select('tipo,resumen,ocurrio_en').eq('lead_id', id).not('resumen', 'is', null).order('ocurrio_en', { ascending: false }).limit(10),
    args.incluir_conversacion === true
      ? db.from('whatsapp_messages').select('direction,content,sender_name,message_created_at').eq('lead_id', id).order('message_created_at', { ascending: false }).limit(40)
      : { data: null },
  ]);
  const history = Array.isArray(lead.action_history) ? lead.action_history.slice(-10) : [];
  const tasks = Array.isArray(lead.tasks) ? lead.tasks.slice(0, 30) : [];
  return compact({
    ...listRow(lead),
    campana: lead.campaign,
    prioridad: lead.priority,
    perfil: clip(lead.bio),
    notas_generales: clip(lead.notas),
    riesgo: clip(lead.risk, 800),
    friccion: clip(lead.friction, 800),
    clasificacion: lead.clasificacion,
    clasificacion_razon: clip(lead.clasificacion_razon, 800),
    uso: lead.uso,
    enganche_liquido: lead.enganche_liquido,
    codecisor: lead.codecisor_nombre ? compact({ nombre: lead.codecisor_nombre, relacion: lead.codecisor_relacion }) : null,
    criterios_decision: lead.criterios_decision,
    nivel_duda: lead.nivel_duda,
    dolor_principal: clip(lead.dolor_principal, 800),
    contexto_previo: clip(lead.contexto_previo, 1500),
    diagnostico: lead.diagnostico_nivel ? compact({ nivel: lead.diagnostico_nivel, score: lead.diagnostico_score, recomendacion: clip(lead.diagnostico_recomendacion, 1200) }) : null,
    cita_agendada: lead.selected_time,
    visita: lead.visita_at,
    seguimientos: lead.seguimientos,
    reactivar_en: lead.reactivar_at,
    tareas: tasks,
    historial_reciente: history,
    notas: (notes.data || []).map(n => compact({ fecha: n.created_at, tipo: n.tipo, titulo: n.titulo, texto: clip(n.descripcion, 2000) })),
    personas_relacionadas: (contacts.data || []).map(c => compact({ nombre: c.name, relacion: c.relationship, telefono: c.phone, email: c.email, notas: clip(c.notas, 400) })),
    perfilamiento: discovery.data?.data || null,
    comunicaciones: (comms.data || []).map(c => compact({ fecha: c.ocurrio_en, tipo: c.tipo, resumen: clip(c.resumen, 600) })),
    conversacion_whatsapp: messages.data ? messages.data.reverse().map(m => compact({ fecha: m.message_created_at, de: m.direction === 'in' ? 'cliente' : (m.sender_name || 'equipo'), texto: clip(m.content, 600) })) : undefined,
  });
}

async function scanLeads(db, columns, advisor) {
  const rows = [];
  for (let offset = 0; offset < MAX_SCAN; offset += PAGE) {
    let query = leadsQuery(db, columns);
    if (advisor) query = query.ilike('asesor_name', `%${advisor}%`);
    const page = must(await query.order('id').range(offset, offset + PAGE - 1), 'el pipeline');
    rows.push(...page);
    if (page.length < PAGE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

async function resumenPipeline(args, { db, profile, now }) {
  const advisor = cleanTerm(args.asesor);
  const [{ rows, truncated }, stages] = await Promise.all([
    scanLeads(db, 'stage,asesor_name,hot,hot_auto,presupuesto,next_action_at,updated_at,created_at,do_not_contact,opt_out', advisor),
    stagesOf(db).catch(() => []),
  ]);
  const nowMs = now.getTime();
  const week = nowMs - 7 * 86400000;
  const stale = nowMs - 14 * 86400000;
  const byStage = new Map();
  const byAdvisor = new Map();
  const totals = { clientes: rows.length, calientes: 0, nuevos_7_dias: 0, acciones_vencidas: 0, sin_proxima_accion: 0, sin_cambios_14_dias: 0, no_contactar: 0 };
  for (const row of rows) {
    const stage = row.stage || 'Sin etapa';
    const s = byStage.get(stage) || { etapa: stage, clientes: 0, calientes: 0, presupuesto_total: 0 };
    s.clientes += 1;
    if (isHot(row)) { s.calientes += 1; totals.calientes += 1; }
    if (Number.isFinite(Number(row.presupuesto))) s.presupuesto_total += Number(row.presupuesto);
    byStage.set(stage, s);
    const name = row.asesor_name || 'Sin asignar';
    const a = byAdvisor.get(name) || { asesor: name, clientes: 0, calientes: 0, acciones_vencidas: 0 };
    a.clientes += 1;
    if (isHot(row)) a.calientes += 1;
    if (noContact(row)) { totals.no_contactar += 1; byAdvisor.set(name, a); continue; }
    const next = row.next_action_at ? Date.parse(row.next_action_at) : null;
    if (next == null) totals.sin_proxima_accion += 1;
    else if (next < nowMs) { totals.acciones_vencidas += 1; a.acciones_vencidas += 1; }
    if (Date.parse(row.created_at) >= week) totals.nuevos_7_dias += 1;
    if (Date.parse(row.updated_at) < stale) totals.sin_cambios_14_dias += 1;
    byAdvisor.set(name, a);
  }
  const order = new Map(stages.map((s, i) => [s.nombre.toLowerCase(), i]));
  const rank = name => order.has(name.toLowerCase()) ? order.get(name.toLowerCase()) : 999;
  const result = {
    filtro_asesor: advisor || undefined,
    totales: totals,
    por_etapa: [...byStage.values()].sort((a, b) => rank(a.etapa) - rank(b.etapa) || b.clientes - a.clientes),
    nota: truncated ? `Se analizaron los primeros ${MAX_SCAN} clientes; el resumen es parcial.` : undefined,
  };
  if (profile.scope === 'organizacion' && !advisor) result.por_asesor = [...byAdvisor.values()].sort((a, b) => b.clientes - a.clientes).slice(0, 60);
  return result;
}

async function clientesPorAtender(args, { db, profile, now }) {
  const limit = intBetween(args.limite, 1, 30, 12);
  const days = intBetween(args.dias_sin_cambios, 1, 365, 7);
  const advisor = cleanTerm(args.asesor);
  const tz = safeTimeZone(profile.timezone || DEFAULT_TZ);
  const day = localDayBounds(now, tz);
  const base = () => {
    let query = leadsQuery(db, LIST_COLUMNS).not('do_not_contact', 'is', true).not('opt_out', 'is', true);
    if (advisor) query = query.ilike('asesor_name', `%${advisor}%`);
    return query;
  };
  const cutoff = new Date(now.getTime() - days * 86400000).toISOString();
  const [overdue, today, hotIdle, idle] = await Promise.all([
    base().lt('next_action_at', day.start.toISOString()).order('next_action_at', { ascending: false }).limit(limit),
    base().gte('next_action_at', day.start.toISOString()).lt('next_action_at', day.end.toISOString()).order('next_action_at').limit(limit),
    base().or('hot.is.true,hot_auto.is.true').is('next_action_at', null).order('score', { ascending: false, nullsFirst: false }).limit(limit),
    base().lt('updated_at', cutoff).is('next_action_at', null).order('score', { ascending: false, nullsFirst: false }).limit(limit),
  ]);
  return {
    fecha_local: day.fecha,
    zona_horaria: tz,
    para_hoy: must(today, 'la agenda de hoy').map(listRow),
    acciones_vencidas: must(overdue, 'las acciones vencidas').map(listRow),
    calientes_sin_proxima_accion: must(hotIdle, 'los clientes calientes').map(listRow),
    [`sin_cambios_${days}_dias_y_sin_proxima_accion`]: must(idle, 'los clientes sin actividad').map(listRow),
    nota: `Cada lista muestra como máximo ${limit} clientes, ordenados por urgencia. Se excluyen los marcados como «no contactar».`,
  };
}

async function buscarPropiedades(args, { db }) {
  const limit = intBetween(args.limite, 1, 30, 12);
  let query = db.from('catalogo_proyectos').select('desarrollo,ubicacion,zona,ticket,clasificacion,tipologia,entrega,financiamiento,highlights,mantenimiento,drive,maps', { count: 'exact' }).eq('visible', true);
  const term = cleanTerm(args.texto);
  if (term) query = query.or(['desarrollo', 'ubicacion', 'zona', 'tipologia', 'highlights', 'clasificacion', 'ticket'].map(f => `${f}.ilike.*${term}*`).join(','));
  const zone = cleanTerm(args.zona);
  if (zone) query = query.ilike('zona', `%${zone}%`);
  const result = await query.order('desarrollo').limit(limit);
  const rows = must(result, 'el catálogo');
  return { total: result.count ?? rows.length, mostrando: rows.length, propiedades: rows.map(r => compact({ ...r, highlights: clip(r.highlights, 700) })) };
}

async function consultarConocimiento(args, { db }) {
  const term = cleanTerm(args.texto);
  let query = db.from('org_brain_docs').select('titulo,contenido,tags,updated_at').is('deleted_at', null);
  if (term) query = query.or(`titulo.ilike.*${term}*,contenido.ilike.*${term}*`);
  const rows = must(await query.order('updated_at', { ascending: false }).limit(term ? 5 : 50), 'el conocimiento de la empresa');
  if (!term) return { documentos: rows.map(r => compact({ titulo: r.titulo, tags: r.tags })), nota: 'Pasa «texto» para leer el contenido de los documentos que coincidan.' };
  return { documentos: rows.map(r => compact({ titulo: r.titulo, tags: r.tags, contenido: clip(r.contenido, 6000) })) };
}

async function agregarNota(args, { db }) {
  if (!UUID.test(String(args.cliente_id || ''))) throw new ToolError('cliente_id debe ser el id que devuelve buscar_clientes.');
  const text = String(args.texto || '').trim();
  if (text.length < 3) throw new ToolError('La nota está vacía.');
  if (text.length > MAX_TEXT) throw new ToolError(`La nota supera ${MAX_TEXT} caracteres; resúmela.`);
  // add_expediente_item solo valida la empresa. La visibilidad del cliente la
  // comprobamos aquí con RLS: un asesor no anota clientes que no puede ver.
  const lead = must(await leadsQuery(db, 'id,name').eq('id', args.cliente_id).maybeSingle(), 'el cliente');
  if (!lead) throw new ToolError('No encontré ese cliente o no tienes acceso a él.');
  const title = clip(args.titulo, 120) || 'Nota desde el asistente de IA';
  const saved = await db.rpc('add_expediente_item', { p_lead_id: lead.id, p_tipo: 'nota', p_titulo: title, p_descripcion: text, p_storage_path: null, p_mime_type: null, p_size_bytes: null, p_metadata: { source: 'mcp' } });
  if (saved.error) throw new ToolError('No se guardó la nota. Revisa el expediente antes de volver a intentarlo.');
  return { guardada: true, nota_id: saved.data, cliente: lead.name, titulo: title };
}

// ─── Catálogo ────────────────────────────────────────────────────────────────

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const idProp = { type: 'string', description: 'El id del cliente tal como lo devuelve buscar_clientes.' };
const advisorProp = { type: 'string', description: 'Nombre (o parte) de un asesor. Solo tiene efecto para quien puede ver a todo el equipo.' };

export const TOOLS = [
  {
    name: 'mi_contexto', title: 'Mi contexto en Stratos', run: miContexto, annotations: READ,
    description: 'Quién es el usuario, su empresa, qué puede ver, la fecha y hora local, las etapas del pipeline, el equipo y los documentos de conocimiento. Llámala primero en cada conversación.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'buscar_clientes', title: 'Buscar clientes', run: buscarClientes, annotations: READ,
    description: 'Busca y lista clientes (leads, prospectos o pacientes) del CRM. Sin filtros devuelve los modificados más recientemente. Devuelve el total y una página de resultados con su id.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      texto: { type: 'string', description: 'Nombre, teléfono, correo, proyecto o campaña.' },
      etapa: { type: 'string', description: 'Nombre exacto de la etapa del pipeline (ver mi_contexto o resumen_pipeline).' },
      asesor: advisorProp,
      solo_calientes: { type: 'boolean', description: 'Solo clientes marcados como calientes.' },
      sin_cambios_dias: { type: 'integer', minimum: 1, description: 'Solo clientes sin cambios en el CRM desde hace al menos estos días.' },
      orden: { type: 'string', enum: ['recientes', 'prioridad', 'proxima_accion', 'antiguos'], description: 'recientes (por defecto), prioridad (mayor score), proxima_accion (la más próxima primero) o antiguos.' },
      limite: { type: 'integer', minimum: 1, maximum: 50, description: 'Resultados por página (20 por defecto).' },
      desde: { type: 'integer', minimum: 0, description: 'Desplazamiento para paginar.' },
    } },
  },
  {
    name: 'ver_cliente', title: 'Ver expediente de un cliente', run: verCliente, annotations: READ,
    description: 'Expediente completo de un cliente: datos, etapa, presupuesto, perfil, próxima acción, tareas, notas, personas relacionadas, perfilamiento y comunicaciones. Úsala antes de recomendar algo sobre un cliente concreto.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['cliente_id'], properties: {
      cliente_id: idProp,
      incluir_conversacion: { type: 'boolean', description: 'Incluir los últimos mensajes de WhatsApp con el cliente.' },
      max_notas: { type: 'integer', minimum: 0, maximum: 40, description: 'Cuántas notas recientes traer (15 por defecto).' },
    } },
  },
  {
    name: 'resumen_pipeline', title: 'Resumen del pipeline', run: resumenPipeline, annotations: READ,
    description: 'Números del pipeline: clientes por etapa, calientes, presupuesto por etapa, acciones vencidas, clientes sin próxima acción y, para quien ve al equipo, el desglose por asesor.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { asesor: advisorProp } },
  },
  {
    name: 'clientes_por_atender', title: 'Clientes por atender', run: clientesPorAtender, annotations: READ,
    description: 'A quién conviene atender ahora: acciones de hoy, acciones vencidas, clientes calientes sin próxima acción y clientes sin cambios recientes. Es el punto de partida para recomendar el trabajo del día.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      asesor: advisorProp,
      dias_sin_cambios: { type: 'integer', minimum: 1, maximum: 365, description: 'Días sin cambios para considerar a un cliente desatendido (7 por defecto).' },
      limite: { type: 'integer', minimum: 1, maximum: 30, description: 'Máximo de clientes por lista (12 por defecto).' },
    } },
  },
  {
    name: 'buscar_propiedades', title: 'Buscar en el catálogo', run: buscarPropiedades, annotations: READ,
    description: 'Busca en el catálogo de desarrollos y propiedades de la empresa: ubicación, zona, ticket, tipología, entrega, financiamiento y puntos destacados. Úsala para proponer opciones que encajen con un cliente.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      texto: { type: 'string', description: 'Nombre del desarrollo, tipología, rango de precio o característica.' },
      zona: { type: 'string', description: 'Zona o ciudad.' },
      limite: { type: 'integer', minimum: 1, maximum: 30, description: 'Máximo de resultados (12 por defecto).' },
    } },
  },
  {
    name: 'consultar_conocimiento', title: 'Conocimiento de la empresa', run: consultarConocimiento, annotations: READ,
    description: 'Documentos de conocimiento que la empresa cargó en Stratos (procesos, políticas, guiones, precios). Sin «texto» lista los títulos; con «texto» devuelve el contenido de los que coinciden.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { texto: { type: 'string', description: 'Tema o palabra a buscar.' } } },
  },
  {
    name: 'agregar_nota', title: 'Agregar nota al expediente', run: agregarNota,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    description: 'Guarda una nota en el expediente de un cliente, visible para el equipo en el CRM. Es la única herramienta que escribe. Úsala solo cuando el usuario lo pida y muéstrale antes el texto exacto.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['cliente_id', 'texto'], properties: {
      cliente_id: idProp,
      texto: { type: 'string', maxLength: MAX_TEXT, description: 'Contenido de la nota.' },
      titulo: { type: 'string', maxLength: 120, description: 'Título corto opcional.' },
    } },
  },
];

export const toolByName = name => TOOLS.find(tool => tool.name === name);
export const publicTools = () => TOOLS.map(({ run: _run, ...tool }) => tool);
