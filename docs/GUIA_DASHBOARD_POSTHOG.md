# Guía Operativa: PostHog Cloud US, Separación de Entornos y Dashboard de Impacto

El proyecto activo usa Cloud US y separa los tres entornos con propiedades de evento. El inventario y las comprobaciones pendientes de 2.0.0 están en la [auditoría final](AUDITORIA_POSTHOG_RELEASE_2.0.0.md).

## 1. Arquitectura de separación de entornos (`local`, `preview`, `production`)

La integración de PostHog soporta **dos modalidades operativas sin modificar código**:

1. **Modalidad A — Proyecto único con separación lógica (recomendada para el plan gratuito):**
   - Los tres entornos (`local`, `preview`, `production`) utilizan el mismo `VITE_POSTHOG_KEY` (`phc_...`), pero cada evento incluye obligatoriamente `app_environment` y `app_version` (`2.0.0`).
   - Los dashboards oficiales de producto filtran por `app_environment = production`, mientras que las pruebas en `localhost` o Vercel Preview se inspeccionan filtrando por `app_environment = local` o `app_environment = preview`.
2. **Modalidad B — Proyectos PostHog independientes por entorno:**
   - Se asigna un `VITE_POSTHOG_KEY` distinto en `.env.local` / Vercel Preview (`dev`) y otro en Vercel Production (`main`), manteniendo igualmente `VITE_ANALYTICS_ENVIRONMENT` y `VITE_ANALYTICS_ALLOWED_HOSTS`.

### Reglas de seguridad y comportamiento fail-safe

- **Sin fallback a producción:** Si `VITE_ANALYTICS_ENVIRONMENT` no está definida, tiene un valor distinto de `local | preview | production`, o contradice el `window.location.hostname` actual, **la analítica se desactiva por completo**.
- **Entorno `local`:** Solo permite envíos desde `localhost` o `127.0.0.1` (en cualquier puerto de Vite, tanto `npm run dev` como `npm run preview`). Nunca puede ejecutarse sobre un dominio `.vercel.app` o `.tech`.
- **Entorno `preview`:** Rechaza `localhost`/`127.0.0.1` y los dominios canónicos de producción (`mi-avance-academico.vercel.app`, `trayectoria.codesunlu.tech`). Exige que `VITE_ANALYTICS_ALLOWED_HOSTS` declare explícitamente el host o patrón acotado del proyecto (ej. `mi-avance-academico-*.vercel.app`), rechazando comodines globales como `*` o `*.vercel.app`.
- **Entorno `production`:** Solo permite los dominios productivos autorizados (`mi-avance-academico.vercel.app`, `trayectoria.codesunlu.tech` o los declarados en `VITE_ANALYTICS_ALLOWED_HOSTS`), rechazando siempre `localhost`, `127.0.0.1` y URLs preview efímeras.
- **Tests automatizados (`Vitest` / `MODE === 'test'`):** Siempre bloqueados; nunca inicializan `posthog-js` ni realizan llamadas de red.

---

## 2. Configuración paso a paso por entorno

### 2.1. Configuración en `.env.local` (Desarrollo local con Vite)

Agregá o verificá estas variables en tu archivo `.env.local` (basado en `.env.example`):

```dotenv
VITE_POSTHOG_KEY=phc_tu_project_api_key_publica
VITE_POSTHOG_HOST=https://us.i.posthog.com
VITE_ANALYTICS_ENVIRONMENT=local
VITE_ANALYTICS_ALLOWED_HOSTS=localhost,127.0.0.1
VITE_DEPLOYMENT_BRANCH=dev
```

> **Nota:** Después de editar `.env.local`, reiniciá el servidor de Vite (`npm run dev`) para que tome las nuevas variables `VITE_*`.

### 2.2. Configuración en Vercel (Development, Preview y Production)

En **Vercel Dashboard → Project Settings → Environment Variables**, configurá las variables asignando cada valor a su alcance específico:

