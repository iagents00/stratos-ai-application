# MAPA — dónde está cada cosa

> **Generado automáticamente. No lo edites a mano.**
> Lo produce `scripts/generar-mapa.mjs` leyendo el código, así que no puede
> quedar desactualizado. Si moviste algo, corré `npm run mapa`.
>
> ¿Buscás un botón o un texto y no está acá? `npm run buscar "texto"`

**323 archivos · 88.911 líneas**

---

## 1. Pantallas de la app

Lo que ves en el menú lateral, y el archivo que lo dibuja.

| En el menú dice | Archivo | Líneas |
|---|---|---|
| **Agenda** | `src/dental-demo/TenantHuliWorkspace.jsx` | 11 |
| **Proyectos** | `src/app/features/Projects/ProjectWorkspace.jsx` | 408 |
| **CRM** | `src/dental-demo/TenantHuliWorkspace.jsx`<br>`src/app/views/CRM/index.jsx` | 11<br>6765 |
| **Space** | _sin vista propia (redirige a otra)_ | — |
| **Plan Semanal** | `src/app/views/PlanSemanal.jsx` | 516 |
| **Copilot** | `src/dental-demo/TenantHuliWorkspace.jsx`<br>`src/app/views/Copilot.jsx` | 11<br>2062 |
| **Marketing** | `src/app/views/ISpaceBoard.jsx`<br>`src/app/views/Marketing.jsx` | 148<br>3084 |
| **Actividades** | `src/app/views/ISpaceBoard.jsx`<br>`src/app/views/Marketing.jsx` | 148<br>3084 |
| **Equipo** | `src/app/views/ISpaceBoard.jsx`<br>`src/app/views/Marketing.jsx` | 148<br>3084 |
| **Mi Día** | `src/app/views/ISpaceBoard.jsx`<br>`src/app/views/Marketing.jsx` | 148<br>3084 |
| **Marcas** | `src/app/views/ISpaceBoard.jsx`<br>`src/app/views/Marketing.jsx` | 148<br>3084 |
| **Propiedades** | `src/app/views/ISpaceBoard.jsx`<br>`src/app/views/Marketing.jsx` | 148<br>3084 |
| **Solicitudes** | `src/app/views/ISpaceBoard.jsx`<br>`src/app/views/Marketing.jsx` | 148<br>3084 |
| **Mi Drive** | `src/app/views/MiDrive.jsx` | 179 |
| **WhatsApp** | _sin vista propia (redirige a otra)_ | — |
| **Create** | `src/app/views/LandingPages/index.jsx` | 1562 |
| **Comando** | `src/app/views/ComandoOps.jsx`<br>`src/app/views/ComandoDirectivo.jsx` | 327<br>965 |
| **Caja** | `src/app/views/Caja.jsx` | 593 |
| **Chat** | `src/app/views/ChatEquipo.jsx` | 569 |
| **Proyectos** | `src/app/views/ERP.jsx` | 742 |
| **iAgents** | `src/app/views/IACRM.jsx` | 622 |
| **Finanzas** | `src/app/views/FinanzasAdmin.jsx` | 443 |
| **Stratos RH** | `src/app/views/RRHHModule.jsx` | 846 |
| **Papelera** | `src/app/views/Trash.jsx` | 285 |
| **Planes** | _sin vista propia (redirige a otra)_ | — |
| **Perfil** | `src/dental-demo/TenantHuliWorkspace.jsx`<br>`src/app/views/Profile.jsx` | 11<br>1125 |
| **Usuarios** | `src/app/features/Admin/AdminPanel.jsx` | 646 |
| **Pipelines** | `src/app/features/Admin/PipelineConfiguratorAdmin.jsx` | 394 |
| **Proceso** | `src/app/features/Admin/RailsSettings.jsx` | 141 |

---

## 2. Páginas públicas (sin login)

| URL | Componente |
|---|---|
| `/politica-de-privacidad` · `/privacy-policy` | PrivacyPolicy |
| `/eliminar-mis-datos` · `/data-deletion` | DataDeletion |
| `/entrega-crm` · `/entrega` | DeliveryHubCRM |
| `/manual` · `/manual-crm` | ManualNSG |
| `/manual-asistente-telegram` · `/manual_asistente_telegram` · `/manual-telegram` | — |
| `/manual-marketing` · `/manual-mkt` | — |
| `/manual-nsg` · `/manual-stratos-nsg` | — |
| `/manual-legacy` · `/manual-legacy-design` | — |
| `/manual-brasa` · `/manual-brasa-y-piedra` | — |
| `/manual-gasil` · `/manual-gasil-radiodiagnostico` | — |
| `/manual-muebleria` · `/manual-mueblaria` | — |
| `/diagnostico` | Diagnostico |
| `/duke/desarrollos-97k` · `/duke-100k` · `/desarrollos-97k` · `/duke-97k` | — |
| `/onboarding-call-center` · `/call-center` · `/ai-call-center` | — |

---

## 3. Todos los archivos, por carpeta

### `src/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `main.jsx` | 451 | _sin describir_ |
| `index.css` | 278 | _sin describir_ |
| `mobile-perf.css` | 121 | _sin describir_ |
| `pagina-solo-web.jsx` | 47 | _sin describir_ |

### `src/app/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `App.jsx` | 3462 | _sin describir_ |
| `SharedComponents.jsx` | 343 | Shared primitive components used by all views. |
| `App.css` | 321 | _sin describir_ |

### `src/app/components/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `DynIsland.jsx` | 488 | Centro de Inteligencia — Dynamic Island con soporte de tema y animaciones. |
| `SuggestActionsModal.jsx` | 422 | Co-pilot IA que sugiere próximas acciones. |
| `HistoryDrawer.jsx` | 291 | Modal de historial de cambios para cualquier entidad. |
| `ProFeatureGate.jsx` | 208 | pantalla elegante para funciones que requieren |
| `Chat.jsx` | 182 | _sin describir_ |
| `EstadoAvisos.jsx` | 162 | _sin describir_ |
| `DynamicIsland.jsx` | 153 | _sin describir_ |
| `CopilotCapabilities.jsx` | 131 | _sin describir_ |
| `CopilotMark.jsx` | 115 | _sin describir_ |
| `IAOSIsland.jsx` | 90 | Indicador IAOS en el header — muestra métricas animadas del pipeline. |
| `Logo.jsx` | 87 | Logos SVG de Stratos AI. |
| `CopilotReminderSettings.jsx` | 72 | _sin describir_ |
| `MobileHeaderMenu.jsx` | 66 | _sin describir_ |
| `PermissionGate.jsx` | 52 | Pantalla de acceso restringido por rol. |
| `LoginEmailPanel.jsx` | 51 | _sin describir_ |
| `MobileHeaderMenu.css` | 24 | _sin describir_ |
| `account-security.css` | 15 | _sin describir_ |
| `PaymentsReadiness.jsx` | 12 | _sin describir_ |

### `src/app/constants/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `navigation.js` | 454 | Configuración de navegación y permisos por módulo. |
| `intelFeatures.js` | 211 | _sin describir_ |
| `pipeline.js` | 151 | _sin describir_ |
| `areas.js` | 97 | _sin describir_ |
| `intelNotifs.js` | 86 | Construye las notificaciones REALES del Centro de Inteligencia a partir de los |
| `labels.js` | 62 | Diccionario de ETIQUETAS del CRM, resuelto por cliente. |
| `intelMkt.js` | 61 | Centro de Inteligencia de MARKETING. |
| `agents.js` | 60 | Registro de agentes IA y sus íconos. |
| `crm.js` | 42 | Constantes del CRM: colores de etapas, fuentes, asesores. |

### `src/app/data/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `catalogoProyectos.js` | 611 | _sin describir_ |
| `chat.js` | 249 | _sin describir_ |
| `rivieraProperties.js` | 119 | _sin describir_ |
| `leads.js` | 33 | _sin describir_ |
| `demo-leads.js` | 31 | Synthetic CRM examples. No customer, advisor or contact data belongs here. |
| `asesores.js` | 20 | _sin describir_ |
| `dashboard.js` | 12 | _sin describir_ |
| `team.js` | 11 | _sin describir_ |

