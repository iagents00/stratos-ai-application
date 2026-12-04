import { createProvisionedUser } from "../_shared/provision-user.ts";
import { PLATFORM_CRM_ACTIONS, handlePlatformCRM } from "./platform-crm.ts";
import { TENANT_PIPELINE_ACTIONS, handleTenantPipeline, sanitizePipeline, pipelineCopilotConfig } from "./tenant-pipeline.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import * as XLSX from "npm:xlsx@0.18.5";
import { decryptCredentialRows, saveTemporaryCredential } from "../_shared/temporary-credentials.ts";
import { senderQualityUrl, sameWhatsAppPhone } from "./infobip-sender.mjs";
import { ensureReadOnlySubscriptions, ReadonlySetupError } from "./infobip-readonly-setup.mjs";

const SUPABASE_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE = Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ANON = Deno.env.get("SB_ANON_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const INFOBIP_BASE_URL = (Deno.env.get("INFOBIP_BASE_URL") ?? "https://api.infobip.com").replace(/\/$/, "");
const INFOBIP_API_KEY = Deno.env.get("INFOBIP_API_KEY") ?? "";
const PLATFORM_ALERT_WEBHOOK_URL = Deno.env.get("PLATFORM_ALERT_WEBHOOK_URL") ?? "";
const PLATFORM_ALERT_WEBHOOK_SECRET = Deno.env.get("PLATFORM_ALERT_WEBHOOK_SECRET") ?? "";
const TEMP_CREDENTIALS_KEY = Deno.env.get("TEMP_CREDENTIALS_KEY") ?? "";
const READONLY_PROFILE_IN = Deno.env.get("INFOBIP_READONLY_IN_PROFILE_ID") ?? "";
const READONLY_PROFILE_ECHO = Deno.env.get("INFOBIP_READONLY_ECHO_PROFILE_ID") ?? "";
const READONLY_AUTH_ID = Deno.env.get("INFOBIP_READONLY_AUTH_ID") ?? "";
const READONLY_RECEIVER_BASE = "https://personal-n8n.suwsiw.easypanel.host/webhook";

async function subscriptionApi(path: string, options: { method?: string; body?: unknown } = {}) {
  const response = await fetch(`${INFOBIP_BASE_URL}${path}`, {
    method: options.method ?? "GET", headers: infobipHeaders(),
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(8000),
  }).catch(() => { throw new ReadonlySetupError("Infobip tardó en responder. Puedes volver a comprobar sin duplicar el alta.", "INFOBIP_TIMEOUT"); });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ReadonlySetupError("La clave de esta cuenta Infobip necesita el permiso subscriptions:manage para preparar la recepción.", "INFOBIP_PERMISSIONS");
    }
    if (response.status === 404) throw new ReadonlySetupError("No se encontró el receptor configurado en esta cuenta Infobip. Revisa la cuenta de conexión.", "INFOBIP_NOT_FOUND");
    throw new ReadonlySetupError(`Infobip no pudo guardar o comprobar la recepción (HTTP ${response.status}). Vuelve a comprobar antes de repetir el registro.`, "INFOBIP_SUBSCRIPTION");
  }
  return payload;
}

const VALID_ROLES = new Set(["super_admin", "admin", "director", "ceo", "asesor", "marketing", "colaborador"]);
const VALID_STATUSES = new Set(["draft", "waiting_customer", "meta_finished", "infobip_registering", "ready_to_test", "active", "failed", "disconnected"]);
// Módulos con acceso resuelto para el tenant neutral. El alta prepara también
// los permisos financieros; WhatsApp conserva su proceso independiente.
const MANAGED_TENANT_FEATURES = ["teamAdmin", "mktModule", "comandoDirectivo", "erp", "finanzas", "miDrive", "landingPages"] as const;
const CORE_TENANT_FEATURES = ["teamAdmin", "mktModule", "comandoDirectivo"] as const;
const MAX_CATALOG_FILE_BYTES = 15 * 1024 * 1024;
const MAX_CATALOG_ROWS = 2500;
const CATALOG_COLUMNS = [
  "desarrollo", "ubicacion", "zona", "masterbroker", "ticket", "clasificacion",
  "tipologia", "entrega", "financiamiento", "entrega_como", "highlights",
  "mantenimiento", "contacto", "asesor", "drive", "maps",
] as const;

const HEADER_ALIASES: Record<string, typeof CATALOG_COLUMNS[number]> = {
  desarrollo: "desarrollo", proyecto: "desarrollo", propiedad: "desarrollo", nombre: "desarrollo",
  ubicacion: "ubicacion", location: "ubicacion", ciudad: "ubicacion",
  zona: "zona", sector: "zona",
  masterbroker: "masterbroker", broker: "masterbroker", desarrollador: "masterbroker",
  ticket: "ticket", precio: "ticket", presupuesto: "ticket", rango: "ticket",
  clasificacion: "clasificacion", categoria: "clasificacion", tipo: "clasificacion",
  tipologia: "tipologia", recamaras: "tipologia", habitaciones: "tipologia",
  entrega: "entrega", fechaentrega: "entrega",
  financiamiento: "financiamiento", financiacion: "financiamiento",
  comoseentrega: "entrega_como", entregacomo: "entrega_como", equipamiento: "entrega_como",
  highlights: "highlights", destacados: "highlights", caracteristicas: "highlights",
  mantenimiento: "mantenimiento", cuota: "mantenimiento",
  contacto: "contacto", telefono: "contacto",
  asesor: "asesor", agente: "asesor",
  drive: "drive", carpeta: "drive", catalogo: "drive", enlace: "drive", link: "drive", documentos: "drive",
  maps: "maps", mapa: "maps", googlemaps: "maps", localizacion: "maps",
};

const cleanText = (value: unknown, max = 500) => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, max);
const headerKey = (value: unknown) => cleanText(value, 100)
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, "");
const safeExternalUrl = (value: unknown) => {
  const raw = cleanText(value, 2000);
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.toString() : null;
  } catch { return null; }
};

const workbookDownloadUrl = (source: string) => {
  let parsed: URL;
  try { parsed = new URL(source); } catch { throw new Error("Pega un enlace completo que empiece por https://."); }
  if (parsed.protocol !== "https:") throw new Error("El enlace del catálogo debe usar https://.");
  const host = parsed.hostname.toLowerCase();
  const googleSheet = parsed.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  if (host === "docs.google.com" && googleSheet) {
    return `https://docs.google.com/spreadsheets/d/${googleSheet[1]}/export?format=xlsx`;
  }
  const googleDrive = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (host === "drive.google.com" && googleDrive) {
    return `https://drive.usercontent.google.com/download?id=${googleDrive[1]}&export=download&confirm=t`;
  }
  const allowed = host === "1drv.ms" || host === "onedrive.live.com" || host.endsWith(".sharepoint.com")
    || host === "drive.usercontent.google.com" || host === "docs.googleusercontent.com";
  if (!allowed) throw new Error("Usa un enlace público de Google Sheets, Google Drive, OneDrive o SharePoint.");
  if ((host === "onedrive.live.com" || host.endsWith(".sharepoint.com")) && !parsed.searchParams.has("download")) {
    parsed.searchParams.set("download", "1");
  }
  return parsed.toString();
};