| Variable | Alcance **Production** (rama `main`) | Alcance **Preview** (rama `dev` / PRs) | Alcance **Development** (`vercel dev`) |
| :--- | :--- | :--- | :--- |
| `VITE_POSTHOG_KEY` | `phc_...` (proyecto prod o único) | `phc_...` (proyecto dev o único) | `phc_...` |
| `VITE_POSTHOG_HOST` | `https://us.i.posthog.com` | `https://us.i.posthog.com` | `https://us.i.posthog.com` |
| `VITE_ANALYTICS_ENVIRONMENT` | `production` | `preview` | `local` |
| `VITE_ANALYTICS_ALLOWED_HOSTS` | `mi-avance-academico.vercel.app,trayectoria.codesunlu.tech` | `mi-avance-academico-*.vercel.app,simulador-correlativas-*.vercel.app` | `localhost,127.0.0.1` |

- En `local` y `preview`, el servicio también adjunta opcionalmente `deployment_branch` y `deployment_commit` si están definidas `VITE_DEPLOYMENT_BRANCH` / `VITE_VERCEL_GIT_COMMIT_REF` y `VITE_DEPLOYMENT_COMMIT` / `VITE_VERCEL_GIT_COMMIT_SHA`. En `production` esos metadatos de git se omiten automáticamente.

### 2.3. Ajustes obligatorios en Project Settings de PostHog Cloud US

1. **Región y Endpoint:** Confirmar que el proyecto está en **US Cloud** (`https://us.i.posthog.com`).
2. **Privacidad y captura:**
   - **Autocapture:** Desactivado.
   - **Session Replay:** Desactivado.
   - **Heatmaps:** Desactivado.
   - **IP Address Capture:** Activar *"Discard client IP data"* en **Project Settings → Privacy** para no almacenar direcciones IP de los estudiantes.

---

## 3. Filtros en PostHog, separación de Dashboards y eventos históricos

### 3.1. Cómo filtrar eventos de `local` y `preview` en PostHog

Todos los eventos emitidos a partir de esta versión incluyen siempre:

- `app_environment`: `'local' | 'preview' | 'production'`
- `app_version`: `'2.0.0'`

Para evitar que tus pruebas contaminen las métricas reales de los estudiantes cuando usás un **proyecto único de PostHog**:

1. **En los Dashboards de Producción (métricas reales de estudiantes):**
   - Abrí el dashboard en PostHog → clic en **Edit dashboard** o en el filtro global superior (**Add filter**) y aplicá:
     - `Event property: app_environment` **equals (`=`)** `production`
   - Esto excluye simultáneamente todos los eventos `local`, todos los eventos `preview` **y** cualquier evento histórico de prueba previo que no tuviera la propiedad `app_environment`.
2. **Estrategia para eventos históricos de prueba sin `app_environment`:**
   - Los pocos eventos de prueba enviados antes de incorporar esta separación no poseen la propiedad `app_environment` (`is not set`).
   - Al usar el filtro positivo **`app_environment = production`** (en lugar de `app_environment != local`), cualquier evento antiguo donde `app_environment` sea `null` o no esté definido queda **automáticamente excluido** de los paneles oficiales.
   - Si además deseás limpiar personas de prueba antiguas de la base, podés ir a **Persons**, filtrar aquellas vistas solo desde tu navegador de prueba y usar **Delete person & all associated events**.

### 3.2. Separación entre Dashboard de Producción y Dashboard de Desarrollo / QA

Se recomienda mantener dos tableros en PostHog:

- **Dashboard 1 — `Impacto Real Estudiantes (Producción)`:**
  - Filtro global fijo a nivel dashboard: `app_environment = production`.
  - Contiene las 4 vistas operativas (Resumen de Impacto, Retención, Adopción y Fricción).
- **Dashboard 2 — `QA & Validación (Local + Preview)`:**
  - Filtro global a nivel dashboard: `app_environment IN ('local', 'preview')`.
  - Permite verificar que nuevos despliegues en `dev` (Vercel Preview) o pruebas en `localhost` emiten los eventos esperados con `app_version = 2.0.0`, `deployment_branch` y `deployment_commit` antes de hacer merge a `main`.

