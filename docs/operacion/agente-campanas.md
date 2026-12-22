# Agente de campañas de Meta

Desde el Copilot, una persona autorizada puede ver, activar o pausar campañas que **ya existen** en la cuenta publicitaria de su empresa: «¿qué campañas tengo?», «activa la campaña del diagnóstico», «pausa la del webinar».

No crea campañas ni anuncios, no cambia presupuestos, públicos ni fechas, y no borra nada.

## Qué pasa al pedirlo

1. El modelo solo identifica de qué campaña se habla. No decide montos ni ejecuta.
2. El código lee la campaña en Meta y calcula cuánto gastaría al día. Si supera el límite, no tiene anuncios aprobados o la cuenta tiene un problema, lo dice y no ofrece activarla.
3. Muestra una tarjeta con nombre, gasto diario, fecha de fin y número de anuncios, con los botones **Sí, activar** y **No**. Vence en 15 minutos y sirve una vez.
4. Con el sí, vuelve a leer la campaña. Si algo cambió desde la tarjeta, no hace nada.
5. Envía el cambio una sola vez y consulta a Meta cómo quedó. Si no puede confirmarlo, lo dice; no lo repite.

Pausar pide confirmación, pero nunca se detiene por un límite.

El límite se compara con el presupuesto configurado. Meta puede gastar más en un día concreto y compensarlo en otros.

## Llega apagado

Sin una fila en `ads_agent_config`, ninguna empresa nota el cambio. Para probarlo:

1. Aplicar solo `342_ads_agent.sql`. Nunca ejecutar todo el historial.
2. Guardar `META_ADS_ACCESS_TOKEN` en los secretos de Edge Functions: un usuario del sistema del portafolio dueño de la cuenta, asignado solo a esa cuenta, con `ads_read` y `ads_management`. Es distinto del token que recibe los formularios. Para una cuenta propia, Meta indica que basta el [acceso estándar](https://developers.facebook.com/documentation/ads-commerce/marketing-api/get-started/authorization); administrar cuentas de clientes exige acceso avanzado y revisión de la app.
3. Publicar la función `copilot-deliver`.
4. Crear la fila en ensayo (`live=false`). El límite va en centavos: 5000 son 50.00.

```sql
insert into public.ads_agent_config(organization_id,enabled,live,ad_account_id,currency,max_daily_minor,approver_ids)
values('<empresa>',true,false,'<cuenta sin act_>','MXN',5000,'{<perfil que aprueba>}');
```

En ensayo, Meta valida el cambio con `validate_only` y no enciende ni gasta nada. Pasar a `live=true` permite gasto real: solo con autorización expresa de quien paga la cuenta.

Hay un único token para todas las empresas de esta instalación. Antes de activar una segunda empresa con otra cuenta hay que guardar un token por empresa.

## Revisar y detener

- Registro: `ads_agent_proposals` guarda la tarjeta, quién confirmó y el resultado. `sin_confirmar` exige revisar la campaña en el Administrador de anuncios.
- Apagar el agente: `update public.ads_agent_config set enabled=false where organization_id='<empresa>'`. Esto no pausa campañas que ya estén activas.
- Los borradores del Administrador de anuncios no aparecen: hay que publicarlos en pausa.

## Pendiente de comprobar

- Llamadas reales a Meta y lectura del modelo con mensajes reales. En las pruebas ambos son simulados.