async function readCatalogWorkbook(source: string) {
  const downloadUrl = workbookDownloadUrl(source);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let response: Response;
  try { response = await fetch(downloadUrl, { redirect: "follow", signal: controller.signal }); }
  catch (error) {
    if ((error as Error)?.name === "AbortError") throw new Error("El enlace tardó demasiado. Comprueba que sea público.");
    throw new Error("No se pudo descargar el catálogo. Comprueba que cualquiera con el enlace pueda verlo.");
  } finally { clearTimeout(timeout); }
  if (!response.ok) throw new Error(`No se pudo descargar el catálogo (HTTP ${response.status}). Comprueba que el enlace sea público.`);
  const declaredSize = Number(response.headers.get("content-length") || 0);
  if (declaredSize > MAX_CATALOG_FILE_BYTES) throw new Error("El archivo supera el máximo de 15 MB.");
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("text/html")) throw new Error("El enlace abrió una pantalla de acceso. Comparte el archivo para cualquiera con el enlace.");
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_CATALOG_FILE_BYTES) throw new Error("El archivo supera el máximo de 15 MB.");

  let workbook: XLSX.WorkBook;
  try { workbook = XLSX.read(new Uint8Array(bytes), { type: "array", cellDates: true }); }
  catch { throw new Error("El enlace no contiene un Excel válido (.xlsx o .xls)."); }

  const rows: Array<Record<string, string | null>> = [];
  const sheets: Array<{ name: string; rows: number }> = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: "" }) as unknown[][];
    let headerIndex = -1;
    let columns = new Map<number, typeof CATALOG_COLUMNS[number]>();
    for (let index = 0; index < Math.min(matrix.length, 25); index += 1) {
      const candidate = new Map<number, typeof CATALOG_COLUMNS[number]>();
      (matrix[index] || []).forEach((cell, cellIndex) => {
        const field = HEADER_ALIASES[headerKey(cell)];
        if (field && ![...candidate.values()].includes(field)) candidate.set(cellIndex, field);
      });
      if ([...candidate.values()].includes("desarrollo")) { headerIndex = index; columns = candidate; break; }
    }
    if (headerIndex < 0) continue;
    let sheetRows = 0;
    for (let rowIndex = headerIndex + 1; rowIndex < matrix.length && rows.length < MAX_CATALOG_ROWS; rowIndex += 1) {
      const sourceRow = matrix[rowIndex] || [];
      const row: Record<string, string | null> = {};
      for (const field of CATALOG_COLUMNS) row[field] = null;
      for (const [cellIndex, field] of columns) {
        const address = XLSX.utils.encode_cell({ r: rowIndex, c: cellIndex });
        const cell = sheet[address] as XLSX.CellObject & { l?: { Target?: string } };
        const linked = safeExternalUrl(cell?.l?.Target);
        const value = cleanText(sourceRow[cellIndex], field === "drive" || field === "maps" ? 2000 : 500);
        row[field] = (field === "drive" || field === "maps") ? (linked || safeExternalUrl(value)) : (value || null);
      }
      const developmentColumn = [...columns.entries()].find(([, field]) => field === "desarrollo")?.[0];
      if (!row.desarrollo || developmentColumn == null) continue;
      if (!row.drive) {
        const address = XLSX.utils.encode_cell({ r: rowIndex, c: developmentColumn });
        const linked = safeExternalUrl((sheet[address] as XLSX.CellObject & { l?: { Target?: string } })?.l?.Target);
        if (linked?.includes("drive.google") || linked?.includes("sharepoint") || linked?.includes("1drv.ms")) row.drive = linked;
      }
      row.seccion = slugify(sheetName) || "catalogo";
      row.seccion_nombre = cleanText(sheetName, 120) || "Catálogo";
      rows.push(row);
      sheetRows += 1;
    }
    if (sheetRows) sheets.push({ name: cleanText(sheetName, 120), rows: sheetRows });
    if (rows.length >= MAX_CATALOG_ROWS) break;
  }
  if (!rows.length) throw new Error("No encontré una columna llamada Desarrollo, Proyecto, Propiedad o Nombre en el Excel.");
  return {
    rows,
    sheets,
    withDrive: rows.filter(row => Boolean(row.drive)).length,
    truncated: rows.length >= MAX_CATALOG_ROWS,
  };
}

const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
});

const respond = (body: unknown, status: number, origin: string | null) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...cors(origin) },
  });

async function deliverPlatformAlert(
  admin: any,
  eventId: string,
  payload: Record<string, unknown>,
) {
  if (!PLATFORM_ALERT_WEBHOOK_URL) {
    await admin.from("platform_admin_events").update({ notification_status: "not_configured" }).eq("id", eventId);
    return "not_configured";
  }
  try {
    const response = await fetch(PLATFORM_ALERT_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(PLATFORM_ALERT_WEBHOOK_SECRET ? { Authorization: `Bearer ${PLATFORM_ALERT_WEBHOOK_SECRET}` } : {}),
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw new Error(`Webhook HTTP ${response.status}`);
    await admin.from("platform_admin_events").update({
      notification_status: "sent", notification_attempts: 1,
      notification_error: null, notified_at: new Date().toISOString(),
    }).eq("id", eventId);
    return "sent";
  } catch (error) {
    await admin.from("platform_admin_events").update({
      notification_status: "failed", notification_attempts: 1,
      notification_error: String((error as Error)?.message || error).slice(0, 500),
    }).eq("id", eventId);
    return "failed";
  }
}

const slugify = (value: string) => value
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);

const normalizePhone = (value: unknown) => {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
};

const infobipHeaders = () => ({
  Authorization: INFOBIP_API_KEY.startsWith("App ") ? INFOBIP_API_KEY : `App ${INFOBIP_API_KEY}`,
  "Content-Type": "application/json",
});

const rowsFrom = (payload: unknown): Array<Record<string, unknown>> => {
  if (Array.isArray(payload)) return payload.filter(row => row && typeof row === "object") as Array<Record<string, unknown>>;
  if (!payload || typeof payload !== "object") return [];
  const object = payload as Record<string, unknown>;
  for (const key of ["results", "senders", "data", "items"]) {
    if (Array.isArray(object[key])) return rowsFrom(object[key]);
  }
  return [];
};

const senderPhone = (row: Record<string, unknown>) => normalizePhone(
  row.sender ?? row.phoneNumber ?? row.displayPhoneNumber ?? row.number ?? row.phone,
);

function tempPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#";
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, b => alphabet[b % alphabet.length]).join("");
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors(origin) });
  if (req.method !== "POST") return respond({ ok: false, error: "method_not_allowed" }, 405, origin);
  if (!SUPABASE_URL || !SERVICE_ROLE || !ANON) return respond({ ok: false, error: "server_misconfigured" }, 500, origin);

  const authorization = req.headers.get("authorization") ?? "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) return respond({ ok: false, error: "Tu sesión venció. Vuelve a entrar." }, 401, origin);

  const userClient = createClient(SUPABASE_URL, ANON, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData?.user?.id) return respond({ ok: false, error: "Sesión inválida." }, 401, origin);

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
  const callerId = authData.user.id;
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return respond({ ok: false, error: "bad_json" }, 400, origin); }
  const action = String(body.action ?? "bootstrap");
  if (TENANT_PIPELINE_ACTIONS.has(action)) {
    try {
      const result = await handleTenantPipeline(admin, callerId, action, body);
      return respond(result.body, result.status, origin);
    } catch {
      return respond({ ok: false, error: "No se pudo completar la configuración del pipeline." }, 500, origin);
    }
  }
  let scopeSchemaReady = true;
  let partnerSchemaReady = true;
  let { data: platformAdmin, error: platformAdminError } = await admin.from("platform_admins")
    .select("user_id, active, scope_organization_id, company_limit, support_only").eq("user_id", callerId).eq("active", true).maybeSingle();
  // Despliegue compatible en dos pasos: la interfaz y las acciones de pipeline
  // pueden salir antes que la migración 244. Mientras la columna de alcance no
  // exista solo operan los platform_admins raíz ya autorizados; nunca se infiere
  // ni se concede un scope desde el cliente.
  if (platformAdminError?.code === "42703") {
    partnerSchemaReady = false;
    const scopedFallback = await admin.from("platform_admins")
      .select("user_id, active, scope_organization_id").eq("user_id", callerId).eq("active", true).maybeSingle();
    if (scopedFallback.error?.code === "42703") {
      scopeSchemaReady = false;
      const legacyFallback = await admin.from("platform_admins")
        .select("user_id, active").eq("user_id", callerId).eq("active", true).maybeSingle();
      platformAdmin = legacyFallback.data
        ? { ...legacyFallback.data, scope_organization_id: null, company_limit: null, support_only: true }
        : null;
      platformAdminError = legacyFallback.error;
    } else {
      platformAdmin = scopedFallback.data
        ? { ...scopedFallback.data, company_limit: null, support_only: true }
        : null;
      platformAdminError = scopedFallback.error;
    }
  }
  if (platformAdminError) return respond({ ok: false, error: platformAdminError.message }, 500, origin);
  if (!platformAdmin) return respond({ ok: false, error: "Acceso restringido a administradores de plataforma." }, 403, origin);
  const { data: callerProfile, error: callerProfileError } = await admin.from("profiles")
    .select("id,active").eq("id", callerId).maybeSingle();
  if (callerProfileError) return respond({ ok: false, error: "No se pudo verificar el estado del operador." }, 503, origin);
  // Algunas cuentas raíz antiguas no tienen perfil CRM; platform_admins sigue
  // siendo su autorización. Una baja explícita de perfil sí revoca acceso.
  if (callerProfile?.active === false) {
    return respond({ ok: false, error: "El acceso del operador está desactivado." }, 403, origin);
  }

  // Un operador raíz (scope NULL) ve toda la plataforma. Un distribuidor ve
  // únicamente su organización y las empresas que creó debajo de ella. La
  // comprobación vive en servidor: ocultar opciones en React no sería control
  // de acceso y expondría clientes de otros distribuidores.
  const scopeOrganizationId = platformAdmin.scope_organization_id as string | null;
  const isRootAdmin = !scopeOrganizationId;
  const companyLimit = platformAdmin.company_limit == null ? null : Number(platformAdmin.company_limit);
  const organizationIsVisible = async (organizationId: string) => {
    if (!organizationId) return false;
    if (!scopeOrganizationId) return true;
    const { data } = await admin.from("organizations").select("id")
      .eq("id", organizationId)
      .or(`id.eq.${scopeOrganizationId},parent_organization_id.eq.${scopeOrganizationId}`)
      .maybeSingle();
    return Boolean(data?.id);
  };

  // PostgREST caps each response. Walk every page so license counts and
  // administrator readiness stay correct after the first 1,000 profiles.
  const allRows = async (query: any) => {
    const rows: any[] = [];
    for (let offset = 0; ; offset += 500) {
      const result = await query.range(offset, offset + 499);
      if (result.error) return { data: null, error: result.error };
      rows.push(...(result.data || []));
      if ((result.data || []).length < 500) return { data: rows, error: null };
    }
  };

  const visibleOrganizations = async () => {
    let query = scopeSchemaReady
      ? admin.from("organizations")
        .select("id,name,slug,plan,seats,active,subscription_status,meta_config,parent_organization_id,created_at,updated_at")
        .order("created_at", { ascending: false })
      : admin.from("organizations")
        .select("id,name,slug,plan,seats,active,subscription_status,meta_config,created_at,updated_at")
        .order("created_at", { ascending: false });
    if (scopeOrganizationId) {
      // La organización del partner es el contenedor administrativo. Sus
      // operadores trabajan únicamente con las empresas cliente que crearon.
      query = query.eq("parent_organization_id", scopeOrganizationId);
    }
    return await allRows(query.order("id"));
  };

  const visibleTemporaryCredentialRows = async (visibleIds: string[]) => {
    let query = admin.from("temporary_login_credentials")
      .select("user_id,organization_id,user_name,login_email,encrypted_password,encryption_iv,key_version,created_at")
      .order("created_at", { ascending: false });
    if (!isRootAdmin) {
      const allowed = [...new Set([scopeOrganizationId, ...visibleIds].filter(Boolean))] as string[];
      if (!allowed.length) return { data: [], error: null };
      query = query.in("organization_id", allowed);
    }
    return await query;
  };

  try {
    if (PLATFORM_CRM_ACTIONS.has(action)) {
      const result = await handlePlatformCRM(admin, callerId, action, body);
      return respond(result.body, result.status, origin);
    }
    if (action === "bootstrap") {
      const orgs = await visibleOrganizations();
      if (orgs.error) throw orgs.error;
      const organizations = (orgs.data ?? []).filter(row => {
        if (isRootAdmin) return true;
        const meta = row.meta_config && typeof row.meta_config === "object"
          ? row.meta_config as Record<string, unknown> : {};
        const platform = meta.platform && typeof meta.platform === "object"
          ? meta.platform as Record<string, unknown> : {};
        return platform.kind !== "partner";
      });
      const visibleIds = organizations.map(row => row.id);
      const [profiles, channels, runs, events, partners] = await Promise.all([
        visibleIds.length
          ? allRows(admin.from("profiles").select("id,organization_id,name,role,active,phone").in("organization_id", visibleIds).order("name").order("id"))
          : Promise.resolve({ data: [], error: null }),
        visibleIds.length
          ? admin.from("whatsapp_numero_asesor").select("id,organization_id,numero_whatsapp,asesor_id,asesor_name,waba_id,phone_number_id,estado_conexion,quality_rating,active,updated_at").in("organization_id", visibleIds).order("updated_at", { ascending: false })
          : Promise.resolve({ data: [], error: null }),
        visibleIds.length
          ? admin.from("whatsapp_onboarding_runs").select("*").in("organization_id", visibleIds).order("created_at", { ascending: false }).limit(300)
          : Promise.resolve({ data: [], error: null }),
        isRootAdmin && partnerSchemaReady
          ? admin.from("platform_admin_events").select("*").order("created_at", { ascending: false }).limit(100)
          : Promise.resolve({ data: [], error: null }),
        isRootAdmin && partnerSchemaReady && scopeSchemaReady
          ? admin.from("platform_admins")
            .select("user_id,active,scope_organization_id,company_limit,support_only,granted_at,profiles!platform_admins_user_id_fkey(name),organizations!platform_admins_scope_organization_id_fkey(id,name,slug,active)")
            .not("scope_organization_id", "is", null).order("granted_at", { ascending: false })
          : Promise.resolve({ data: [], error: null }),
      ]);
      const firstError = profiles.error || channels.error || runs.error || events.error || partners.error;
      if (firstError) throw firstError;
      const scopedCompanyCount = scopeOrganizationId ? organizations.length : null;
      return respond({
        ok: true,
        organizations, profiles: profiles.data ?? [],
        channels: channels.data ?? [], runs: runs.data ?? [], events: events.data ?? [],
        partners: partners.data ?? [],
        access: {
          root: isRootAdmin, scopeOrganizationId,
          supportOnly: platformAdmin.support_only !== false,
          companyLimit, companiesUsed: scopedCompanyCount,
          scopeReady: scopeSchemaReady && partnerSchemaReady,
        },
        provider: {
          infobipConfigured: Boolean(INFOBIP_API_KEY),
          portalRegistrationReady: Boolean(INFOBIP_API_KEY),
          readonlySetupReady: Boolean(INFOBIP_API_KEY && READONLY_PROFILE_IN && READONLY_PROFILE_ECHO && READONLY_AUTH_ID),
          embeddedSignupReady: Boolean(INFOBIP_API_KEY),
        },
      }, 200, origin);
    }

    if (action === "list_platform_users") {
      if (!isRootAdmin) return respond({ ok: false, error: "Esta acción requiere administración raíz." }, 403, origin);
      // Proyección service-only: Auth Admin listUsers falla al decodificar
      // algunos campos NULL históricos. No modificar identidades para listarlas.
      const { data, error } = await admin.rpc("fn_platform_list_users", { p_actor_id: callerId });
      if (error) return respond({ ok: false, error: error.message, code: error.code }, error.code === "42501" ? 403 : 500, origin);
      return respond({ ok: true, ...data }, 200, origin);
    }

    if (action === "update_platform_user" || action === "update_platform_company") {
      if (!isRootAdmin) return respond({ ok: false, error: "Esta acción requiere administración raíz." }, 403, origin);
      // Las organizaciones históricas incluyen UUIDs sin versión RFC. PostgreSQL
      // los acepta; validamos formato sin excluir Duke ni otras cuentas antiguas.
      const entityUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const updatedAt = String(body.expected_updated_at || "");
      const name = String(body.name ?? "").trim();
      const organizationId = String(body.organization_id ?? "");
      if (!entityUuid.test(organizationId) || !updatedAt || Number.isNaN(Date.parse(updatedAt))
          || !name || name.length > 120 || typeof body.active !== "boolean") {
        return respond({ ok: false, error: "Empresa, nombre, estado o versión inválidos." }, 400, origin);
      }
      let result: any;
      if (action === "update_platform_user") {
        const userId = String(body.user_id ?? "");
        const role = String(body.role ?? "");
        if (!entityUuid.test(userId) || !VALID_ROLES.has(role)
            || typeof body.is_marketing_admin !== "boolean" || typeof body.crm_only !== "boolean"
            || (body.area != null && (typeof body.area !== "string" || body.area.length > 120))
            || (body.confirm_move != null && typeof body.confirm_move !== "boolean")) {
          return respond({ ok: false, error: "Datos o permisos de usuario inválidos." }, 400, origin);
        }
        result = await admin.rpc("fn_platform_update_user", {
          p_actor_id: callerId, p_user_id: userId, p_expected_updated_at: updatedAt,
          p_name: name, p_role: role, p_active: body.active, p_organization_id: organizationId,
          p_is_marketing_admin: body.is_marketing_admin, p_crm_only: body.crm_only,
          p_area: body.area == null ? null : body.area, p_confirm_move: body.confirm_move === true,
        });
      } else {
        const seats = Number(body.seats);
        if (name.length < 2 || !Number.isInteger(seats) || seats < 1 || seats > 1000) {
          return respond({ ok: false, error: "Elige un nombre y entre 1 y 1000 licencias enteras." }, 400, origin);
        }
        result = await admin.rpc("fn_platform_update_company", {
          p_actor_id: callerId, p_organization_id: organizationId, p_expected_updated_at: updatedAt,
          p_name: name, p_seats: seats, p_active: body.active,
        });
      }
      if (result.error) {
        const statuses: Record<string, number> = { "40001": 409, "23514": 409, "42501": 403, "22023": 400, "P0002": 404 };
        return respond({ ok: false, error: result.error.message, code: result.error.code }, statuses[result.error.code] || 500, origin);
      }
      return respond({ ok: true, ...result.data }, 200, origin);
    }

    if (action === "list_temporary_credentials") {
      const orgs = await visibleOrganizations();
      if (orgs.error) throw orgs.error;
      const visibleIds = (orgs.data ?? []).filter(row => {
        const meta = row.meta_config && typeof row.meta_config === "object"
          ? row.meta_config as Record<string, unknown> : {};
        const platform = meta.platform && typeof meta.platform === "object"
          ? meta.platform as Record<string, unknown> : {};
        return platform.kind !== "partner";
      }).map(row => row.id);
      const credentialRows = await visibleTemporaryCredentialRows(visibleIds);
      if (credentialRows.error) throw credentialRows.error;
      const credentials = await decryptCredentialRows(credentialRows.data ?? [], TEMP_CREDENTIALS_KEY);
      try {
        await admin.from("audit_log").insert({
          actor_id: callerId,
          entity_type: "auth",
          action: "TEMP_CREDENTIALS_VIEWED",
          metadata: { count: credentials.length, scope_organization_id: scopeOrganizationId, at: new Date().toISOString() },
        });
      } catch { /* auditoría best-effort; no bloquear soporte */ }
      return respond({ ok: true, credentials }, 200, origin);
    }

    if (action === "get_pipeline") {
      const organizationId = String(body.organization_id ?? "");
      if (!await organizationIsVisible(organizationId)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      const [{ data: organization, error: orgError }, { data: leadStages, error: leadsError }] = await Promise.all([
        admin.from("organizations").select("id,name,meta_config,updated_at").eq("id", organizationId).maybeSingle(),
        admin.from("leads").select("stage").eq("organization_id", organizationId).is("deleted_at", null).limit(5000),
      ]);
      if (orgError || leadsError) throw orgError || leadsError;
      if (!organization) return respond({ ok: false, error: "La empresa no existe." }, 404, origin);
      const usage: Record<string, number> = {};
      for (const row of leadStages ?? []) {
        const stage = String(row.stage ?? "").trim();
        if (stage) usage[stage] = (usage[stage] ?? 0) + 1;
      }
      const meta = organization.meta_config && typeof organization.meta_config === "object"
        ? organization.meta_config as Record<string, unknown> : {};
      const crm = meta.crm && typeof meta.crm === "object"
        ? meta.crm as Record<string, unknown> : {};
      return respond({
        ok: true,
        organization: { id: organization.id, name: organization.name },
        pipeline: Array.isArray(crm.pipeline) ? crm.pipeline : null,
        usage, updated_at: organization.updated_at,
        copilot: pipelineCopilotConfig({crm}),
      }, 200, origin);
    }

    if (action === "get_catalog") {
      const organizationId = String(body.organization_id ?? "");
      if (!await organizationIsVisible(organizationId)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      const [{ data: organization, error: orgError }, countResult, sampleResult] = await Promise.all([
        admin.from("organizations").select("id,name,meta_config").eq("id", organizationId).maybeSingle(),
        admin.from("catalogo_proyectos").select("id", { count: "exact", head: true })
          .eq("organization_id", organizationId).eq("visible", true),
        admin.from("catalogo_proyectos")
          .select("desarrollo,ubicacion,ticket,drive,seccion_nombre,origen")
          .eq("organization_id", organizationId).eq("visible", true)
          .order("created_at", { ascending: false }).limit(12),
      ]);
      if (orgError || countResult.error || sampleResult.error) throw orgError || countResult.error || sampleResult.error;
      if (!organization) return respond({ ok: false, error: "La empresa no existe." }, 404, origin);
      const meta = organization.meta_config && typeof organization.meta_config === "object"
        ? organization.meta_config as Record<string, unknown> : {};
      return respond({
        ok: true,
        organization: { id: organization.id, name: organization.name },
        total: countResult.count ?? 0,
        sample: sampleResult.data ?? [],
        catalog: meta.catalog && typeof meta.catalog === "object" ? meta.catalog : null,
      }, 200, origin);
    }

    if (action === "preview_catalog") {
      const organizationId = String(body.organization_id ?? "");
      const sourceUrl = String(body.source_url ?? "").trim();
      if (!await organizationIsVisible(organizationId)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      if (!sourceUrl) return respond({ ok: false, error: "Pega el enlace público del Excel o Google Sheet." }, 400, origin);
      const parsed = await readCatalogWorkbook(sourceUrl);
      return respond({
        ok: true,
        summary: { total: parsed.rows.length, with_drive: parsed.withDrive, sheets: parsed.sheets, truncated: parsed.truncated },
        sample: parsed.rows.slice(0, 12),
      }, 200, origin);
    }

    if (action === "import_catalog") {
      const organizationId = String(body.organization_id ?? "");
      const sourceUrl = String(body.source_url ?? "").trim();
      if (!await organizationIsVisible(organizationId)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      if (!sourceUrl) return respond({ ok: false, error: "Pega el enlace público del Excel o Google Sheet." }, 400, origin);
      const { data: organization, error: orgError } = await admin.from("organizations")
        .select("id,name,meta_config").eq("id", organizationId).maybeSingle();
      if (orgError) throw orgError;
      if (!organization) return respond({ ok: false, error: "La empresa no existe." }, 404, origin);

      const parsed = await readCatalogWorkbook(sourceUrl);
      if (body.mode === "append") {
        const { data, error } = await admin.rpc("fn_append_catalog_properties", {
          p_org: organizationId,
          p_rows: parsed.rows,
          p_import: { sourceUrl, importedAt: new Date().toISOString(), importedBy: callerId, sheets: parsed.sheets },
        });
        if (error) throw error;
        return respond({ ok: true, ...data }, 200, origin);
      }
      const batchOrigin = `admin:${crypto.randomUUID()}`;
      const payload = parsed.rows.map(row => ({
        organization_id: organizationId,
        seccion: row.seccion,
        seccion_nombre: row.seccion_nombre,
        desarrollo: row.desarrollo,
        ubicacion: row.ubicacion,
        zona: row.zona,
        masterbroker: row.masterbroker,
        ticket: row.ticket,
        clasificacion: row.clasificacion,
        tipologia: row.tipologia,
        entrega: row.entrega,
        financiamiento: row.financiamiento,
        entrega_como: row.entrega_como,
        highlights: row.highlights,
        mantenimiento: row.mantenimiento,
        contacto: row.contacto,
        asesor: row.asesor,
        drive: row.drive,
        maps: row.maps,
        visible: false,
        origen: batchOrigin,
      }));

      let activated = false;
      try {
        for (let index = 0; index < payload.length; index += 400) {
          const { error } = await admin.from("catalogo_proyectos").insert(payload.slice(index, index + 400));
          if (error) throw error;
        }
        const { error: activateError } = await admin.from("catalogo_proyectos")
          .update({ visible: true }).eq("organization_id", organizationId).eq("origen", batchOrigin);
        if (activateError) throw activateError;
        activated = true;

        // Las cargas anteriores se conservan para reversa, pero quedan ocultas.
        // Las propiedades añadidas manualmente desde el CRM (`origen=app`) no se tocan.
        const [hideLegacy, hideImports] = await Promise.all([
          admin.from("catalogo_proyectos").update({ visible: false })
            .eq("organization_id", organizationId).eq("visible", true).is("origen", null),
          admin.from("catalogo_proyectos").update({ visible: false })
            .eq("organization_id", organizationId).eq("visible", true)
            .not("origen", "is", null).neq("origen", "app").not("origen", "like", "admin-append:%").neq("origen", batchOrigin),
        ]);
        if (hideLegacy.error || hideImports.error) throw hideLegacy.error || hideImports.error;

        const meta = organization.meta_config && typeof organization.meta_config === "object"
          ? organization.meta_config as Record<string, unknown> : {};
        const nextMeta = {
          ...meta,
          catalog: {
            sourceUrl,
            importedAt: new Date().toISOString(),
            importedBy: callerId,
            origin: batchOrigin,
            total: payload.length,
            withDrive: parsed.withDrive,
            sheets: parsed.sheets,
          },
        };
        const { error: metaError } = await admin.from("organizations")
          .update({ meta_config: nextMeta }).eq("id", organizationId);
        if (metaError) throw metaError;
      } catch (error) {
        if (!activated) {
          await admin.from("catalogo_proyectos").update({ visible: false })
            .eq("organization_id", organizationId).eq("origen", batchOrigin);
        }
        throw error;
      }

      return respond({
        ok: true,
        total: payload.length,
        with_drive: parsed.withDrive,
        sheets: parsed.sheets,
        origin: batchOrigin,
      }, 200, origin);
    }

    if (action === "save_pipeline") {
      const organizationId = String(body.organization_id ?? "");
      if (!await organizationIsVisible(organizationId)) return respond({ok:false,error:"No tienes acceso a esa empresa."},403,origin);
      const sanitized = sanitizePipeline(body.pipeline);
      if (sanitized.error) return respond({ok:false,error:sanitized.error},400,origin);
      const {data,error} = await admin.rpc("fn_company_pipeline_publish",{
        p_actor_id:callerId,p_organization_id:organizationId,p_expected_updated_at:body.expected_updated_at || null,
        p_pipeline:sanitized.pipeline,p_copilot:body.copilot ?? null,
      });
      if (error) return respond({ok:false,error:error.code === "40001" || error.code === "22023" || error.code === "42501" ? error.message : "No se pudo guardar el pipeline."},
        error.code === "40001" ? 409 : error.code === "22023" ? 400 : error.code === "42501" ? 403 : 503,origin);
      return respond(data,200,origin);
    }

    if (action === "create_partner") {
      if (!isRootAdmin) return respond({ ok: false, error: "Solo Stratos puede crear administradores partner." }, 403, origin);
      if (!scopeSchemaReady || !partnerSchemaReady) {
        return respond({ ok: false, error: "Primero debe publicarse la migración segura de partners y cupos." }, 503, origin);
      }
      const name = String(body.name ?? "").trim();
      const slug = slugify(String(body.slug || name));
      const adminName = String(body.admin_name ?? "").trim();
      const email = String(body.email ?? "").trim().toLowerCase();
      const companyLimitValue = Math.trunc(Number(body.company_limit ?? 0));
      const password = String(body.password ?? "") || tempPassword();
      if (name.length < 2 || !slug) return respond({ ok: false, error: "Escribe un nombre válido para el partner." }, 400, origin);
      if (!adminName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return respond({ ok: false, error: "Nombre y correo válido del administrador son obligatorios." }, 400, origin);
      }
      if (companyLimitValue < 1 || companyLimitValue > 10000) {
        return respond({ ok: false, error: "El cupo debe estar entre 1 y 10.000 empresas." }, 400, origin);
      }
      if (password.length < 12) return respond({ ok: false, error: "La contraseña debe tener al menos 12 caracteres." }, 400, origin);

      const partnerMeta = {
        platform: { kind: "partner", companyLimit: companyLimitValue },
        onboarding: { status: "partner_ready", createdFrom: "platform_admin", createdAt: new Date().toISOString() },
        features: { crm: false, teamAdmin: false, whatsappSignup: false, whatsappModule: false, whatsappChat: false },
      };
      const { data: partnerOrganization, error: partnerError } = await admin.from("organizations").insert({
        name, slug, seats: 1, plan: "custom", active: true,
        subscription_status: "active", meta_config: partnerMeta, parent_organization_id: null,
      }).select("id,name,slug,active,created_at").single();
      if (partnerError?.code === "23505") return respond({ ok: false, error: "Ya existe un partner con ese nombre o identificador." }, 409, origin);
      if (partnerError) throw partnerError;

      const { data: created, error: createError } = await createProvisionedUser(admin, {
        email, password, email_confirm: true, user_metadata: { name: adminName },
        app_metadata: { stratos_organization_id: partnerOrganization.id, stratos_role: "super_admin" },
      });
      if (createError) throw createError;
      const userId = created.user?.id;
      if (!userId) throw new Error("Auth no devolvió el id del administrador partner.");
      const { error: profileError } = await admin.from("profiles").update({ recovery_email: email })
        .eq("id", userId).eq("organization_id", partnerOrganization.id).select("id").single();
      if (profileError) {
        await admin.auth.admin.updateUserById(userId, { ban_duration: "876000h" }).catch(() => null);
        throw profileError;
      }
      const { error: grantError } = await admin.from("platform_admins").insert({
        user_id: userId, active: true, granted_by: callerId,
        scope_organization_id: partnerOrganization.id,
        company_limit: companyLimitValue, support_only: true,
        note: `Partner: ${name}`,
      });
      if (grantError) throw grantError;

      let credentialSaved = true;
      try {
        await saveTemporaryCredential(admin, TEMP_CREDENTIALS_KEY, {
          user_id: userId, organization_id: partnerOrganization.id,
          user_name: adminName, login_email: email, password, created_by: callerId,
        });
      } catch (error) {
        credentialSaved = false;
        console.error("[temporary-credentials] partner save failed:", (error as Error)?.message || error);
      }

      const eventPayload = {
        type: "partner_created", partner_id: partnerOrganization.id,
        partner_name: partnerOrganization.name, admin_name: adminName,
        admin_email: email, company_limit: companyLimitValue,
        created_by: callerId, created_at: new Date().toISOString(),
      };
      const { data: event } = await admin.from("platform_admin_events").insert({
        event_type: "partner_created", actor_user_id: callerId,
        partner_organization_id: partnerOrganization.id, payload: eventPayload,
      }).select("id").single();
      const notificationStatus = event?.id
        ? await deliverPlatformAlert(admin, event.id, eventPayload)
        : "failed";
      return respond({
        ok: true, partner: partnerOrganization,
        user: { id: userId, name: adminName, email },
        temp_password: password, company_limit: companyLimitValue,
        credential_saved: credentialSaved,
        notification_status: notificationStatus,
      }, 200, origin);
    }

    if (action === "update_partner_quota") {
      if (!isRootAdmin) return respond({ ok: false, error: "Solo Stratos puede cambiar cupos." }, 403, origin);
      if (!partnerSchemaReady) return respond({ ok: false, error: "La gestión de cupos todavía no está habilitada." }, 503, origin);
      const userId = String(body.user_id ?? "");
      const nextLimit = Math.trunc(Number(body.company_limit ?? 0));
      if (!userId || nextLimit < 1 || nextLimit > 10000) {
        return respond({ ok: false, error: "Selecciona un partner y un cupo entre 1 y 10.000." }, 400, origin);
      }
      const { data: target, error: targetError } = await admin.from("platform_admins")
        .select("user_id,scope_organization_id,company_limit").eq("user_id", userId).not("scope_organization_id", "is", null).maybeSingle();
      if (targetError) throw targetError;
      if (!target) return respond({ ok: false, error: "No encontré ese administrador partner." }, 404, origin);
      const { count, error: countError } = await admin.from("organizations").select("id", { count: "exact", head: true })
        .eq("parent_organization_id", target.scope_organization_id);
      if (countError) throw countError;
      if (nextLimit < (count ?? 0)) {
        return respond({ ok: false, error: `Ese partner ya creó ${count ?? 0} empresas. El cupo no puede quedar por debajo de ese uso.` }, 409, origin);
      }
      const { error: updateError } = await admin.from("platform_admins").update({ company_limit: nextLimit }).eq("user_id", userId);
      if (updateError) throw updateError;
      const eventPayload = {
        type: "quota_changed", partner_id: target.scope_organization_id,
        previous_limit: target.company_limit, company_limit: nextLimit,
        companies_used: count ?? 0, changed_by: callerId, changed_at: new Date().toISOString(),
      };
      const { data: event } = await admin.from("platform_admin_events").insert({
        event_type: "quota_changed", actor_user_id: callerId,
        partner_organization_id: target.scope_organization_id, payload: eventPayload,
      }).select("id").single();
      const notificationStatus = event?.id ? await deliverPlatformAlert(admin, event.id, eventPayload) : "failed";
      return respond({ ok: true, company_limit: nextLimit, companies_used: count ?? 0, notification_status: notificationStatus }, 200, origin);
    }

    if (action === "save_company_setup") {
      if (!isRootAdmin) return respond({ ok: false, error: "Solo Stratos puede cambiar módulos y licencias." }, 403, origin);
      const organizationId = String(body.organization_id ?? "");
      const expectedUpdatedAt = String(body.updated_at ?? "");
      const requestedSeats = Number(body.seats);
      const inputFeatures = body.features;
      if (!organizationId || !expectedUpdatedAt || !Number.isInteger(requestedSeats) || requestedSeats < 1 || requestedSeats > 1000) {
        return respond({ ok: false, error: "Empresa, versión y licencias entre 1 y 1.000 son obligatorias." }, 400, origin);
      }
      if (!inputFeatures || typeof inputFeatures !== "object" || Array.isArray(inputFeatures)) {
        return respond({ ok: false, error: "Selecciona los módulos de la empresa." }, 400, origin);
      }
      const features = inputFeatures as Record<string, unknown>;
      if (Object.keys(features).some(key => !MANAGED_TENANT_FEATURES.includes(key as typeof MANAGED_TENANT_FEATURES[number]))
          || CORE_TENANT_FEATURES.some(key => typeof features[key] !== "boolean")
          || Object.values(features).some(value => typeof value !== "boolean")) {
        return respond({ ok: false, error: "La selección contiene un módulo no administrable." }, 400, origin);
      }
      const { data: company, error: companyError } = await admin.from("organizations")
        .select("id,name,seats,meta_config,updated_at,parent_organization_id")
        .eq("id", organizationId).maybeSingle();
      if (companyError) throw companyError;
      const meta = company?.meta_config && typeof company.meta_config === "object" && !Array.isArray(company.meta_config)
        ? company.meta_config as Record<string, unknown> : null;
      const onboarding = meta?.onboarding && typeof meta.onboarding === "object"
        ? meta.onboarding as Record<string, unknown> : null;
      const platform = meta?.platform && typeof meta.platform === "object"
        ? meta.platform as Record<string, unknown> : null;
      // Las configuraciones históricas de Duke y demás clientes viven en código.
      // Nunca migrarlas implícitamente desde esta pantalla.
      if (!company || onboarding?.createdFrom !== "whatsapp_admin" || platform?.kind === "partner") {
        return respond({ ok: false, error: "Esta empresa usa configuración personalizada. No se modifica desde aquí." }, 403, origin);
      }
      if (company.updated_at !== expectedUpdatedAt) {
        return respond({ ok: false, error: "La empresa cambió desde que abriste la pantalla. Actualiza antes de guardar." }, 409, origin);
      }
      const { count: activeUsers, error: countError } = await admin.from("profiles")
        .select("id", { count: "exact", head: true }).eq("organization_id", organizationId).eq("active", true);
      if (countError) throw countError;
      if (requestedSeats < (activeUsers ?? 0)) {
        return respond({ ok: false, error: `Hay ${activeUsers} usuarios activos; no puedes bajar las licencias por debajo de ese número.` }, 409, origin);
      }
      const managedMeta = meta as Record<string, unknown>;
      const previousFeatures = managedMeta.features && typeof managedMeta.features === "object" && !Array.isArray(managedMeta.features)
        ? managedMeta.features as Record<string, unknown> : {};
      const nextFeatures = { ...previousFeatures, ...features };
      const previousHistory = Array.isArray(managedMeta.setup_history) ? managedMeta.setup_history : [];
      const nextMeta = {
        ...managedMeta,
        features: nextFeatures,
        setup_history: [...previousHistory.slice(-19), {
          at: new Date().toISOString(), actor_user_id: callerId,
          seats_before: company.seats, seats_after: requestedSeats,
          modules_before: Object.fromEntries(MANAGED_TENANT_FEATURES.map(key => [key, previousFeatures[key] === true])),
          modules_after: features,
        }],
      };
      const { data: saved, error: saveError } = await admin.from("organizations")
        .update({ seats: requestedSeats, meta_config: nextMeta, updated_at: new Date().toISOString() })
        .eq("id", organizationId).eq("updated_at", expectedUpdatedAt)
        .select("id,name,seats,meta_config,updated_at").maybeSingle();
      if (saveError) throw saveError;
      if (!saved) return respond({ ok: false, error: "Otra edición cambió la empresa. Actualiza y vuelve a intentarlo." }, 409, origin);
      const audit = await admin.from("audit_log").insert({
        actor_id: callerId, organization_id: organizationId, entity_type: "organization",
        entity_id: organizationId, action: "COMPANY_SETUP_UPDATED",
        changed_fields: { seats: { before: company.seats, after: requestedSeats }, modules: { before: previousFeatures, after: nextFeatures } },
        metadata: { source: "platform_admin" },
      });
      if (audit.error) console.error("[company-setup] audit save failed:", audit.error.message);
      return respond({ ok: true, organization: saved, active_users: activeUsers ?? 0, audit_saved: !audit.error }, 200, origin);
    }

    if (action === "get_company_caja_access") {
      if (!isRootAdmin) return respond({ ok: false, error: "Solo Stratos puede consultar esta matriz." }, 403, origin);
      const organizationId = String(body.organization_id ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(organizationId)) return respond({ ok: false, error: "Empresa inválida." }, 400, origin);
      const { data: company, error: companyError } = await admin.from("organizations")
        .select("id,meta_config,updated_at").eq("id", organizationId).maybeSingle();
      if (companyError) throw companyError;
      if (!company || company.meta_config?.onboarding?.createdFrom !== "whatsapp_admin"
          || company.meta_config?.platform?.kind === "partner") {
        return respond({ ok: false, error: "Esta empresa conserva su configuración personalizada." }, 403, origin);
      }
      const [entitlement, permissions] = await Promise.all([
        admin.from("company_module_entitlements").select("enabled,changed_at")
          .eq("organization_id", organizationId).eq("module_key", "caja").maybeSingle(),
        admin.from("company_module_permissions")
          .select("principal_type,principal_id,capability,decision,changed_at")
          .eq("organization_id", organizationId).eq("module_key", "caja")
          .order("principal_type").order("principal_id").order("capability"),
      ]);
      if (entitlement.error || permissions.error) throw entitlement.error || permissions.error;
      return respond({ ok: true, enabled: entitlement.data?.enabled === true,
        permissions: permissions.data || [], updated_at: company.updated_at }, 200, origin);
    }

    if (action === "save_company_caja_access") {
      if (!isRootAdmin) return respond({ ok: false, error: "Solo Stratos puede cambiar permisos." }, 403, origin);
      const organizationId = String(body.organization_id ?? "");
      const updatedAt = String(body.updated_at ?? "");
      const permissions = body.permissions;
      if (!/^[0-9a-f-]{36}$/i.test(organizationId) || !Number.isFinite(Date.parse(updatedAt))
          || typeof body.enabled !== "boolean" || !Array.isArray(permissions)
          || permissions.length > 5000) {
        return respond({ ok: false, error: "Empresa, versión o matriz de permisos inválida." }, 400, origin);
      }
      const { data: result, error: saveError } = await admin.rpc("fn_platform_save_caja_access", {
        p_organization_id: organizationId, p_expected_updated_at: updatedAt,
        p_enabled: body.enabled, p_permissions: permissions, p_actor_id: callerId,
      });
      if (saveError?.code === "40001") {
        return respond({ ok: false, error: "La empresa cambió. Actualiza antes de guardar." }, 409, origin);
      }
      if (saveError) throw saveError;
      return respond({ ok: true, ...result }, 200, origin);
    }

    if (action === "create_organization") {
      const name = String(body.name ?? "").trim();
      const slug = slugify(String(body.slug || name));
      const seats = Number(body.seats ?? 5);
      if (!Number.isInteger(seats) || seats < 1 || seats > 1000) return respond({ ok: false, error: "Elige entre 1 y 1000 licencias, sin decimales." }, 400, origin);
      if (name.length > 120) return respond({ ok: false, error: "El nombre de la empresa no puede superar 120 caracteres." }, 400, origin);
      if (name.length < 2) return respond({ ok: false, error: "Escribe el nombre de la empresa." }, 400, origin);
      if (!slug) return respond({ ok: false, error: "El nombre debe incluir al menos una letra o un número." }, 400, origin);
      const standardFeatures = { comandoDirectivo: true, erp: true, finanzas: true, miDrive: true, landingPages: true };
      const defaultFeatures = { teamAdmin: true, mktModule: false, ...standardFeatures };
      let managedFeatures = defaultFeatures;
      if (isRootAdmin && body.features !== undefined) {
        const input = body.features;
        if (!input || typeof input !== "object" || Array.isArray(input)) {
          return respond({ ok: false, error: "Selección de módulos inválida." }, 400, origin);
        }
        const requested = input as Record<string, unknown>;
        if (Object.keys(requested).some(key => !MANAGED_TENANT_FEATURES.includes(key as typeof MANAGED_TENANT_FEATURES[number]))
            || CORE_TENANT_FEATURES.some(key => typeof requested[key] !== "boolean")
            || Object.values(requested).some(value => typeof value !== "boolean")) {
          return respond({ ok: false, error: "La selección contiene un módulo no administrable." }, 400, origin);
        }
        managedFeatures = { ...defaultFeatures, ...requested, ...standardFeatures } as typeof defaultFeatures;
      }
      let companiesUsed: number | null = null;
      if (scopeOrganizationId) {
        if (!scopeSchemaReady || !partnerSchemaReady || companyLimit == null) {
          return respond({ ok: false, error: "Tu cupo de empresas todavía no está configurado. Contacta a Stratos." }, 503, origin);
        }
        const { count, error: countError } = await admin.from("organizations")
          .select("id", { count: "exact", head: true }).eq("parent_organization_id", scopeOrganizationId);
        if (countError) throw countError;
        companiesUsed = count ?? 0;

      }
      const requestId = String(body.request_id || crypto.randomUUID());
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        return respond({ ok: false, error: "Identificador de alta inválido." }, 400, origin);
      }
      const { data: provision, error } = await admin.rpc("fn_provision_company", {
        p_actor: callerId, p_request_id: requestId, p_name: name, p_slug: slug,
        p_seats: seats, p_features: managedFeatures,
      });
      if (error?.code === "23505") return respond({ ok: false, error: "Ya existe una empresa con ese nombre o identificador." }, 409, origin);
      if (error?.code === "23514") return respond({ ok: false, error: error.message }, 409, origin);
      if (error) throw error;
      const data = provision.organization;
      let notificationStatus = "not_required";
      if (scopeOrganizationId && partnerSchemaReady && !provision.replayed) {
        const { data: partnerOrganization } = await admin.from("organizations")
          .select("name").eq("id", scopeOrganizationId).maybeSingle();
        const eventPayload = {
          type: "company_created", partner_id: scopeOrganizationId,
          partner_name: partnerOrganization?.name || "Partner Stratos",
          organization_id: data.id, organization_name: data.name,
          organization_slug: data.slug, user_seats: data.seats,
          companies_used: Number(companiesUsed || 0) + 1,
          company_limit: companyLimit, created_by: callerId,
          created_at: new Date().toISOString(),
        };
        notificationStatus = provision.event_id ? await deliverPlatformAlert(admin, provision.event_id, eventPayload) : "failed";
      }
      return respond({ ok: true, organization: data, notification_status: notificationStatus }, 200, origin);
    }

    if (action === "create_user") {
      const organizationId = String(body.organization_id ?? "");
      const name = String(body.name ?? "").trim();
      const email = String(body.email ?? "").trim().toLowerCase();
      const role = String(body.role ?? "asesor");
      const platform = body.platform_admin === true;
      const suppliedPassword = String(body.password ?? "");
      const password = suppliedPassword || tempPassword();
      if (!organizationId || !name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return respond({ ok: false, error: "Empresa, nombre y correo válido son obligatorios." }, 400, origin);
      }
      if (!await organizationIsVisible(organizationId)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      if (!VALID_ROLES.has(role)) return respond({ ok: false, error: "Rol inválido." }, 400, origin);
      if (!isRootAdmin && !["admin", "director", "asesor"].includes(role)) {
        return respond({ ok: false, error: "Ese rol requiere administración raíz de Stratos." }, 403, origin);
      }
      if (platform) {
        return respond({ ok: false, error: "Los administradores partner se crean únicamente desde la sección Partners de Stratos." }, 403, origin);
      }
      if (password.length < 12) return respond({ ok: false, error: "La contraseña debe tener al menos 12 caracteres." }, 400, origin);
      if (name.length > 120 || email.length > 254) return respond({ ok: false, error: "Nombre o correo demasiado largo." }, 400, origin);
      const { data: org, error: orgError } = await admin.from("organizations").select("id,name,seats,meta_config").eq("id", organizationId).eq("active", true).maybeSingle();
      if (orgError) throw orgError;
      if (!org) return respond({ ok: false, error: "La empresa no existe o está inactiva." }, 404, origin);
      if (!isRootAdmin && org.meta_config?.onboarding?.createdFrom === "whatsapp_admin"
          && org.meta_config?.platform?.kind !== "partner"
          && !["admin", "director", "asesor"].includes(role)) {
        return respond({ ok: false, error: "Ese rol requiere administración de Stratos." }, 403, origin);
      }
      const { count: activeUsers, error: countError } = await admin.from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .eq("active", true);
      if (countError) throw countError;
      if (org.meta_config?.onboarding?.createdFrom === "whatsapp_admin" && !["admin", "super_admin"].includes(role)) {
        const { count: administrators, error: adminCountError } = await admin.from("profiles")
          .select("id", { count: "exact", head: true }).eq("organization_id", organizationId)
          .eq("active", true).in("role", ["admin", "super_admin"]);
        if (adminCountError) throw adminCountError;
        if (!administrators) return respond({ ok: false, error: "Crea primero al administrador de la empresa." }, 400, origin);
      }
      if ((activeUsers ?? 0) >= Number(org.seats || 0)) {
        return respond({ ok: false, error: `${org.name} ya utiliza sus ${org.seats} licencias. Amplía el límite o desactiva un usuario.` }, 409, origin);
      }
      const { data: created, error: createError } = await createProvisionedUser(admin, {
        email, password, email_confirm: true, user_metadata: { name },
        app_metadata: { stratos_organization_id: organizationId, stratos_role: role },
      });
      if (createError) {
        if (/already|registered|exists/i.test(createError.message)) return respond({ ok: false, error: "Ya existe una cuenta con ese correo. Revisa Accesos temporales si el intento anterior terminó sin respuesta. No se cambió su empresa." }, 409, origin);
        throw createError;
      }
      const userId = created.user?.id;
      if (!userId) throw new Error("Auth no devolvió el id del usuario.");
      const { error: profileError } = await admin.from("profiles").update({ recovery_email: email })
        .eq("id", userId).eq("organization_id", organizationId).select("id").single();
      if (profileError) {
        // No borrar automáticamente una identidad si falla el perfil. Se
        // bloquea para que quede auditable y pueda repararse manualmente.
        await admin.auth.admin.updateUserById(userId, { ban_duration: "876000h" }).catch(() => null);
        throw profileError;
      }
      let credentialSaved = true;
      try {
        await saveTemporaryCredential(admin, TEMP_CREDENTIALS_KEY, {
          user_id: userId, organization_id: organizationId,
          user_name: name, login_email: email, password, created_by: callerId,
        });
      } catch (error) {
        credentialSaved = false;
        console.error("[temporary-credentials] user save failed:", (error as Error)?.message || error);
      }
      return respond({
        ok: true,
        user: { id: userId, email, name, role, organization_id: organizationId },
        temp_password: password,
        credential_saved: credentialSaved,
      }, 200, origin);
    }

    if (action === "create_run") {
      const organizationId = String(body.organization_id ?? "");
      const advisorId = String(body.advisor_id ?? "") || null;
      const phone = normalizePhone(body.phone_e164);
      const ownerType = body.owner_type === "advisor" ? "advisor" : "company";
      if (!organizationId) return respond({ ok: false, error: "Selecciona la empresa." }, 400, origin);
      if (!await organizationIsVisible(organizationId)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      if (body.phone_e164 && !phone) return respond({ ok: false, error: "El número debe estar en formato internacional." }, 400, origin);
      if (body.registration_mode === "infobip_portal" && !phone) {
        return respond({ ok: false, error: "El registro rápido necesita el número en formato internacional." }, 400, origin);
      }
      if (advisorId) {
        const { data: advisor } = await admin.from("profiles").select("id").eq("id", advisorId).eq("organization_id", organizationId).eq("active", true).maybeSingle();
        if (!advisor) return respond({ ok: false, error: "El asesor no pertenece a esa empresa." }, 400, origin);
      }
      if (body.registration_mode === "infobip_portal") {
        if (!advisorId) return respond({ ok: false, error: "Selecciona a quién se asignarán los leads de este número." }, 400, origin);
        const { data, error } = await admin.rpc("fn_whatsapp_portal_start", {
          p_actor_id: callerId, p_org: organizationId, p_advisor: advisorId,
          p_phone: phone, p_owner_type: ownerType,
        });
        if (error) throw error;
        return respond({ ok: true, run: data }, 200, origin);
      }
      const { data, error } = await admin.from("whatsapp_onboarding_runs").insert({
        organization_id: organizationId, requested_by: callerId, advisor_id: advisorId,
        owner_type: ownerType, owner_name: String(body.owner_name ?? "").trim() || null,
        phone_e164: phone, status: "waiting_customer",
        provider_state: body.registration_mode === "infobip_portal" ? { mode: "infobip_portal" } : {},
      }).select("*").single();
      if (error) throw error;
      return respond({ ok: true, run: data }, 200, origin);
    }

    if (action === "verify_portal_sender") {
      if (!INFOBIP_API_KEY) return respond({ ok: false, error: "Falta configurar INFOBIP_API_KEY en el servidor." }, 503, origin);
      const runId = String(body.run_id ?? "");
      const { data: run } = await admin.from("whatsapp_onboarding_runs").select("*").eq("id", runId).maybeSingle();
      if (!run) return respond({ ok: false, error: "No encontré ese proceso." }, 404, origin);
      if (!await organizationIsVisible(run.organization_id)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      const phone = normalizePhone(run.phone_e164);
      if (!phone) return respond({ ok: false, error: "Este proceso no tiene un número internacional válido." }, 400, origin);

      const qualityResponse = await fetch(senderQualityUrl(INFOBIP_BASE_URL, phone), { headers: infobipHeaders() });
      const qualityPayload = await qualityResponse.json().catch(() => ({}));
      if (!qualityResponse.ok) {
        const errorPayload = qualityPayload && typeof qualityPayload === "object"
          ? qualityPayload as Record<string, unknown> : {};
        const requestError = errorPayload.requestError && typeof errorPayload.requestError === "object"
          ? errorPayload.requestError as Record<string, unknown> : {};
        const serviceException = requestError.serviceException && typeof requestError.serviceException === "object"
          ? requestError.serviceException as Record<string, unknown> : {};
        const message = String(serviceException.text ?? errorPayload.message ?? `Infobip HTTP ${qualityResponse.status}`);
        return respond({ ok: false, error: `Infobip no permitió comprobar los remitentes: ${message}` }, 502, origin);
      }
      const sender = rowsFrom(qualityPayload).find(row => sameWhatsAppPhone(senderPhone(row), phone));
      if (!sender) {
        return respond({
          ok: false,
          error: "El número todavía no aparece como remitente en Infobip. Termina el registro en Channels and Numbers → WhatsApp → Register sender y vuelve a verificar.",
        }, 409, origin);
      }
      const senderStatus = String(sender.status ?? sender.state ?? "REGISTERED").toUpperCase();
      if (["FAILED", "REJECTED", "BLOCKED", "DISCONNECTED", "INACTIVE"].includes(senderStatus)) {
        return respond({ ok: false, error: `Infobip encontró el número, pero su estado es ${senderStatus}. Corrige el registro antes de asignarlo.` }, 409, origin);
      }

      const providerSender = String(senderPhone(sender) ?? "").replace(/\D/g, "");
      try {
        const receiver = await ensureReadOnlySubscriptions({
          api: subscriptionApi,
          config: { inProfileId: READONLY_PROFILE_IN, echoProfileId: READONLY_PROFILE_ECHO,
            authId: READONLY_AUTH_ID, inUrl: `${READONLY_RECEIVER_BASE}/stratos-infobip-readonly-in-v1`,
            echoUrl: `${READONLY_RECEIVER_BASE}/stratos-infobip-readonly-echo-v1` },
          sender: providerSender,
          prepareChannel: async () => {
            const { data, error } = await admin.rpc("fn_whatsapp_portal_prepare", {
              p_actor_id: callerId, p_run_id: runId, p_sender_phone: providerSender,
            });
            if (error) throw error;
            return data;
          },
        });
        const { error: runError } = await admin.from("whatsapp_onboarding_runs").update({
          status: run.status === "active" ? "active" : "ready_to_test",
          provider_state: { mode: "infobip_portal", sender: phone, status: senderStatus,
            receiver: { ...receiver, configured_at: new Date().toISOString() } },
          provider_completed_at: run.provider_completed_at ?? new Date().toISOString(), last_error: null,
        }).eq("id", runId).eq("organization_id", run.organization_id);
        if (runError) throw runError;
        const { data: evidence, error: probeError } = await admin.rpc("fn_whatsapp_portal_probe", {
          p_actor_id: callerId, p_run_id: runId,
        });
        if (probeError) throw probeError;
        return respond({ ok: true, run_id: runId, receiver_ready: true, evidence,
          status: evidence.status }, 200, origin);
      } catch (error) {
        const message = (error as Error)?.message || "No se pudo preparar la recepción.";
        await admin.from("whatsapp_onboarding_runs").update({ last_error: message })
          .eq("id", runId).eq("organization_id", run.organization_id);
        return respond({ ok: false, error: message, code: (error as { code?: string }).code ?? "RECEIVER_SETUP" }, 409, origin);
      }
    }

    if (action === "check_portal_connection") {
      const runId = String(body.run_id ?? "");
      const { data: evidence, error } = await admin.rpc("fn_whatsapp_portal_probe", {
        p_actor_id: callerId, p_run_id: runId,
      });
      if (error) throw error;
      return respond({ ok: true, evidence, status: evidence.status }, 200, origin);
    }

    if (action === "complete_signup" || action === "retry_share") {
      const runId = String(body.run_id ?? "");
      const { data: run } = await admin.from("whatsapp_onboarding_runs").select("*").eq("id", runId).maybeSingle();
      if (!run) return respond({ ok: false, error: "No encontré ese proceso." }, 404, origin);
      if (!await organizationIsVisible(run.organization_id)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      const wabaId = String(body.waba_id ?? run.waba_id ?? "").trim();
      const phoneNumberId = String(body.phone_number_id ?? run.phone_number_id ?? "").trim() || null;
      if (!wabaId) return respond({ ok: false, error: "Meta no devolvió el WABA ID." }, 400, origin);
      await admin.from("whatsapp_onboarding_runs").update({
        waba_id: wabaId, phone_number_id: phoneNumberId, status: "meta_finished",
        meta_completed_at: new Date().toISOString(), last_error: null,
      }).eq("id", runId);
      if (!INFOBIP_API_KEY) return respond({ ok: false, error: "Falta configurar INFOBIP_API_KEY en el servidor.", run_id: runId }, 503, origin);
      await admin.from("whatsapp_onboarding_runs").update({ status: "infobip_registering" }).eq("id", runId);
      const infobip = await fetch(`${INFOBIP_BASE_URL}/whatsapp/1/embedded-signup/registrations/share-waba`, {
        method: "POST",
        headers: infobipHeaders(),
        body: JSON.stringify({ businessAccountId: wabaId }),
      });
      const responseBody = await infobip.json().catch(() => ({}));
      if (!infobip.ok) {
        const message = String(responseBody?.requestError?.serviceException?.text ?? responseBody?.message ?? `Infobip HTTP ${infobip.status}`);
        await admin.from("whatsapp_onboarding_runs").update({ status: "failed", last_error: message, provider_state: responseBody }).eq("id", runId);
        return respond({ ok: false, error: message }, 502, origin);
      }
      await admin.from("whatsapp_onboarding_runs").update({ provider_state: responseBody }).eq("id", runId);
      return respond({ ok: true, run_id: runId, status: "infobip_registering" }, 200, origin);
    }

    if (action === "approve_tests") {
      const runId = String(body.run_id ?? "");
      const checks = body.checks as Record<string, unknown> | undefined;
      const required = ["inbound", "lead", "advisor", "isolation"];
      if (!checks || required.some(key => checks[key] !== true)) {
        return respond({ ok: false, error: "Deben pasar entrada, registro del lead, asignación e aislamiento." }, 400, origin);
      }
      const { data: run } = await admin.from("whatsapp_onboarding_runs").select("id,organization_id,phone_e164,phone_number_id,status,provider_state").eq("id", runId).maybeSingle();
      if (!run || run.status !== "ready_to_test") return respond({ ok: false, error: "El canal todavía no está listo para aprobar pruebas." }, 409, origin);
      if (!await organizationIsVisible(run.organization_id)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      if (run.provider_state?.mode === "infobip_portal") {
        const { data: evidence, error } = await admin.rpc("fn_whatsapp_portal_probe", { p_actor_id: callerId, p_run_id: runId });
        if (error) throw error;
        if (evidence?.status !== "active") return respond({ ok: false, error: "Todavía no llegó un mensaje real a esta empresa. Envía la prueba y vuelve a comprobar." }, 409, origin);
        return respond({ ok: true, status: "active", evidence }, 200, origin);
      }
      const { error: featureError } = await admin.rpc("fn_activate_whatsapp_readonly", {
        p_organization_id: run.organization_id,
      });
      if (featureError) throw featureError;
      if (run.phone_number_id) {
        const { error } = await admin.from("whatsapp_numero_asesor").update({ estado_conexion: "conectado", verificado_at: new Date().toISOString(), ultimo_error: null }).eq("phone_number_id", run.phone_number_id).eq("organization_id", run.organization_id);
        if (error) throw error;
      } else if (run.phone_e164) {
        const { data: candidates } = await admin.from("whatsapp_numero_asesor")
          .select("id,numero_whatsapp").eq("organization_id", run.organization_id).eq("active", true).limit(100);
        const channel = (candidates ?? []).find(candidate => normalizePhone(candidate.numero_whatsapp) === normalizePhone(run.phone_e164));
        if (channel?.id) {
          const { error } = await admin.from("whatsapp_numero_asesor").update({ estado_conexion: "conectado", verificado_at: new Date().toISOString(), ultimo_error: null }).eq("id", channel.id).eq("organization_id", run.organization_id);
          if (error) throw error;
        }
      }
      const { error: approvalError } = await admin.from("whatsapp_onboarding_runs").update({ status: "active", verified_at: new Date().toISOString() }).eq("id", runId).eq("organization_id", run.organization_id);
      if (approvalError) throw approvalError;
      return respond({ ok: true, status: "active" }, 200, origin);
    }

    if (action === "set_status") {
      const runId = String(body.run_id ?? "");
      const status = String(body.status ?? "");
      if (!VALID_STATUSES.has(status)) return respond({ ok: false, error: "Estado inválido." }, 400, origin);
      const { data: statusRun } = await admin.from("whatsapp_onboarding_runs").select("organization_id").eq("id", runId).maybeSingle();
      if (!statusRun) return respond({ ok: false, error: "No encontré ese proceso." }, 404, origin);
      if (!await organizationIsVisible(statusRun.organization_id)) {
        return respond({ ok: false, error: "No tienes acceso a esa empresa." }, 403, origin);
      }
      const { error } = await admin.from("whatsapp_onboarding_runs").update({ status }).eq("id", runId);
      if (error) throw error;
      return respond({ ok: true, status }, 200, origin);
    }

    return respond({ ok: false, error: "Acción no reconocida." }, 400, origin);
  } catch (error) {
    const message = error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
    return respond({ ok: false, error: message }, 500, origin);
  }
});