---

## 4. Validación paso a paso desde el navegador (DevTools Network y Live Events)

Para comprobar que `localhost` o un despliegue `preview` envía eventos correctamente sin contaminar producción:

1. Configurá `.env.local` con `VITE_ANALYTICS_ENVIRONMENT=local` y `VITE_ANALYTICS_ALLOWED_HOSTS=localhost,127.0.0.1`, y ejecutá `npm run dev`.
2. Abrí la aplicación en `http://localhost:5173` y abrí **Chrome DevTools → pestaña Network** (filtrá por `posthog.com` o `e/`).
3. **Antes de aceptar el banner:**
   - Navegá entre rutas: verificá que **no hay ninguna petición** hacia `us.i.posthog.com` ni claves `ph_*` en `Application → Local Storage`.
4. **Aceptá el banner ("Aceptar métricas"):**
   - En la pestaña **Network**, verás la carga diferida del chunk de analítica y la petición `POST` hacia `https://us.i.posthog.com/e/`.
   - En **PostHog Cloud US → Activity → Live Events**, filtrá por `app_environment = local`:
     - Verificá la llegada de `first_visit_recorded` y `$pageview`.
     - Abrí el detalle JSON del evento y confirmá que incluye:
       - `"app_environment": "local"`
       - `"app_version": "2.0.0"`
5. **Probá la revocación:**
   - Andá a `/configuracion` → sección **Privacidad y Analítica de Uso** y desactivá el interruptor.
   - Verificá en `Application → Local Storage` que desaparecieron las claves de persistencia del proyecto y `unlu_analytics_first_seen:v1`, conservándose únicamente `unlu_analytics_consent:v1 = "rejected"`, y que al navegar ya no salen peticiones en **Network**.

---

## 5. Procedimiento de eliminación de datos analíticos asociados a una cuenta

> **Importante:** Eliminar el usuario en Firebase Auth y `/users/{uid}` en Firestore **no** borra automáticamente los eventos históricos en PostHog. Por seguridad, **nunca** se incluyen credenciales administrativas (`phx_...`) en el frontend.

Cuando un estudiante solicite la supresión de sus datos analíticos desde `/contacto` o correo electrónico:
1. Verificar identidad básica (el pedido proviene del correo Google de la cuenta o aporta el UID técnico).
2. Localizar el `uid` en **Firebase Auth Console** (o en el respaldo previo si aún existe) y buscar la **Person** correspondiente en **PostHog US → Persons** por `distinct_id = <uid>`.
3. En la ficha de la persona en PostHog, ejecutar **Delete person & all associated events** (o mediante API privada desde entorno local seguro del administrador usando `DELETE /api/projects/:project_id/persons/:id/?delete_events=true`).
4. Confirmar al solicitante una vez procesada la supresión.

---

## 6. Diseño operativo del Dashboard en PostHog (4 vistas)

> **Regla de lectura:** Aplicar siempre el filtro global `app_environment = production` en el dashboard oficial y nunca sumar usuarios únicos de distintos eventos como si fueran personas diferentes; usar siempre **Unique users (`Count unique persons` / `DAU`)** sobre cada insight o cohorte.

### Vista 1: Resumen de Impacto
| Insight | Tipo | Eventos / Métricas | Filtros / Desgloses |
| :--- | :--- | :--- | :--- |
| **Visitantes únicos y DAU/WAU/MAU** | Trend (Number + Line) | `$pageview` (Unique users) | Filtro `app_environment = production` · Desglose por `auth_state` (`authenticated` vs `anonymous`) |
| **Primeras visitas y antigüedad** | Trend / Pie | `first_visit_recorded` (Unique users) | Filtro `app_environment = production` · Breakdown por `user_tenure` (`new_to_app`, `returning_pre_analytics`, `returning_posthog`) |
| **Cuentas Google vs. anónimos** | Bar / Pie | `$pageview` (Unique users) | Filtro `app_environment = production` · Breakdown por `has_google_account` / `auth_state` *(contrastar total de cuentas con Firebase Auth Console)* |
| **Planes académicos seleccionados** | Bar | `career_plan_selected` (Unique users) | Filtro `app_environment = production` · Breakdown por `plan` y `career` |
| **Procedencia de tráfico y campañas** | Table | `$pageview` (Unique users) | Filtro `app_environment = production` · Breakdown por `utm_source`, `utm_medium`, `utm_campaign`, `referrer_host` |
| **Tiempo hasta primera acción útil** | Trend (Median / P50) | `first_action_completed` (`time_to_first_action_sec` median) | Filtro `app_environment = production` · Breakdown por `action_name` |