### `src/app/features/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `index.jsx` | 2359 | _sin describir_ |
| `Rails.css` | 832 | _sin describir_ |
| `AdminPanel.jsx` | 646 | Panel de gestión de usuarios (Super Admin y Admin). |
| `index.jsx` | 487 | Panel de chat con Agente Stratos AI. |
| `index.jsx` | 454 | Portal de Candidatos — Stratos People |
| `ProjectWorkspace.jsx` | 408 | _sin describir_ |
| `PipelineConfiguratorAdmin.jsx` | 394 | _sin describir_ |
| `WhatsAppOnboardingAdmin.jsx` | 316 | _sin describir_ |
| `DocsStratos.jsx` | 293 | _sin describir_ |
| `PlatformAdminConsole.jsx` | 285 | _sin describir_ |
| `PlatformCompanyCRM.jsx` | 258 | _sin describir_ |
| `ProjectWeekPlanner.jsx` | 225 | _sin describir_ |
| `PlatformAdminConsole.css` | 224 | _sin describir_ |
| `projects.css` | 169 | _sin describir_ |
| `PlatformUsersAdmin.jsx` | 158 | _sin describir_ |
| `CompanyOnboarding.jsx` | 157 | _sin describir_ |
| `CatalogConfiguratorAdmin.jsx` | 155 | _sin describir_ |
| `CajaPermissionsAdmin.jsx` | 154 | _sin describir_ |
| `RailsSettings.jsx` | 141 | Configuración de Stratos Rails. Los controles editan un borrador por organización. |
| `useWeekDictation.js` | 131 | _sin describir_ |
| `workspace.js` | 124 | _sin describir_ |
| `PlatformCompanyCRM.css` | 111 | _sin describir_ |
| `CompanySetupAdmin.jsx` | 99 | _sin describir_ |
| `RailsSettings.css` | 86 | _sin describir_ |
| `ProjectCopilot.jsx` | 57 | _sin describir_ |
| `useBoard.js` | 48 | _sin describir_ |
| `company-onboarding.js` | 46 | _sin describir_ |
| `rails-theme.js` | 31 | _sin describir_ |
| `RoleBadge.jsx` | 29 | Badge de rol de usuario con colores según nivel. |
| `ProjectAgenda.jsx` | 27 | _sin describir_ |
| `project-theme.js` | 19 | _sin describir_ |

### `src/app/icons/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `StratosIcon.jsx` | 99 | Shared outline icons for Stratos navigation (Phosphor, MIT). |

