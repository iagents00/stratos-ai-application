# Conector de IA (MCP): Claude y ChatGPT sobre Stratos

Fecha: 10 de diciembre de 2026. Estado: **código listo y función desplegada; falta encender el servidor OAuth en Supabase y publicar la web** (ver «Activación»). Hasta entonces nadie puede conectarse.

## Qué es

Un servidor MCP (Model Context Protocol) que deja a un asistente externo —Claude, ChatGPT o cualquier cliente compatible— leer el CRM del usuario y recomendarle qué hacer: a quién atender hoy, cómo preparar un seguimiento, dónde se atora el pipeline. El «cerebro» es el asistente del usuario (su propia suscripción); Stratos solo aporta los datos y las reglas. No consume `OPENAI_API_KEY` ni `ANTHROPIC_API_KEY` del proyecto.

No reemplaza al Copilot de la app ni al asistente de Telegram: esos viven dentro de Stratos y los paga Stratos. Este conector lleva Stratos al chat que el usuario ya usa.

## Arquitectura

```text
Claude / ChatGPT
  → POST https://app.stratoscapitalgroup.com/mcp        (reescritura en vercel.json)
    → Edge Function stratos-mcp (Supabase)               supabase/functions/stratos-mcp/
      → PostgREST con el token DEL USUARIO → RLS → filas que ese usuario puede ver
Inicio de sesión: Supabase Auth como servidor OAuth 2.1
  → /oauth/consent en la web (src/landing/OAuthConsent.jsx) → el usuario aprueba
```

- `index.ts`: transporte HTTP, descubrimiento OAuth y validación del token.
- `protocol.mjs`: MCP sin dependencias (initialize, tools, prompts) y las instrucciones que recibe el asistente.
- `tools.mjs`: las herramientas. Toda consulta usa el cliente creado con el token del usuario.
- Dirección directa equivalente: `https://glulgyhkrqpykxmujodb.supabase.co/functions/v1/stratos-mcp`.

### Herramientas

| Herramienta | Hace | Escribe |
|---|---|---|
| `mi_contexto` | Usuario, empresa, alcance, fecha local, etapas, equipo, documentos | No |
| `buscar_clientes` | Búsqueda y filtros sobre los clientes visibles | No |
| `ver_cliente` | Expediente completo; conversación de WhatsApp solo si se pide | No |
| `resumen_pipeline` | Conteos por etapa y, para quien ve al equipo, por asesor | No |
| `clientes_por_atender` | Acciones de hoy, vencidas, calientes sin siguiente paso, sin cambios | No |
| `buscar_propiedades` | Catálogo de desarrollos de la empresa | No |
| `consultar_conocimiento` | Documentos de `org_brain_docs` de la empresa | No |
| `agregar_nota` | Nota en el expediente con `add_expediente_item` (la misma vía que el CRM) | **Sí** |

Cambiar etapa, próxima acción o asesor queda fuera a propósito: `leads` tiene disparadores de agenda, Zoom y traspaso que conviene cubrir con pruebas propias antes de exponerlos a un asistente.

## Seguridad

- **Sin `service_role`.** La función solo usa la anon key más el token del usuario; una prueba lo exige (`tests/stratos-mcp.test.mjs`). El aislamiento entre empresas y entre asesores es el de RLS, el mismo de la app. Comprobado el 10-dic-2026 simulando sesiones: admin de Stratos 3.525 clientes, un asesor 711 (0 ajenos), usuario de otra empresa 0.
- **El token que recibe el asistente es un token de usuario de Supabase.** El conector solo ofrece las herramientas de la tabla, pero ese token, en manos de quien lo custodia (Anthropic u OpenAI), vale para la API con los permisos del usuario. Por eso la pantalla de autorización solo deja aprobar destinos conocidos (`src/lib/oauth-consent.js`: claude.ai, claude.com, chatgpt.com, platform.openai.com y aplicaciones en el propio equipo). Endurecimiento posible: políticas RLS restrictivas por `client_id` del token para limitar a los clientes OAuth a lectura.
- **Contenido no confiable.** Notas y mensajes de WhatsApp los escriben terceros. Las instrucciones del servidor le indican al asistente tratarlos como datos; la única escritura disponible es una nota, que no borra ni altera nada.
- **Los datos consultados salen de Stratos** hacia el proveedor del asistente. Es decisión de cada usuario al aprobar; valorar con cada empresa cliente antes de ofrecérselo a su equipo.
- Registro: cada llamada deja en los logs de la función usuario, empresa, herramienta y duración, sin contenido.

## Activación (pendiente, la hace un administrador)

1. **Supabase → Authentication → OAuth Server**: activar el servidor OAuth 2.1, poner **Authorization Path** `/oauth/consent` y activar **Dynamic Client Registration** (Claude y ChatGPT se registran solos).
2. **Supabase → Authentication → URL Configuration**: confirmar que **Site URL** es `https://app.stratoscapitalgroup.com`. La pantalla de autorización se arma con Site URL + Authorization Path.
3. **Publicar la web** con este cambio (ruta `/oauth/consent` y reescritura `/mcp`), siguiendo [Entrega](ENTREGA.md).
4. Comprobar: `https://app.stratoscapitalgroup.com/.well-known/oauth-protected-resource/mcp` responde JSON con `authorization_servers`, y `https://glulgyhkrqpykxmujodb.supabase.co/.well-known/oauth-authorization-server/auth/v1` responde los metadatos del servidor OAuth.
5. Conectar una cuenta de prueba (abajo) y ejecutar `mi_contexto`, `buscar_clientes` y una `agregar_nota` sobre un cliente de prueba.

La documentación de Supabase marca el servidor OAuth 2.1 como beta. Activarlo no cambia el inicio de sesión con correo y contraseña de la app; si diera problemas, se apaga en el mismo panel.

## Cómo se conecta un usuario

**Claude** (claude.ai o apps): Ajustes → Conectores → Agregar conector personalizado → nombre «Stratos AI», URL `https://app.stratoscapitalgroup.com/mcp` → Conectar → iniciar sesión en Stratos → Permitir. En planes de equipo lo agrega primero un administrador de la organización de Claude.

**ChatGPT**: Ajustes → Apps y conectores → (activar el modo desarrollador si lo pide) → Crear → URL `https://app.stratoscapitalgroup.com/mcp`, autenticación OAuth → iniciar sesión en Stratos → Permitir. La disponibilidad depende del plan de ChatGPT.

Para un chat «entrenado», crear un Proyecto de Claude o un GPT con este conector activo y, como instrucciones, el proceso comercial de la empresa. El conector ya entrega sus propias reglas de trabajo y tres indicaciones listas: plan del día, preparar seguimiento y revisión del pipeline.

## Operación

- Publicar la función: `supabase functions deploy stratos-mcp --no-verify-jwt` (valida el token ella misma para poder contestar 401 con `WWW-Authenticate`; con verificación en el gateway los asistentes no pueden iniciar el login).
- Pruebas: `node --test tests/stratos-mcp.test.mjs tests/oauth-consent.test.mjs`.
- Apagar: desactivar el servidor OAuth en Supabase corta los inicios de sesión nuevos; eliminar la función o quitar la reescritura corta el acceso. Los tokens ya emitidos se revocan en Supabase → Authentication → OAuth Apps.
- Fallos típicos: 401 repetido → servidor OAuth apagado o Site URL distinto del dominio publicado; «Aplicación no permitida» → el asistente vuelve a un dominio que no está en `src/lib/oauth-consent.js`; herramienta sin datos → el usuario no tiene esos clientes asignados (RLS), no es un fallo del conector.