### Vista 2: Retención y Recurrencia
| Insight | Tipo | Configuración |
| :--- | :--- | :--- |
| **Retención 7 y 30 días (general)** | Retention | Filtro `app_environment = production` · Cohorte inicial: `$pageview` · Retorno: `$pageview` · Intervalo: Week / Day (7d y 30d) |
| **Retención de quienes usan SAWeb** | Retention | Filtro `app_environment = production` · Cohorte inicial: `saweb_import_completed` · Retorno: `$pageview` |
| **Retención de quienes usan Mi Agenda** | Retention | Filtro `app_environment = production` · Cohorte inicial: `agenda_action_completed` · Retorno: `agenda_action_completed` o `$pageview` |
| **Embudo Primera Visita → Onboarding → Acción útil** | Funnel | Filtro `app_environment = production` · Paso 1: `first_visit_recorded` → Paso 2: `onboarding_started` → Paso 3: `onboarding_completed` → Paso 4: `first_action_completed` |

### Vista 3: Adopción de Funcionalidades
| Insight | Tipo | Eventos / Propiedades |
| :--- | :--- | :--- |
| **Uso efectivo por módulo** | Bar (Unique users) | Filtro `app_environment = production` · `saweb_import_completed`, `agenda_action_completed`, `simulator_completed`, `stats_viewed`, `equivalencias_checked`, `plan_transition_evaluated`, `pdf_exported`, `cloud_sync_result` (`result = synced`) |
| **Tiempo activo estimado por pantalla** | Bar (Median / Average) | Filtro `app_environment = production` · `feature_active_time` → propiedad `active_seconds` · Breakdown por `feature` *(interpretar como tiempo activo estimado descontando >30 s de inactividad)* |
| **Embudo SAWeb → Simulador** | Funnel | Filtro `app_environment = production` · Paso 1: `saweb_import_completed` → Paso 2: `simulator_progressed` → Paso 3: `simulator_completed` |
| **Exportaciones PDF por tipo** | Pie / Bar | Filtro `app_environment = production` · `pdf_exported` (Unique users & Total) · Breakdown por `pdf_type` (`planilla_progreso` vs `simulacion`) |
| **Instalaciones y actualizaciones PWA** | Trend | Filtro `app_environment = production` · `pwa_status_changed` · Breakdown por `state` (`installed`, `update_applied`) |
| **Recorridos entre módulos** | Paths | Filtro `app_environment = production` · Start: `$pageview` (`/` o `/mis-materias`), pasos siguientes por `page_path` |

### Vista 4: Fricción y Errores
| Insight | Tipo | Eventos / Propiedades |
| :--- | :--- | :--- |
| **Tasa de fallo en importación SAWeb** | Funnel / Bar | Filtro `app_environment = production` · `saweb_import_failed` · Breakdown por `error_category` y `origin` |
| **Resultados de Sincronización en la Nube** | Bar | Filtro `app_environment = production` · `cloud_sync_result` · Breakdown por `result` (`synced`, `conflict`, `conflict_resolved`, `error`) |
| **Errores técnicos reportados** | Table | Filtro `app_environment = production` · `app_error_reported` · Breakdown por `code`, `route`, `scope` |
| **Abandono en Onboarding** | Funnel | Filtro `app_environment = production` · `onboarding_started` → `onboarding_completed` (ver drop-off entre pasos) |