### `src/app/views/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `index.jsx` | 6765 | _sin describir_ |
| `components.jsx` | 5687 | Todos los sub-componentes del módulo CRM |
| `Marketing.jsx` | 3084 | _sin describir_ |
| `Copilot.jsx` | 2062 | _sin describir_ |
| `index.jsx` | 1562 | Generador de landing pages inmobiliarias |
| `index.jsx` | 1223 | Panel "Control de Zooms" — pestaña dentro de Comando Directivo (Duke). |
| `Profile.jsx` | 1125 | vista de perfil del asesor. |
| `LeadWhatsAppChat.jsx` | 970 | _sin describir_ |
| `ComandoDirectivo.jsx` | 965 | _sin describir_ |
| `RRHHModule.jsx` | 846 | _sin describir_ |
| `InformeAvances.jsx` | 747 | _sin describir_ |
| `ERP.jsx` | 742 | _sin describir_ |
| `WhatsApp.jsx` | 667 | _sin describir_ |
| `IACRM.jsx` | 622 | iAgents · Equipo de Agentes IA |
| `Caja.jsx` | 593 | _sin describir_ |
| `ChatEquipo.jsx` | 569 | _sin describir_ |
| `PlanSemanal.jsx` | 516 | _sin describir_ |
| `ComandoDirectivo.pdf.js` | 514 | _sin describir_ |
| `LeadNotesTimeline.jsx` | 495 | cronograma de notas individuales para un lead. |
| `Resumen.jsx` | 490 | _sin describir_ |
| `CuentasCobro.jsx` | 463 | _sin describir_ |
| `FinanzasAdmin.jsx` | 443 | _sin describir_ |
| `ZoomBoard.jsx` | 360 | Espacio "Control de Zooms" del Comando Directivo. Tablero enfocado SOLO en |
| `Dash.jsx` | 344 | _sin describir_ |
| `ComandoOps.jsx` | 327 | _sin describir_ |
| `Trash.jsx` | 285 | Papelera del CRM |
| `Graficas.jsx` | 284 | _sin describir_ |
| `LeadRelatedContacts.jsx` | 278 | "Familiares o Socios" del expediente — personas ALLEGADAS al contacto |
| `RangeCalendar.jsx` | 258 | Calendario de selección de RANGO por clicks. Se usa dentro de DateRangeControl |
| `Nomina.jsx` | 238 | _sin describir_ |
| `ProductividadTab.jsx` | 225 | _sin describir_ |
| `zoom-metrics.js` | 210 | _sin describir_ |
| `LeadVoiceCalls.jsx` | 201 | Sección con las llamadas de voz hechas por Retell AI a este lead. |
| `LandingPagePreview.jsx` | 201 | Pantalla de preview completa — landing pública para el cliente |
| `catalogAdapter.js` | 199 | Puente entre el catálogo maestro y el generador de landings |
| `Team.jsx` | 194 | vista "Asesores" |
| `CallActionButton.jsx` | 182 | _sin describir_ |
| `DateRangeControl.jsx` | 179 | Control ÚNICO de período del Comando / CRM. Presets rápidos (Hoy, Semana, Mes, |
| `MiDrive.jsx` | 179 | _sin describir_ |
| `RequiresHumanButton.jsx` | 177 | _sin describir_ |
| `PortfolioDocument.css` | 174 | _sin describir_ |
| `LeadDiscoveryPanel.jsx` | 158 | Render del perfilamiento extraído por la IA de voz (Retell) en la tabla |
| `ConectarWhatsApp.jsx` | 156 | Conectar WhatsApp Business en tres clics |
| `MiDia.jsx` | 155 | _sin describir_ |
| `AdvisorMetrics.jsx` | 152 | Tabla de indicadores por asesor (Comando Directivo dentro del CRM). |
| `LeadChatHistory.jsx` | 152 | _sin describir_ |
| `LeadDocuments.jsx` | 149 | _sin describir_ |
| `ISpaceBoard.jsx` | 148 | _sin describir_ |
| `ScheduledCallBadge.jsx` | 144 | _sin describir_ |
| `IACRMPlanes.jsx` | 119 | _sin describir_ |
| `constants.js` | 116 | _sin describir_ |
| `ZoomLista.jsx` | 107 | Lista compacta y clickeable de Zooms — la usan los apartados "Calentitos" y |
| `command-metrics.js` | 106 | _sin describir_ |
| `date-range.js` | 97 | _sin describir_ |
| `PublicLanding.jsx` | 93 | _sin describir_ |
| `PortfolioDocument.jsx` | 92 | _sin describir_ |
| `plan-semanal.js` | 91 | la lógica pura del Plan Semanal. |
| `LeadPropertyPicker.jsx` | 85 | _sin describir_ |
| `dates.js` | 76 | Helpers de fecha del Control de Zooms, compartidos entre el panel CRUD |
| `CreateWorkspace.jsx` | 70 | _sin describir_ |
| `CompanyDrive.jsx` | 68 | _sin describir_ |
| `command-report.js` | 63 | _sin describir_ |
| `property-report.js` | 52 | _sin describir_ |
| `portfolio-presentation.js` | 43 | Display helpers shared by the client dossier and its verification. |
| `PropertyReportPanel.jsx` | 39 | _sin describir_ |
| `MiDia.css` | 30 | _sin describir_ |
| `productivity-metrics.js` | 20 | _sin describir_ |
| `create-workflow.js` | 17 | _sin describir_ |
| `link-name.js` | 15 | _sin describir_ |
| `follow-up.js` | 11 | _sin describir_ |
| `portfolio-origin.js` | 9 | _sin describir_ |
| `CreateWorkspace.css` | 8 | _sin describir_ |
| `indicators.js` | 6 | _sin describir_ |
| `ISpaceBoard.css` | 5 | _sin describir_ |

### `src/clients/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `index.js` | 250 | Resolver del cliente activo según la URL. |

### `src/clients/_shared/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `defaults.js` | 299 | Config base que TODOS los clientes heredan. |
| `client-value.js` | 40 | _sin describir_ |

### `src/clients/brasa-y-piedra/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 140 | _sin describir_ |

### `src/clients/clinica-dental/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 311 | _sin describir_ |

### `src/clients/clinica-dental-demo/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 15 | _sin describir_ |

### `src/clients/demo/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 113 | _sin describir_ |

### `src/clients/duke/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 101 | Configuración del cliente DUKE (cliente original de Stratos AI, en producción). |

### `src/clients/gasil/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 422 | _sin describir_ |

### `src/clients/grupo28/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 100 | _sin describir_ |

### `src/clients/i-space/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 82 | _sin describir_ |

### `src/clients/legacy-design/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 192 | Configuración del tenant LEGACY DESIGN (corporativo Duke — arquitectura y |

### `src/clients/muebleria/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 182 | _sin describir_ |

### `src/clients/nsg/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 270 | _sin describir_ |

### `src/clients/stratos-sales/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 77 | Configuracion del cliente STRATOS SALES. |

### `src/clients/tenant/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 96 | Entrada neutral para organizaciones creadas desde la consola de plataforma. |
| `managed-features.js` | 26 | _sin describir_ |

### `src/clients/tgenius/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 90 | _sin describir_ |

### `src/clients/vega/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `config.js` | 196 | _sin describir_ |

### `src/components/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `UpdatePill.jsx` | 157 | _sin describir_ |
| `ErrorBoundary.jsx` | 99 | React Error Boundary — captura errores de render y los muestra limpiamente |

### `src/contexts/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `AuthContext.jsx` | 383 | Estado global de autenticación — conectado a Supabase Auth. |
| `ClientOrgGuard.jsx` | 83 | _sin describir_ |
| `ClientContext.jsx` | 70 | _sin describir_ |
| `TenantConfigGate.jsx` | 68 | _sin describir_ |

### `src/data/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `constants.js` | 18 | Re-exporta STAGES y STAGE_COLORS desde el design system. |

### `src/dental-demo/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `ClinicalDemoApp.jsx` | 832 | _sin describir_ |
| `clinical-demo-app.css` | 669 | _sin describir_ |
| `clinical-demo-workspace.css` | 496 | _sin describir_ |
| `ClinicalDemoWorkspace.jsx` | 445 | _sin describir_ |
| `clinical-readiness.css` | 301 | _sin describir_ |
| `ClinicalReadiness.jsx` | 290 | _sin describir_ |
| `DentalDemo.jsx` | 63 | _sin describir_ |
| `HuliWorkspace.jsx` | 43 | _sin describir_ |
| `ClinicalProfile.jsx` | 16 | _sin describir_ |
| `model.js` | 16 | _sin describir_ |
| `HuliContext.jsx` | 14 | _sin describir_ |
| `DentalProfile.jsx` | 13 | _sin describir_ |
| `TenantHuliWorkspace.jsx` | 11 | _sin describir_ |
| `profile-data.js` | 10 | _sin describir_ |
| `DentalProfileRouter.jsx` | 7 | _sin describir_ |
| `DentalIdentity.jsx` | 5 | _sin describir_ |
| `dental-demo.css` | 4 | _sin describir_ |
| `huli-workspace.css` | 4 | _sin describir_ |

### `src/design-system/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `tokens.js` | 254 | FUENTE ÚNICA DE VERDAD para colores, tipografías y espaciado de Stratos AI. |
| `primitives.jsx` | 159 | Componentes UI atómicos compartidos entre landing y app. |

### `src/guest/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `backend.js` | 86 | _sin describir_ |
| `Workspace.jsx` | 29 | _sin describir_ |
| `boundary.js` | 28 | _sin describir_ |
| `AuthContext.jsx` | 14 | _sin describir_ |
| `ClientContext.jsx` | 14 | _sin describir_ |
| `native.js` | 10 | _sin describir_ |
| `main.jsx` | 6 | _sin describir_ |
| `copilot-session.js` | 4 | _sin describir_ |

### `src/hooks/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `useZoomAgendados.js` | 202 | _sin describir_ |
| `useWhatsAppInbox.js` | 178 | _sin describir_ |
| `useCopilotInbox.js` | 125 | Bandeja/Notificaciones del módulo Copilot: monitorea la tabla tg_bot_activity |
| `useViewport.js` | 92 | Hook único para detectar tamaño de pantalla. Lo usan los componentes del |
| `useTeam.js` | 74 | _sin describir_ |
| `useScheduledCalls.js` | 73 | Devuelve un Map<phoneDigits, { id, phone_e164, scheduled_at }> con las |
| `useChatScroll.js` | 69 | _sin describir_ |
| `useProperties.js` | 45 | _sin describir_ |
| `useDialogFocus.js` | 44 | _sin describir_ |
| `useRailsConfig.js` | 43 | _sin describir_ |
| `useAuth.js` | 30 | Hook para consumir AuthContext desde cualquier componente. |
| `useClient.js` | 27 | Hook para consumir el contexto del cliente activo. |

### `src/landing/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `manual-content.js` | 2958 | Manual público de Stratos. Contenido revisado el 23 de noviembre de 2026. |
| `PrivacyPolicy.jsx` | 1222 | _sin describir_ |
| `ManualMarketing.jsx` | 1026 | _sin describir_ |
| `Diagnostico.jsx` | 974 | _sin describir_ |
| `DeliveryHubCRM.jsx` | 881 | _sin describir_ |
| `manual-telegram-content.js` | 715 | Manual del COPILOT / Asistente IA (Duke del Caribe) |
| `OnboardingCallCenter.jsx` | 687 | _sin describir_ |
| `LoginScreen.jsx` | 652 | Pantalla de autenticación completa para la app |
| `DataDeletion.jsx` | 554 | _sin describir_ |
| `PricingScreen.jsx` | 552 | _sin describir_ |
| `DukeLeadRouter.jsx` | 343 | _sin describir_ |
| `LandingMarketing.css` | 288 | _sin describir_ |
| `ManualNSG.jsx` | 288 | _sin describir_ |
| `ManualGasil.jsx` | 285 | _sin describir_ |
| `ManualLegacy.jsx` | 246 | _sin describir_ |
| `ManualBrasa.jsx` | 235 | _sin describir_ |
| `ManualMuebleria.jsx` | 224 | _sin describir_ |
| `Functionalities.css` | 203 | _sin describir_ |
| `OAuthConsent.jsx` | 193 | Autorizar un asistente de IA (Claude, ChatGPT…) a usar Stratos. |
| `ManualCRM.css` | 182 | _sin describir_ |
| `ManualCRM.jsx` | 126 | _sin describir_ |
| `HeroFlowBackdrop.jsx` | 119 | _sin describir_ |
| `LandingMarketing.jsx` | 115 | _sin describir_ |
| `marketing-content.js` | 108 | _sin describir_ |
| `LoginScreenNative.jsx` | 99 | _sin describir_ |
| `ModuleShowcase.jsx` | 91 | _sin describir_ |
| `FeatureMotion.jsx` | 90 | _sin describir_ |
| `ModuleShowcase.css` | 66 | _sin describir_ |
| `Functionalities.jsx` | 65 | _sin describir_ |
| `RecoveryForm.jsx` | 60 | _sin describir_ |
| `FeatureMotion.css` | 55 | _sin describir_ |
| `LoginScreen.css` | 45 | _sin describir_ |
| `LoginScreenNative.css` | 39 | _sin describir_ |
| `ServicesTicker.jsx` | 29 | _sin describir_ |
| `AppDownloads.jsx` | 28 | _sin describir_ |
| `HeroFlowBackdrop.css` | 26 | _sin describir_ |
| `AppDownloads.css` | 24 | _sin describir_ |
| `ServicesTicker.css` | 23 | _sin describir_ |
| `CRMComparison.jsx` | 21 | _sin describir_ |
| `EmailConfirmation.jsx` | 19 | _sin describir_ |
| `MarketingBrand.jsx` | 4 | _sin describir_ |

### `src/lib/`

| Archivo | Líneas | Qué hace |
|---|---|---|
| `telegram.js` | 806 | Pareo del bot de Telegram con el perfil del asesor. |
| `auth.js` | 702 | _sin describir_ |
| `push.js` | 422 | Sistema de suscripción a notificaciones Web Push |
| `next-action-engine.js` | 371 | _sin describir_ |
| `offline-mode.js` | 351 | _sin describir_ |
| `lead-storage.js` | 343 | _sin describir_ |
| `whatsapp-chat.js` | 326 | _sin describir_ |
| `utils.js` | 316 | Utilidades compartidas entre todas las vistas. |
| `push-native.js` | 302 | _sin describir_ |
| `lead-save.js` | 288 | _sin describir_ |
| `native.js` | 282 | _sin describir_ |
| `manual-stratos-doc.js` | 232 | _sin describir_ |
| `organize-notes.js` | 220 | _sin describir_ |
| `docx.js` | 201 | _sin describir_ |
| `whatsapp-signup.js` | 196 | _sin describir_ |
| `lead-backup.js` | 192 | _sin describir_ |
| `speech-native.js` | 189 | _sin describir_ |
| `recordatorios-locales.js` | 179 | _sin describir_ |
| `informe-doc.js` | 175 | _sin describir_ |
| `audit.js` | 151 | Cliente del sistema de auditoría |
| `rails-store-legacy.js` | 143 | Store scoped to one authenticated person and organization. Never publishes an unconfirmed write. |
| `push-ios.js` | 133 | _sin describir_ |
| `markdown.jsx` | 129 | Mini renderer Markdown → React. Pensado para las notas privadas que la IA |
| `iagents-actions.js` | 126 | _sin describir_ |
| `webhook-diagnostico-stratos.js` | 112 | Envía los resultados del diagnóstico Stratos AI al webhook n8n del funnel. |
| `rails-config.js` | 107 | _sin describir_ |
| `whatsapp-admin.js` | 105 | _sin describir_ |
| `chunk-recovery.js` | 103 | _sin describir_ |
| `llamadas.js` | 93 | Consultas y estado local de los avisos de llamada del equipo. |
| `backup.js` | 85 | _sin describir_ |
| `lead-draft.js` | 85 | Autosave del borrador del modal "Registrar cliente" |
| `whatsapp-sales.js` | 85 | Contacto comercial de Stratos AI para las experiencias públicas de venta. |
| `avisos-nativos.js` | 79 | _sin describir_ |
| `transcribir.js` | 78 | _sin describir_ |
| `ringer.js` | 72 | _sin describir_ |
| `agenda.js` | 71 | _sin describir_ |
| `form-submit.js` | 71 | Envía un formulario público (sin sesión) a la edge function `form-submit`. |
| `portfolio-cache.js` | 70 | Complete portfolio snapshots, separate from the localStorage auth quota. |
| `supabase.js` | 70 | _sin describir_ |
| `recovery.js` | 62 | Recuperación de contraseña por CÓDIGO al correo de recuperación. |
| `telefono.js` | 61 | _sin describir_ |
| `suggest-actions.js` | 58 | Cliente del agente IA "co-pilot" que sugiere próximas acciones |
| `common-entry.js` | 55 | _sin describir_ |
| `leads-catch-up.js` | 51 | Realtime only delivers what happens while the socket is connected. A phone |
| `rails-store.js` | 51 | _sin describir_ |
| `financial-data.js` | 41 | _sin describir_ |
| `password-change.js` | 39 | Change only the authenticated user's password; never trust a cached UI identity. |
| `oauth-consent.js` | 37 | _sin describir_ |
| `copilot-demo.js` | 36 | Demo messages are local examples; they never claim to write to a real account. |
| `copilot-reminders.js` | 36 | _sin describir_ |
| `read-all-rows.js` | 36 | _sin describir_ |
| `copilot-history.js` | 34 | _sin describir_ |
| `app-review-access.native.js` | 32 | _sin describir_ |
| `service-errors.js` | 32 | _sin describir_ |
| `copilot-profile.js` | 29 | A failed profile lookup is not evidence that Copilot is disabled. |
| `copilot-delivery.js` | 27 | _sin describir_ |
| `company-drive.js` | 24 | _sin describir_ |
| `rails-gestion.js` | 24 | Valida el borrador una vez; un envío incierto se reintenta sin alterar su payload. |
| `auth-events.js` | 22 | _sin describir_ |
| `account-security.js` | 20 | Bound network waits without treating an uncertain write as success. |
| `project-copilot.js` | 18 | _sin describir_ |
| `app-review-access.js` | 12 | Implementación web: App Review no existe fuera del binario móvil. |
| `copilot-session.js` | 12 | _sin describir_ |
| `huli.js` | 10 | _sin describir_ |
| `email-confirmation.js` | 9 | Consume only email-change callbacks, without installing a URL-supplied session. |
| `login-identity.js` | 8 | Short Stratos usernames use the same registered domain as full email logins. |
| `portfolio-route.js` | 8 | _sin describir_ |
| `rails-preview.js` | 8 | La vista previa conserva la ruta y el cliente; nunca arrastra el hash de autenticación. |

---

## 4. ¿Dónde está el texto "..."?

Textos visibles de la app y el archivo donde viven. Útil cuando alguien te
dice "cambiá el botón que dice X" y no sabés por dónde empezar.

| Texto | Archivo |
|---|---|
| ¿A qué cliente se le cobra? (ej: Duke) | `src/app/views/CuentasCobro.jsx:321` |
| ¿Cómo funciona el Escáner IA? | `src/app/views/RRHHModule.jsx:820` |
| ¿Cuánto te llevó? (opcional) | `src/app/views/Marketing.jsx:2469` |
| ¿Cuánto? | `src/app/views/Copilot.jsx:1308` |
| ¿De qué empresa es? | `src/app/views/Marketing.jsx:1598` |
| ¿De qué empresa? | `src/app/views/Marketing.jsx:1742` |
| ¿De qué es? (opcional) | `src/app/views/Copilot.jsx:1321` |
| ¿De qué se habla acá? (opcional) | `src/app/views/ChatEquipo.jsx:529` |
| ¿Eliminar usuario? | `src/app/features/Admin/AdminPanel.jsx:513` |
| ¿En qué empresa? (opcional) | `src/app/views/Marketing.jsx:2460` |
| ¿En qué etapas tienes citas con el cliente? | `src/app/features/Admin/PipelineConfiguratorAdmin.jsx:359` |
| ¿Qué necesitas? (ej. Flyer promo…) * | `src/app/views/Marketing.jsx:2190` |
| Abre el enlace y revisa un borrador de nota. | `src/dental-demo/ClinicalDemoApp.jsx:79` |
| Abriendo comprobante… | `src/app/views/Caja.jsx:555` |
| Abriendo tu espacio clínico… | `src/dental-demo/ClinicalProfile.jsx:14` |
| Abriendo tu espacio… | `src/app/App.jsx:2197` |
| Abriendo… | `src/app/views/ChatEquipo.jsx:555` |
| Abrir | `src/app/features/Admin/CatalogConfiguratorAdmin.jsx:147` |
| Abrir aparte | `src/app/views/CRM/LeadDocuments.jsx:143` |
| Abrir carpeta de Drive | `src/app/views/LandingPages/index.jsx:1425` |
| Abrir carpeta en Drive | `src/app/views/Marketing.jsx:690` |
| Abrir Copilot con esta ficha | `src/app/views/CRM/components.jsx:4020` |
| Abrir Discovery | `src/app/views/CRM/index.jsx:5414` |
| Abrir el expediente completo | `src/app/views/WhatsApp.jsx:475` |
| Abrir el expediente completo del cliente | `src/app/views/WhatsApp.jsx:456` |
| Abrir evidencia | `src/app/views/Marketing.jsx:2347` |
| Abrir Huli para completar la configuración | `src/dental-demo/HuliWorkspace.jsx:30` |
| Abrir Infobip | `src/app/features/Admin/WhatsAppOnboardingAdmin.jsx:293` |
| Abrir la ficha completa | `src/app/views/Marketing.jsx:1571` |
| Abrir la ficha completa — acá se edita todo | `src/app/views/Marketing.jsx:1380` |
| Abrir la ficha de la propiedad | `src/app/views/Marketing.jsx:2015` |
| Abrir mi CRM | `src/app/features/Admin/PlatformAdminConsole.jsx:262` |
| Abrir perfil | `src/app/views/CRM/index.jsx:5412` |
| Abrir portafolio | `src/app/views/LandingPages/CreateWorkspace.jsx:59` |
| Abrir presentación | `src/app/views/LandingPages/index.jsx:1287` |
| Abrir sección | `src/app/features/Admin/PlatformAdminConsole.jsx:241` |
| Abrir Space | `src/app/views/CompanyDrive.jsx:50` |
| Abrir WhatsApp | `src/app/views/CRM/LeadWhatsAppChat.jsx:964` |
| Abrirlo en Drive | `src/app/features/MetaPanel/DocsStratos.jsx:205` |
| Acceso | `src/app/features/Admin/PlatformUsersAdmin.jsx:152` |
| Acceso de demostración | `src/dental-demo/ClinicalDemoApp.jsx:90` |
| Acceso de empresas: | `src/app/features/Admin/CompanyOnboarding.jsx:137` |
| Acceso limitado al CRM | `src/app/features/Admin/PlatformUsersAdmin.jsx:142` |
| Acceso listo | `src/app/features/Admin/CompanyOnboarding.jsx:131` |
| Acceso temporal | `src/app/features/Admin/AdminPanel.jsx:493` |
| Acceso temporal — cópialo ahora | `src/app/features/Admin/PlatformAdminConsole.jsx:82` |
| Accesos temporales | `src/app/features/Admin/PlatformAdminConsole.jsx:136` |
| Acción vencida | `src/app/views/CRM/index.jsx:4357` |
| Acciones | `src/app/views/CRM/index.jsx:4431` |
| Acciones acumuladas · Asesores vs. iAgents | `src/app/views/Dash.jsx:85` |
| Acciones de cierre IA | `src/app/views/CRM/components.jsx:5429` |
| Acciones por bloque | `src/app/features/Admin/RailsSettings.jsx:79` |
| Activa tu Copilot AI | `src/app/views/Copilot.jsx:2020` |
| Activar para el equipo | `src/app/features/Admin/RailsSettings.jsx:72` |
| Activar solo lectura | `src/app/features/Admin/WhatsAppOnboardingAdmin.jsx:312` |
| Actividad | `src/app/features/Projects/ProjectWeekPlanner.jsx:176` |
| Actividad del equipo IA — hoy | `src/app/views/IACRM.jsx:299` |
| Actividad reciente | `src/app/views/CRM/index.jsx:5997` |
| Actividad registrada | `src/app/features/Admin/PlatformCompanyCRM.jsx:246` |
| Actividad y alertas | `src/app/features/Admin/PlatformAdminConsole.jsx:113` |
| Actividades de la semana | `src/app/features/Projects/ProjectWeekPlanner.jsx:207` |
| ACTIVO | `src/app/views/CRM/components.jsx:5316` |
| Activos | `src/app/features/Admin/PlatformUsersAdmin.jsx:121` |
| Activos e inactivos | `src/app/features/Admin/PlatformUsersAdmin.jsx:121` |
| Activos post-Zoom | `src/app/views/ComandoDirectivo.jsx:462` |
| Activos post-Zoom: | `src/app/views/CRM/ZoomBoard.jsx:170` |
| Actual: | `src/app/components/LoginEmailPanel.jsx:40` |
| Actualización del sistema | `src/app/components/DynIsland.jsx:408` |
| Actualización Importante | `src/app/components/DynamicIsland.jsx:132` |
| Actualizando tu tablero… | `src/app/views/ISpaceBoard.jsx:129` |
| Actualizar | `src/app/features/Admin/CatalogConfiguratorAdmin.jsx:114` |
| Actualizar consola | `src/app/features/Admin/PlatformAdminConsole.jsx:272` |
| Actualizar tablero | `src/app/views/ISpaceBoard.jsx:102` |
| Adjuntar | `src/app/views/ChatEquipo.jsx:481` |
| Adjuntar imagen, audio o archivo | `src/app/views/CRM/LeadWhatsAppChat.jsx:853` |
| Adjuntar PDF, documento o audio | `src/app/views/CRM/components.jsx:1834` |
| Administración de Stratos | `src/app/features/Admin/PlatformAdminConsole.jsx:256` |
| Administrador | `src/app/features/Admin/CompanyOnboarding.jsx:131` |
| Administrador de demostración | `src/dental-demo/DentalIdentity.jsx:3` |
| Administrar Marketing | `src/app/features/Admin/PlatformUsersAdmin.jsx:142` |
| Agenda | `src/app/features/Projects/ProjectWorkspace.jsx:311` |
| Agenda dental | `src/dental-demo/DentalDemo.jsx:47` |
| Agenda, lista de acción, documentos y plan | `src/app/App.jsx:3306` |
| Agendar en Huli | `src/dental-demo/HuliWorkspace.jsx:38` |
| Agendar fecha | `src/app/views/CRM/index.jsx:4751` |
| Agendar llamada | `src/app/views/LandingPages/LandingPagePreview.jsx:114` |
| Agente de informe de avance | `src/app/features/Projects/ProjectWorkspace.jsx:79` |
| Agente Ejecutivo | `src/app/components/Chat.jsx:74` |
| Agente preparando el informe. | `src/app/features/Projects/ProjectWorkspace.jsx:143` |
| Agente Stratos | `src/app/components/Chat.jsx:60` |
| Agrega un teléfono…  +1 555 … | `src/app/views/CRM/components.jsx:1309` |
| Agregar | `src/app/features/MetaPanel/index.jsx:1377` |
| Agregar actividad | `src/app/features/Projects/ProjectWeekPlanner.jsx:199` |
| Agregar etapa | `src/app/features/Admin/PipelineConfiguratorAdmin.jsx:333` |
| Agregar otro | `src/app/views/Marketing.jsx:2521` |
| Agregar propiedad | `src/app/views/LandingPages/CreateWorkspace.jsx:44` |
| Agregar tarea de prioridad… | `src/app/views/PlanSemanal.jsx:486` |
| Agregar una columna propia a la hoja | `src/app/views/Marketing.jsx:1466` |
| Ahora no | `src/app/views/Copilot.jsx:1965` |
| Al mover un cliente a | `src/app/features/Admin/PipelineConfiguratorAdmin.jsx:375` |
| ALDEA ZAMA · TULUM | `src/app/views/LandingPages/index.jsx:308` |
| Alergias registradas | `src/dental-demo/ClinicalDemoApp.jsx:272` |
| Alta | `src/app/features/Projects/ProjectWorkspace.jsx:92` |
| Alta intención | `src/app/views/ZoomControl/index.jsx:597` |
| Alta intención — señal de cierre en el Zoom | `src/app/views/ZoomControl/index.jsx:710` |
| Amenidades | `src/app/views/LandingPages/PortfolioDocument.jsx:78` |
| Amenidades (separadas por coma) | `src/app/views/LandingPages/index.jsx:763` |
| Análisis IA | `src/app/views/CRM/components.jsx:5191` |
| Analizar | `src/app/views/CRM/index.jsx:5409` |
| Analizar con IA → | `src/app/views/Dash.jsx:241` |
| Anterior | `src/app/features/Admin/PlatformCompanyCRM.jsx:255` |
| Añade tareas concretas para este cliente | `src/app/views/CRM/components.jsx:2166` |
| Añadir | `src/app/views/CRM/components.jsx:5583` |
| Añadir criterio | `src/app/views/ISpaceBoard.jsx:122` |
| Añadir tarea | `src/app/views/ISpaceBoard.jsx:138` |
| Aparecerán al inicio de su pipeline en | `src/app/views/CRM/index.jsx:6278` |
| Aplicaciones | `src/app/App.jsx:3366` |
| Apps | `src/app/App.jsx:2534` |
| Aprobar entrega | `src/app/features/Projects/ProjectWorkspace.jsx:168` |
| Área | `src/app/features/Admin/PlatformUsersAdmin.jsx:134` |
| Áreas de atención | `src/app/views/RRHHModule.jsx:793` |
| Arrastra el CV aquí o haz clic para subir | `src/app/views/RRHHModule.jsx:716` |
| Arrastra para cambiar la prioridad | `src/app/views/Marketing.jsx:2243` |
| Asesor | `src/app/features/Admin/PlatformCompanyCRM.jsx:249` |
| Asesor: | `src/app/features/Admin/PlatformCompanyCRM.jsx:253` |
| Así te ayuda a operar | `src/app/components/CopilotCapabilities.jsx:117` |
| Asignar a | `src/app/features/Admin/WhatsAppOnboardingAdmin.jsx:268` |
| Asignar a un asesor | `src/app/features/MetaPanel/index.jsx:1013` |
| Asignar a… | `src/app/views/Marketing.jsx:870` |
| Asignar responsable | `src/app/features/MetaPanel/index.jsx:1002` |
| Asistió (sem.) | `src/app/views/ZoomControl/Resumen.jsx:421` |
| Atención Inmediata | `src/app/views/Dash.jsx:235` |
| Atrás | `src/app/views/LandingPages/CreateWorkspace.jsx:64` |
| Auditoría de preparación | `src/dental-demo/ClinicalDemoApp.jsx:756` |
| Aún no configuras un correo de recuperación. | `src/app/views/Profile.jsx:406` |
| Aún no hay documentos | `src/app/features/MetaPanel/index.jsx:1880` |
| Aún no hay usuarios activos. | `src/app/features/Admin/CajaPermissionsAdmin.jsx:127` |
| Autor del hito | `src/app/views/CRM/ZoomBoard.jsx:244` |
| Badge | `src/app/views/LandingPages/index.jsx:665` |
| Baja | `src/app/features/Projects/ProjectWorkspace.jsx:92` |
| Bajar | `src/app/features/Admin/PipelineConfiguratorAdmin.jsx:347` |
| Bajo · Medio · Alto | `src/app/views/CRM/components.jsx:3435` |
| Borrador para el propietario | `src/app/views/CRM/PropertyReportPanel.jsx:35` |
| Borradores de esta demo | `src/dental-demo/ClinicalDemoApp.jsx:303` |
| Buscar (⌘K) | `src/app/App.jsx:2624` |
| Buscar asesor… | `src/app/views/CRM/components.jsx:3192` |
| Buscar candidato... | `src/app/views/RRHHModule.jsx:416` |
| Buscar cliente | `src/app/features/Admin/PlatformCompanyCRM.jsx:249` |
| Buscar cliente o teléfono… | `src/app/views/WhatsApp.jsx:212` |
| Buscar cliente, proyecto, liner… | `src/app/views/ZoomControl/index.jsx:512` |
| Buscar desarrollo o zona… | `src/app/views/LandingPages/index.jsx:1401` |
| Buscar empresa | `src/app/features/Admin/CompanyOnboarding.jsx:106` |
| Buscar empresa… | `src/app/features/Admin/CatalogConfiguratorAdmin.jsx:122` |
| Buscar en las actividades… | `src/app/views/Marketing.jsx:1789` |
| Buscar en papelera… | `src/app/views/Trash.jsx:99` |
| Buscar nombre o email… | `src/app/features/Admin/AdminPanel.jsx:352` |
| Buscar paciente en Huli | `src/dental-demo/HuliWorkspace.jsx:31` |
| Buscar paciente o profesional… | `src/dental-demo/ClinicalDemoWorkspace.jsx:87` |
| Buscar por categoría, obra, persona… | `src/app/views/Caja.jsx:460` |
| Buscar por nombre, correo o empresa | `src/app/features/Admin/PlatformUsersAdmin.jsx:115` |
| Buscar por nombre, masterbroker o contacto… | `src/app/views/ERP.jsx:459` |
| Buscar por nombre… | `src/dental-demo/HuliWorkspace.jsx:31` |
| Buscar propiedad, ubicación, estatus, año… | `src/app/views/Marketing.jsx:1437` |
| Buscar propiedades | `src/app/views/LandingPages/CreateWorkspace.jsx:43` |
| Buscar solicitudes… | `src/app/views/Marketing.jsx:2178` |
| Buscar tareas | `src/app/views/ISpaceBoard.jsx:131` |
| Buscar una tarea… | `src/app/views/ISpaceBoard.jsx:131` |
| Cada día: | `src/app/views/ISpaceBoard.jsx:145` |
| Cada semana: | `src/app/views/ISpaceBoard.jsx:145` |
| Cada trimestre: | `src/app/views/ISpaceBoard.jsx:145` |
| Caja | `src/app/views/Caja.jsx:298` |
| Caja: contrato y permisos | `src/app/features/Admin/CajaPermissionsAdmin.jsx:98` |
| CALCULADORA DE RETORNO | `src/app/views/LandingPages/index.jsx:884` |
| Calificación BANT | `src/app/views/CRM/components.jsx:5342` |
| Cambiar cuánto gana | `src/app/views/Nomina.jsx:180` |
| Cambiar el estatus | `src/app/views/Marketing.jsx:1582` |
| Cambiar etapa | `src/app/views/CRM/components.jsx:281` |
| Cambiar fecha | `src/app/features/MetaPanel/index.jsx:1256` |
| Cambiar la etapa del lead | `src/app/views/WhatsApp.jsx:503` |
| Cambiar orden de las tarjetas de prioridad | `src/app/views/CRM/index.jsx:2700` |
| Cambiar posición de prioridad | `src/app/views/CRM/index.jsx:2861` |
| Cambiar prioridad | `src/app/features/MetaPanel/index.jsx:1553` |
| Cambios sin guardar | `src/app/features/Admin/PipelineConfiguratorAdmin.jsx:319` |
| Campañas Recientes | `src/app/views/LandingPages/index.jsx:1258` |
| Campo requerido | `src/app/views/LandingPages/index.jsx:644` |
| Canal de la gestión | `src/app/views/MiDia.jsx:44` |
| Canales | `src/app/views/ChatEquipo.jsx:303` |
| Cancelar | `src/app/features/Admin/AdminPanel.jsx:518` |
| Cancelar comentario | `src/app/views/Copilot.jsx:1289` |
| CANDIDATO IDENTIFICADO | `src/app/views/RRHHModule.jsx:747` |
| Características | `src/app/views/LandingPages/index.jsx:707` |
| Cargando accesos… | `src/app/features/Admin/PlatformAdminConsole.jsx:143` |
| Cargando actividad… | `src/app/features/Projects/ProjectWorkspace.jsx:372` |
| Cargando clientes… | `src/app/features/Admin/PlatformCompanyCRM.jsx:252` |
| Cargando conversación… | `src/app/views/Copilot.jsx:1200` |
| Cargando conversaciones… | `src/app/views/WhatsApp.jsx:263` |
| Cargando demo dental… | `src/main.jsx:330` |
| Cargando el catálogo de tu empresa… | `src/app/views/LandingPages/CreateWorkspace.jsx:46` |
| Cargando el plan… | `src/app/views/PlanSemanal.jsx:369` |
| Cargando el tablero… | `src/app/views/ComandoOps.jsx:127` |
| Cargando empresas… | `src/app/features/Admin/PipelineConfiguratorAdmin.jsx:301` |
| Cargando entregas… | `src/app/features/Projects/ProjectAgenda.jsx:14` |
| Cargando equipo… | `src/app/App.jsx:2652` |
| Cargando ficha del cliente… | `src/app/features/Admin/PlatformCompanyCRM.jsx:225` |
| Cargando historial… | `src/app/features/Projects/ProjectWorkspace.jsx:198` |
| Cargando movimientos… | `src/app/views/Caja.jsx:467` |
| Cargando perfil dental… | `src/dental-demo/DentalProfile.jsx:11` |
| Cargando permisos… | `src/app/features/Admin/CajaPermissionsAdmin.jsx:102` |
| Cargando pipeline… | `src/app/features/Admin/PipelineConfiguratorAdmin.jsx:336` |
| Cargando proyectos… | `src/app/features/Projects/ProjectWorkspace.jsx:315` |
| Cargando tus carpetas… | `src/app/views/CompanyDrive.jsx:52` |
| Cargando Zooms… | `src/app/views/ZoomControl/index.jsx:529` |
| Cargando… | `src/app/features/Admin/CatalogConfiguratorAdmin.jsx:124` |
| Cargo / Departamento | `src/app/views/RRHHModule.jsx:609` |
| Carpeta de crudos | `src/app/views/Marketing.jsx:2039` |
| Carpeta de Drive | `src/app/views/ERP.jsx:706` |
| Catálogo de Propiedades | `src/app/views/LandingPages/index.jsx:1303` |
| Catálogo de Proyectos | `src/app/views/ERP.jsx:351` |
| Catálogos y Drives por empresa | `src/app/features/Admin/CatalogConfiguratorAdmin.jsx:111` |
| Centro de Agentes IA | `src/app/views/CRM/index.jsx:5578` |
| Centro de Inteligencia | `src/app/components/DynamicIsland.jsx:81` |
| Centro de Inteligencia — Activo | `src/app/components/DynamicIsland.jsx:102` |
| Centro de soporte | `src/app/features/Admin/PlatformAdminConsole.jsx:232` |
| Cerrar | `src/app/App.jsx:3222` |
| Cerrar (Esc) | `src/app/views/ZoomControl/index.jsx:811` |
| Cerrar detalle | `src/app/views/ZoomControl/Resumen.jsx:309` |
| Cerrar documento | `src/app/views/CRM/LeadDocuments.jsx:139` |
| Cerrar editor | `src/app/features/Admin/PlatformUsersAdmin.jsx:146` |
| Cerrar editor de usuario | `src/app/features/Admin/PlatformUsersAdmin.jsx:128` |
| Cerrar ficha del cliente | `src/app/features/Admin/PlatformCompanyCRM.jsx:227` |
| Cerrar formulario | `src/app/views/CRM/index.jsx:3316` |
| Cerrar guía de funciones | `src/app/components/CopilotCapabilities.jsx:120` |
| Cerrar menú | `src/app/components/MobileHeaderMenu.jsx:52` |
| Cerrar navegación | `src/app/features/Admin/PlatformAdminConsole.jsx:253` |
| Cerrar sesión | `src/app/App.jsx:2205` |
| Cerrar Space | `src/app/features/MetaPanel/index.jsx:751` |
| Cerrar vista previa | `src/app/views/LandingPages/LandingPagePreview.jsx:152` |
| Certificación de tu cuenta Huli | `src/dental-demo/ClinicalReadiness.jsx:199` |
| Chats | `src/app/views/WhatsApp.jsx:633` |
| Cierres | `src/app/views/Team.jsx:116` |
| Citas asignadas al presentador principal | `src/app/views/ZoomControl/Graficas.jsx:244` |
| Citas del día | `src/dental-demo/HuliWorkspace.jsx:37` |
| Citas del rango por responsable de agenda | `src/app/views/ZoomControl/Graficas.jsx:239` |
| Citas demo | `src/dental-demo/DentalDemo.jsx:48` |
| Clave privada del perfil | `src/dental-demo/ClinicalProfile.jsx:13` |
| Click para agendar fecha/hora de la cita | `src/app/views/CRM/index.jsx:4728` |
| Click para editar | `src/app/features/MetaPanel/index.jsx:405` |
| Click para escribir el número directamente | `src/app/views/CRM/components.jsx:699` |
| Cliente | `src/app/features/Admin/PlatformCompanyCRM.jsx:251` |
| Clínica Dental · Demo | `src/dental-demo/DentalProfile.jsx:11` |


_(946 textos más — usá `npm run buscar "texto"`)_

---

## 5. Archivos grandes sin describir

Estos no tienen comentario de cabecera, así que el mapa no puede explicar qué
hacen. Agregarles un bloque `/** ... */` arriba los hace aparecer solos acá.

- `src/app/views/CRM/index.jsx` (6765 líneas)
- `src/app/App.jsx` (3462 líneas)
- `src/app/views/Marketing.jsx` (3084 líneas)
- `src/app/features/MetaPanel/index.jsx` (2359 líneas)
- `src/app/views/Copilot.jsx` (2062 líneas)
- `src/landing/PrivacyPolicy.jsx` (1222 líneas)
- `src/landing/ManualMarketing.jsx` (1026 líneas)
- `src/landing/Diagnostico.jsx` (974 líneas)
- `src/app/views/CRM/LeadWhatsAppChat.jsx` (970 líneas)
- `src/app/views/ComandoDirectivo.jsx` (965 líneas)
- `src/landing/DeliveryHubCRM.jsx` (881 líneas)
- `src/app/views/RRHHModule.jsx` (846 líneas)
- `src/app/features/Admin/Rails.css` (832 líneas)
- `src/dental-demo/ClinicalDemoApp.jsx` (832 líneas)
- `src/app/views/InformeAvances.jsx` (747 líneas)
- `src/app/views/ERP.jsx` (742 líneas)
- `src/lib/auth.js` (702 líneas)
- `src/landing/OnboardingCallCenter.jsx` (687 líneas)
- `src/dental-demo/clinical-demo-app.css` (669 líneas)
- `src/app/views/WhatsApp.jsx` (667 líneas)
- `src/app/data/catalogoProyectos.js` (611 líneas)
- `src/app/views/Caja.jsx` (593 líneas)
- `src/app/views/ChatEquipo.jsx` (569 líneas)
- `src/landing/DataDeletion.jsx` (554 líneas)
- `src/landing/PricingScreen.jsx` (552 líneas)
- `src/app/views/PlanSemanal.jsx` (516 líneas)
- `src/app/views/ComandoDirectivo.pdf.js` (514 líneas)
- `src/dental-demo/clinical-demo-workspace.css` (496 líneas)
- `src/app/views/ZoomControl/Resumen.jsx` (490 líneas)
- `src/app/views/CuentasCobro.jsx` (463 líneas)
- `src/main.jsx` (451 líneas)
- `src/dental-demo/ClinicalDemoWorkspace.jsx` (445 líneas)
- `src/app/views/FinanzasAdmin.jsx` (443 líneas)
- `src/clients/gasil/config.js` (422 líneas)
- `src/app/features/Projects/ProjectWorkspace.jsx` (408 líneas)
- `src/app/features/Admin/PipelineConfiguratorAdmin.jsx` (394 líneas)
- `src/lib/next-action-engine.js` (371 líneas)
- `src/lib/offline-mode.js` (351 líneas)
- `src/app/views/Dash.jsx` (344 líneas)
- `src/landing/DukeLeadRouter.jsx` (343 líneas)
- `src/lib/lead-storage.js` (343 líneas)
- `src/app/views/ComandoOps.jsx` (327 líneas)
- `src/lib/whatsapp-chat.js` (326 líneas)
- `src/app/App.css` (321 líneas)
- `src/app/features/Admin/WhatsAppOnboardingAdmin.jsx` (316 líneas)
- `src/clients/clinica-dental/config.js` (311 líneas)
- `src/lib/push-native.js` (302 líneas)
- `src/dental-demo/clinical-readiness.css` (301 líneas)
- `src/app/features/MetaPanel/DocsStratos.jsx` (293 líneas)
- `src/dental-demo/ClinicalReadiness.jsx` (290 líneas)
- `src/landing/LandingMarketing.css` (288 líneas)
- `src/landing/ManualNSG.jsx` (288 líneas)
- `src/lib/lead-save.js` (288 líneas)
- `src/app/features/Admin/PlatformAdminConsole.jsx` (285 líneas)
- `src/landing/ManualGasil.jsx` (285 líneas)
- `src/app/views/ZoomControl/Graficas.jsx` (284 líneas)
- `src/lib/native.js` (282 líneas)
- `src/index.css` (278 líneas)
- `src/clients/nsg/config.js` (270 líneas)
- `src/app/features/Admin/PlatformCompanyCRM.jsx` (258 líneas)
- `src/app/data/chat.js` (249 líneas)
- `src/landing/ManualLegacy.jsx` (246 líneas)
- `src/app/views/Nomina.jsx` (238 líneas)
- `src/landing/ManualBrasa.jsx` (235 líneas)
- `src/lib/manual-stratos-doc.js` (232 líneas)
- `src/app/features/Projects/ProjectWeekPlanner.jsx` (225 líneas)
- `src/app/views/ProductividadTab.jsx` (225 líneas)
- `src/app/features/Admin/PlatformAdminConsole.css` (224 líneas)
- `src/landing/ManualMuebleria.jsx` (224 líneas)
- `src/lib/organize-notes.js` (220 líneas)
- `src/app/constants/intelFeatures.js` (211 líneas)
- `src/app/views/CRM/zoom-metrics.js` (210 líneas)
- `src/landing/Functionalities.css` (203 líneas)
- `src/hooks/useZoomAgendados.js` (202 líneas)
- `src/lib/docx.js` (201 líneas)
- `src/clients/vega/config.js` (196 líneas)
- `src/lib/whatsapp-signup.js` (196 líneas)
- `src/lib/lead-backup.js` (192 líneas)
- `src/lib/speech-native.js` (189 líneas)
- `src/app/components/Chat.jsx` (182 líneas)
- `src/app/views/CRM/CallActionButton.jsx` (182 líneas)
- `src/clients/muebleria/config.js` (182 líneas)
- `src/landing/ManualCRM.css` (182 líneas)
- `src/app/views/MiDrive.jsx` (179 líneas)
- `src/lib/recordatorios-locales.js` (179 líneas)
- `src/hooks/useWhatsAppInbox.js` (178 líneas)
- `src/app/views/CRM/RequiresHumanButton.jsx` (177 líneas)
- `src/lib/informe-doc.js` (175 líneas)
- `src/app/views/LandingPages/PortfolioDocument.css` (174 líneas)
- `src/app/features/Projects/projects.css` (169 líneas)
- `src/app/components/EstadoAvisos.jsx` (162 líneas)
- `src/app/features/Admin/PlatformUsersAdmin.jsx` (158 líneas)
- `src/app/features/Admin/CompanyOnboarding.jsx` (157 líneas)
- `src/components/UpdatePill.jsx` (157 líneas)
- `src/app/features/Admin/CatalogConfiguratorAdmin.jsx` (155 líneas)
- `src/app/views/MiDia.jsx` (155 líneas)
- `src/app/features/Admin/CajaPermissionsAdmin.jsx` (154 líneas)
- `src/app/components/DynamicIsland.jsx` (153 líneas)
- `src/app/views/CRM/LeadChatHistory.jsx` (152 líneas)
- `src/app/constants/pipeline.js` (151 líneas)
- `src/app/views/CRM/LeadDocuments.jsx` (149 líneas)
- `src/app/views/ISpaceBoard.jsx` (148 líneas)
- `src/app/views/CRM/ScheduledCallBadge.jsx` (144 líneas)
- `src/clients/brasa-y-piedra/config.js` (140 líneas)
- `src/lib/push-ios.js` (133 líneas)
- `src/app/components/CopilotCapabilities.jsx` (131 líneas)
- `src/app/features/Projects/useWeekDictation.js` (131 líneas)
- `src/landing/ManualCRM.jsx` (126 líneas)
- `src/lib/iagents-actions.js` (126 líneas)
- `src/app/features/Projects/workspace.js` (124 líneas)
- `src/mobile-perf.css` (121 líneas)
- `src/app/data/rivieraProperties.js` (119 líneas)
- `src/app/views/IACRMPlanes.jsx` (119 líneas)
- `src/landing/HeroFlowBackdrop.jsx` (119 líneas)
- `src/app/views/ZoomControl/constants.js` (116 líneas)
- `src/app/components/CopilotMark.jsx` (115 líneas)
- `src/landing/LandingMarketing.jsx` (115 líneas)
- `src/clients/demo/config.js` (113 líneas)
- `src/app/features/Admin/PlatformCompanyCRM.css` (111 líneas)
- `src/landing/marketing-content.js` (108 líneas)
- `src/lib/rails-config.js` (107 líneas)
- `src/app/views/CRM/command-metrics.js` (106 líneas)
- `src/lib/whatsapp-admin.js` (105 líneas)
- `src/lib/chunk-recovery.js` (103 líneas)
- `src/clients/grupo28/config.js` (100 líneas)
- `src/app/features/Admin/CompanySetupAdmin.jsx` (99 líneas)
- `src/landing/LoginScreenNative.jsx` (99 líneas)
- `src/app/constants/areas.js` (97 líneas)
- `src/app/views/CRM/date-range.js` (97 líneas)
- `src/app/views/LandingPages/PublicLanding.jsx` (93 líneas)
- `src/app/views/LandingPages/PortfolioDocument.jsx` (92 líneas)
- `src/landing/ModuleShowcase.jsx` (91 líneas)
- `src/clients/tgenius/config.js` (90 líneas)
- `src/landing/FeatureMotion.jsx` (90 líneas)
- `src/app/features/Admin/RailsSettings.css` (86 líneas)
- `src/guest/backend.js` (86 líneas)
- `src/app/views/CRM/LeadPropertyPicker.jsx` (85 líneas)
- `src/lib/backup.js` (85 líneas)
- `src/contexts/ClientOrgGuard.jsx` (83 líneas)
- `src/clients/i-space/config.js` (82 líneas)
- `src/lib/avisos-nativos.js` (79 líneas)
- `src/lib/transcribir.js` (78 líneas)
- `src/hooks/useTeam.js` (74 líneas)
- `src/app/components/CopilotReminderSettings.jsx` (72 líneas)
- `src/lib/ringer.js` (72 líneas)
- `src/lib/agenda.js` (71 líneas)
- `src/app/views/LandingPages/CreateWorkspace.jsx` (70 líneas)
- `src/contexts/ClientContext.jsx` (70 líneas)
- `src/lib/supabase.js` (70 líneas)
- `src/hooks/useChatScroll.js` (69 líneas)
- `src/app/views/CompanyDrive.jsx` (68 líneas)
- `src/contexts/TenantConfigGate.jsx` (68 líneas)
- `src/app/components/MobileHeaderMenu.jsx` (66 líneas)
- `src/landing/ModuleShowcase.css` (66 líneas)
- `src/landing/Functionalities.jsx` (65 líneas)
- `src/app/views/CRM/command-report.js` (63 líneas)
- `src/dental-demo/DentalDemo.jsx` (63 líneas)
- `src/lib/telefono.js` (61 líneas)
