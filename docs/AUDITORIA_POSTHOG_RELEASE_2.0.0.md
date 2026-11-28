# Auditoría final de PostHog para la Release 2.0.0

28 de noviembre de 2026 · Rama `dev` · `posthog-js` 1.454.1

## A. Resumen ejecutivo

La integración de analítica sobre **PostHog Cloud US** espera la resolución de Firebase Auth antes de inicializar el SDK (`PH-02`), conserva las vistas consentidas mientras se carga el módulo diferido, reconcilia la identidad persistida y valida su coherencia en la salida (`handlePostHogBeforeSend`). La sanitización centralizada (`PH-05`, `PH-15`) cubre URL, rutas, referencias y datos de navegación previos, iniciales, de sesión y de Web Vitals. Se retiraron los mensajes libres de los errores de aplicación y se acotó la medición de tiempo activo al período con consentimiento vigente. La identificación conserva el UID pseudónimo de Firebase.

Tras la primera fase de auditoría (77 eventos de 11 tipos y 8 pruebas manuales de consentimiento), se ejecutó una segunda ronda de validación manual contrastando la aplicación con **PostHog Cloud US**, donde se comprobaron satisfactoriamente:

- Restauración de sesión autenticada y consistencia de identidad (`distinct_id`, `$user_id`, `$is_identified: true`, `auth_state: 'authenticated'`) en la primera vista (`PH-02`).
- Recepción de las cuatro métricas Core Web Vitals (`LCP`, `FCP`, `INP`, `CLS`).
- Sanitización de URL con correo, DNI, token y fragmento ficticios, incluyendo propiedades anidadas almacenadas en PostHog (`PH-05`).
- Revocación y reactivación del consentimiento, exclusión del tiempo activo correspondiente al período sin consentimiento y reidentificación de cuenta tras reactivar.
- Importación SAWeb exitosa desde Mis Materias (`saweb_import_completed`) y fallida desde Estadísticas (`saweb_import_failed` con `error_category: 'empty_pdf_text'` y `origin: 'estadisticas'`).
- Registro de `first_action_completed`, `simulator_progressed`, `simulator_completed` y exportaciones PDF (`planilla_progreso` y `simulacion`).
- Inicio, avance, finalización y omisión de guías interactivas (`tutorial_interaction`).
- Eliminación de cuenta mediante `auth_session_changed` (`action: 'account_deleted'`) y rotación a una nueva identidad anónima sin conservar el UID anterior en eventos posteriores.

A partir de esa segunda ronda se investigaron y resolvieron los hallazgos residuales **PH-11 a PH-15**:

1. **PH-11 y PH-12 (Guías interactivas):** Se diferenció la omisión del recorrido actual (`action: 'skip'`) del rechazo permanente de guías automáticas (`action: 'dismiss_permanently'`), se incorporó `tutorial_id` estable en todas las emisiones de `tutorial_interaction`, y se blindó `InteractiveTourOverlay` con control sincrónico (`isOpenRef`) para impedir reinicios duplicados tras `location.state.startTour` o cierres repetidos.
2. **PH-13 (Proyección de año de egreso en `simulator_completed`):** Se corrigió el cálculo de `anio_proyeccion` en `useSimuladorEstado.jsx`, que sumaba `Math.ceil(semestreActualPlan / 2)` sobre un `anioActual` que ya había avanzado cuatrimestre a cuatrimestre hasta el año final de egreso (`2031 + 8 = 2039`), alineándolo con `Number(anioActual)` (`2031`) que muestran `SimulacionFinalizadaModal` y `CarreraFinalizada`, y normalizando los tipos `anio` (`number`) y `cuatri` (`'1' | '2'`).
3. **PH-14 (Atribución de rutas en `$web_vitals`):** Se confirmó que la diferencia entre `$current_url` y `$pathname` en eventos `$web_vitals` responde al ciclo de vida nativo del buffer de `webVitalsAutocapture` en `posthog-js@1.454.1` (que captura `$current_url` al registrarse la métrica en `Vp()` pero difiere el envío hasta 5 s en `Up()`, momento en que `capture()` toma `$pathname` de la ruta SPA activa en `window.location.pathname`). No constituye un defecto del sanitizador y no se fuerza su sobreescritura artificial; se documenta la regla para futuros insights de rendimiento.
4. **PH-15 (Validación complementaria de sanitización):** Se verificó que no existen rutas alternativas de transmisión fuera de `before_send`, se amplió la suite automatizada para cubrir las cuatro métricas anidadas de Web Vitals y referrers externos con credenciales/consultas/DNI, y se incluye en la Sección G el procedimiento reproducible para verificar en DevTools Network el payload saliente con un referrer externo sintético.

Se verificaron las definiciones guardadas de los cinco dashboards de la release y sus 23 insights en PostHog. Todos continúan siendo 100 % compatibles con el contrato consolidado.

## B. Hallazgos

| ID | Severidad | Evidencia y causa raíz | Código | Solución y estado |
| --- | --- | --- | --- | --- |
| PH-02 | Alta | En la recarga auditada inicial, `$pageview` tenía un UID, `$is_identified: true` y `auth_state: anonymous`. Pasos independientes de inicialización permitían que React pidiera la vista antes del primer callback de Firebase (`user = null`, `loading = true`), mientras el SDK hidrataba el UID desde su persistencia local. | `AuthContext.jsx`, `usePageTracking.js`, `analyticsService.js` | Se esperan los resultados de Firebase (`currentAuthUid !== undefined`) y se conserva la navegación en cola. La identidad se reconcilia antes de capturar y `before_send` descarta eventos cuya identidad diverja de Firebase. **Corregido y validado manualmente en PostHog Cloud US.** |
| PH-05 | Alta | El SDK obtiene datos del navegador y de su persistencia a través de vías distintas (`$current_url`, `$initial_*`, `$session_entry_*`, `$prev_pageview_pathname`, Web Vitals). Un filtro parcial podía dejar rutas arbitrarias o variantes como `$session_entry_ph_keyword`. | `analyticsAttribution.js`, `analyticsService.js` | Catálogo de rutas públicas (`getRouteSeo` o `/404`), referrer reducido a `${origin}/`, validación sintáctica de UTMs y filtro de salida en `before_send` para todas las variantes. **Corregido y validado manualmente con URL sintética en PostHog Cloud US.** |
| PH-06 | Baja | El SDK calcula navegador, SO, dispositivo y filtrado de bots antes de `before_send` con el User Agent del navegador, e incluye luego `$raw_user_agent`, `$timezone` y `$timezone_offset`. | `analyticsService.js`, SDK en `node_modules/posthog-js` | Conservación en cliente durante la release para no afectar detección de bots. Pendiente aprobar su inclusión en la transformación externa `Filter Properties` de PostHog Cloud. |
| PH-07 | Media | La marca local `unlu_analytics_first_seen:v1` se elimina al revocar para no mantener persistencia encubierta, por lo que dos ciclos de alta generan legítimamente dos eventos `first_visit_recorded`. Además, revocar limpiaba la marca persistida pero dejaba `firstValueEmittedInSession` en memoria. | `analyticsService.js`, `storageRepository.js` | Se documentó la unidad de medición por ciclo de consentimiento y se reinicia `firstValueEmittedInSession = false` en `stopAnalytics()`. **Corregido y validado manualmente en PostHog Cloud US.** |
| PH-09 | Media | Los fallos SAWeb inferían `origin` a partir del callback `resolvePlanMaterias`, reportando `estadisticas` como `mis_materias`. | `ImportarSawebModal.jsx`, `OnboardingGate.jsx`, `Estadisticas.jsx` | Prop explícita `origin` (`"mis_materias" \| "estadisticas" \| "onboarding"`) en `ImportarSawebModal`. **Corregido y validado manualmente en PostHog Cloud US.** |
| Privacidad de errores | Alta | `logService.js` tenía acceso al texto del error y el wrapper podía enviar un resumen libre o aceptar cualquier cadena como código. | `logService.js`, `analyticsService.js` | El emisor pasa exclusivamente `code` (validado contra `ANALYTICS_ERROR_CODES` o `'unknown'`) y `fatal`. **Corregido y probado.** |
| Tiempo activo y opt-in | Alta | El contador de tiempo activo arrancaba al montar la ruta antes de aceptar el consentimiento. | `usePageTracking.js`, `usePageTracking.test.jsx` | El temporizador se crea solo cuando el consentimiento es `'accepted'` y se destruye sin flush al revocar. **Corregido y validado manualmente en PostHog Cloud US.** |
| Región de ingesta | Media | El proyecto y el entorno local apuntan a Cloud US (`https://us.i.posthog.com`), pero la plantilla y el fallback apuntaban a EU. | `.env.example`, `analyticsService.js`, `GUIA_DASHBOARD_POSTHOG.md` | Valores técnicos alineados con Cloud US. La actualización de textos públicos (`/legal`) corresponde a la Etapa 4. **Corregido.** |
| **PH-11** | **Media** | En la validación manual, «Omitir ×» y «No volver a mostrar» emitían el mismo `action: 'skip'`. Además, al abrir una guía vía `location.state.startTour` con versión aún no vista, la limpieza de `location.state` re-disparaba el efecto de auto-inicio a los 450 ms, y la cola por lotes de 3 s del SDK (`flush_interval_ms: 3000`) causaba demora visual en Live Events. | `InteractiveTourOverlay.jsx`, `analyticsService.js` | `handleDisableAuto` emite `action: 'dismiss_permanently'` y persiste `autoDisabled: true, pillHidden: true`; «Omitir ×» y `Escape` emiten `action: 'skip'` marcando solo la versión de esa guía como vista. `isOpenRef` impide reinicios o cierres duplicados. **Corregido y cubierto por tests; pendiente verificación manual puntual.** |
| **PH-12** | **Baja** | `tutorial_interaction` carecía de un identificador estable de la guía independiente del título o índice del paso. | `InteractiveTourOverlay.jsx`, `analyticsService.js` | Se incorporó `tutorial_id` (`'mis_materias' \| 'mi_agenda' \| 'simulador' \| 'equivalencias' \| 'cambio_plan'`, proveniente de `tour.id` en `TUTORIAL_TOURS`) en todas las variantes de `tutorial_interaction`, conservando `action`, `step_index` y `step_title`. **Corregido y cubierto por tests.** |
| **PH-13** | **Media** | En una simulación real del Plan 17.14 con 5 cuatrimestres importados y 10 avanzados (desde `2°C 2026` hasta finalizar en `1°C 2031`), `simulator_completed` reportó `semesters_total: 15` y `projected_year: 2039`. **Causa raíz:** `semesters_total: 15` es legítimo (5 cuatrimestres reconstruidos del historial + 10 simulados = 15 cuatrimestres totales de trayectoria), pero la línea 516 de `useSimuladorEstado.jsx` calculaba `Number(anioActual) + Math.ceil(semestreActualPlan / 2)`, sumando 8 años sobre un `anioActual` que ya había avanzado paso a paso hasta `2031` (`2031 + 8 = 2039`), contradiciendo a `SimulacionFinalizadaModal` y `CarreraFinalizada` que muestran `anioActual` (`2031`). | `useSimuladorEstado.jsx`, `analyticsService.js` | Se corrigió `anioEgreso = Number(anioActual)` (`2031`), se pasó `isTransition: Boolean(transitionAppliedInfo)` y se normalizaron `anio: Number(anio)` y `cuatri: String(cuatri)` en `importarHistorialReconstruido` y `trackAvanceSemestre`. **Corregido y cubierto por tests; pendiente verificación manual puntual.** |
| **PH-14** | **Media** | En eventos `$web_vitals` recibidos en Cloud US se observaron pares como `$current_url: "http://localhost:5173/"` con `$pathname: "/simulador"`. **Causa raíz:** Comportamiento nativo de `webVitalsAutocapture` en `posthog-js@1.454.1` dentro de una SPA. Al dispararse una métrica (`Vp()`), el SDK guarda en su buffer `this.Rt.url` la URL donde ocurrió la medición y programa un flush diferido de hasta `5000 ms` (`Up()`). Si el estudiante navega en React Router antes del flush, `Up()` invoca `capture('$web_vitals', { $current_url: this.Rt.url, ... })`, sobrescribiendo `$current_url` con la URL original de la métrica pero dejando que `capture()` complete `$pathname` con el `window.location.pathname` actual en el instante del flush. Además, en el estándar Web Vitals del navegador (sin Soft Navigations API experimental), `FCP` y `LCP` miden la carga inicial del documento HTML, mientras que `INP` y `CLS` se acumulan durante la vida de la página. | Comportamiento nativo de `posthog-js@1.454.1` | No es un defecto de nuestra sanitización; no se fuerza la igualdad entre `$current_url` y `$pathname` porque representan el origen de la métrica vs. la ruta activa al momento del flush. Se documenta la estrategia para futuros insights de Web Vitals (agrupar por `$current_url` o `$web_vitals_<METRIC>_event.$current_url`, nunca por `$pathname`). **Investigado y documentado.** |
| **PH-15** | **Media** | Validación complementaria de referrers externos con datos sensibles, propiedades anidadas de las 4 métricas Web Vitals y verificación de ausencia de vías de envío fuera de `before_send`. | `analyticsService.js`, `analyticsAttribution.js`, `analyticsService.test.js` | Se confirmó en el código de `posthog-js@1.454.1` que toda captura (incluyendo `sendBeacon` en `webVitalsAutocapture.Up(true)`) atraviesa `before_send`. Se ampliaron las pruebas unitarias a las 4 métricas Web Vitals (`LCP`, `FCP`, `INP`, `CLS`) con `navigationURL`, `$current_url`, `attribution` y `entries`, y se documenta en la Sección G el procedimiento reproducible para verificar el payload de red con un referrer externo sintético. **Verificado en código y tests; prueba manual de referrer externo detallada en G.** |

### Orden de inicialización de PH-02

El hook de rutas llama a `trackPageView` desde un efecto de React. El efecto que suscribe `onAuthStateChanged` puede ejecutarse antes o después de ese efecto, y Firebase publica su primer resultado de forma asíncrona. El orden de los efectos por sí solo es insuficiente. El SDK y Firebase también restauran estados desde almacenes independientes. El valor `undefined` en `currentAuthUid` distingue la resolución pendiente de la sesión anónima confirmada (`null`). Se conserva la primera navegación elegible en una cola de memoria acotada, que se vacía cuando Firebase resuelve y se descarta al revocar. Si Firebase sigue pendiente, la captura sigue en espera. [Firebase Auth y su observador](https://firebase.google.com/docs/auth/web/manage-users).

## C. Inventario de eventos

**Consentimiento para las 28 filas.** Opt-in vigente (`unlu_analytics_consent:v1 === 'accepted'`), host y entorno habilitados (`local`, `preview` o `production`), y Firebase Auth resuelto (`currentAuthUid !== undefined`). La columna **Sesión** indica el requisito de autenticación (`Ambas` permite sesión anónima o autenticada).En la columna **Prueba y evidencia manual**:
- **Validado en Cloud US (Ronda 1 / Ronda 2):** Evento y propiedades verificados en PostHog Cloud US durante las pruebas manuales externas.
- **Validado parcialmente (pendiente re-test puntual):** Evento observado en Cloud US, con ajuste de propiedades en este lote (`tutorial_interaction` por `PH-11`/`PH-12` y `simulator_completed` por `PH-13`).
- **Pendiente en Cloud:** Cubierto por pruebas automatizadas locales, aún no disparado en las sesiones manuales de prueba.

Propiedades comunes a todos los eventos: `app_environment` (`'local' | 'preview' | 'production'`), `app_version` (`'2.0.0'`), `auth_state` (`'anonymous' | 'authenticated'`) y `user_tenure` (`'new_to_app' | 'returning_pre_analytics' | 'returning_posthog' | 'unknown'`). En `local` y `preview` pueden aparecer `deployment_branch` y `deployment_commit`.

| Evento | Emisión y ubicación | Propiedades específicas | Sesión | Prueba y evidencia manual | Repetición y privacidad |
| --- | --- | --- | --- | --- | --- |
| `$pageview` | Vista controlada por React Router, en `usePageTracking.js` → `analyticsService.js`. | `page_path` ruta pública o `/404`, `page_title` y `title` títulos estáticos del catálogo SEO, `app_hostname`, `$current_url`, `$pathname`, atribución opcional. Strings. | Ambas | Directa. **Validado en Cloud US (Rondas 1 y 2, incluyendo recarga autenticada PH-02 y sanitización PH-05).** | Deduplicación por ruta consecutiva en el ciclo de consentimiento. URLs y referencias filtradas. |
| `$identify` | El SDK emite al identificar una sesión antes anónima en `applyIdentityOnClient`. | `distinct_id` y `$user_id` UID. `$anon_distinct_id` ID aleatorio anterior. `$set` y `$set_once` para propiedades técnicas, con `has_google_account: true`, `auth_state` y metadatos. | Autenticada | Directa, con SDK simulado. **Validado en Cloud US (Rondas 1 y 2, incluyendo reidentificación post-reactivación).** | El login enlaza la actividad anónima anterior del mismo ciclo. Se reinicia el dispositivo analítico antes de cambiar entre cuentas. |
| `$set` | El SDK actualiza el perfil por `identify`, por ejemplo al restaurar el mismo UID. | UID en campos técnicos y objetos de perfil restringidos a datos técnicos de entorno, autenticación, atribución y contexto nativo sanitizado. | Autenticada | Directa, con SDK simulado. **Validado en Cloud US (Rondas 1 y 2).** | El SDK deduplica actualizaciones según instancia y propiedades. |
| `$web_vitals` | Extensión nativa del SDK, habilitación por configuración Cloud, con observadores soportados por el navegador. | `$web_vitals_{LCP,CLS,FCP,INP}_value` números. Objetos `_event` acotados a `id`, `name`, `value`, `delta`, `rating`, `navigationType`, `navigationURL`, `$current_url`, `timestamp`, `$session_id`, `$window_id`. | Ambas | Directa para las 4 métricas y sus sub-objetos. **Validado en Cloud US (Ronda 2: LCP, FCP, INP y CLS recibidos).** | Puede agrupar o emitir varias métricas por navegación. Se descarta el buffer de otra sesión o anterior al opt-in. En insights usar `$current_url` (ver PH-14). |
| `first_visit_recorded` | Primera inicialización del ciclo sin marca local, según `resolveFirstSeen` en `analyticsService.js`. | `app_hostname` y atribución opcional. `user_tenure` de primera activación. | Ambas | Directa. **Validado en Cloud US (Rondas 1 y 2).** | Una vez por ciclo de consentimiento persistido en el almacenamiento local. |
| `first_action_completed` | Primera acción útil que se puede registrar, desde los wrappers de onboarding, SAWeb, simulador o agenda. | `action_name` es `onboarding_completed`, `saweb_import_completed`, `simulator_completed` o `agenda_action_completed`. `time_to_first_action_sec` entero en segundos. | Ambas | Directa. **Validado en Cloud US (Ronda 2).** | Una por ciclo de marca local (`firstActionAt`). |
| `feature_active_time` | Flush del contador al cambiar de ruta, ocultar página, salir o desmontar, en `usePageTracking.js` y `analyticsActiveTime.js`. | `route` ruta pública o `/404`, `feature` módulo fijo o `not_found`, `active_seconds` entero de 2 a 1800. | Ambas | Directa e integración del hook. **Validado en Cloud US (Rondas 1 y 2, confirmando exclusión del período sin consentimiento).** | Descuenta inactividad (>30 s) y pestaña oculta. Excluye segundos anteriores al opt-in y descarta intervalos abiertos al revocar. |
| `view_mode_changed` | Efecto de vista en `useProgresoDashboard.js` y controles de `Simulador.jsx`. | `view_group` / `view_value` strings. `tipo_progreso` → `grid\|list`. `diseno_simulador` → `panel\|hud`. `tipo_simulacion` → `planificar\|explorar`. | Ambas | Rechazo de valor inválido probado. **Validado en Cloud US (Ronda 1).** | La vista de progreso también se emite al montar. |
| `pdf_exported` | Planilla emitida o simulación generada en `useSimuladorPDF.jsx`. | `pdf_type` = `planilla_progreso\|simulacion`, `plan`, `include_progress` booleano. | Ambas | Directa y funcional. **Validado en Cloud US (Rondas 1 y 2: ambos `pdf_type` comprobados).** | Una por exportación iniciada. El documento y su contenido quedan fuera del payload. |
| `stats_viewed` | Primer render con plan y materias cargados por montaje en `Estadisticas.jsx`. | `plan`, `has_grades` booleano. | Ambas | Funcional. **Validado en Cloud US (Ronda 1).** | Una por montaje. Solo indica si existen notas en los detalles consultados. |
| `equivalencias_checked` | Par de planes disponible o cambiado en `Equivalencias.jsx`. | `plan_source`, `plan_target`. | Ambas | Funcional. **Validado en Cloud US (Ronda 1).** | Deduplica pares consecutivos en el montaje. |
| `cloud_sync_result` | Subida manual y decisiones de conflicto en `AuthContext.jsx`. | `origin: manual`, `result: synced\|conflict\|conflict_resolved\|error`, `resolution` opcional `use_remote\|keep_local`. Strings. | Autenticada | Directa y funcional. **Validado en Cloud US (Ronda 1).** | Solo resultado discreto, sin contenido académico ni error original. |
| `auth_session_changed` | Login explícito, logout y eliminación completa en `AuthContext.jsx`. | `action: login\|logout\|account_deleted`. | Login autenticado. Logout y eliminación bajo ID anónimo nuevo. | Directa y flujos funcionales de Auth. **Validado en Cloud US (Rondas 1 y 2, incluyendo `account_deleted` y rotación a nuevo ID anónimo).** | El observer de restauración no emite esta acción. Al eliminar cuenta o cerrar sesión, los eventos posteriores salen con `distinct_id` anónimo nuevo. |
| `subject_progress_updated` | Cambiar un estado, aplicar un lote o marcar una recursada en `useProgresoMaterias.jsx`. | `plan`, `action_type: manual_toggle\|bulk_toggle\|retake_marked`, `state_bucket` opcional del estado de materia (`Disponible`, `Bloqueado`, `Cursando`, `Regular`, `Aprobado`, `Promocionado`, `Libre`). | Ambas | Directa para manual y recursada. Pendiente en Cloud. | Un lote emite un único evento `bulk_toggle`. Código, nombre y calificación de materia quedan fuera. |
| `simulator_progressed` | Avance efectivo de cuatrimestre en `useSimuladorEstado.jsx`. | `plan` string, `anio` entero numérico (ej. `2026`), `cuatri` string `'1'\|'2'`. | Ambas | Directa y funcional. **Validado en Cloud US (Ronda 2).** | Tipos `anio` (`number`) y `cuatri` (`string`) normalizados en `trackAvanceSemestre` e `importarHistorialReconstruido`. |
| `simulator_completed` | El plan simulado se completa en `useSimuladorEstado.jsx`. | `plan` string, `semesters_total` entero (cuatrimestres totales de la trayectoria: importados + simulados), `projected_year` entero numérico igual a `Number(anioActual)` del último cuatrimestre cursado, `is_transition` booleano. | Ambas | Directa y funcional (incluyendo regresión PH-13). **Validado parcialmente en Cloud US (Ronda 2; pendiente re-test puntual de `projected_year` tras corrección PH-13).** | Corregido en PH-13 para no sumar `Math.ceil(semestreActualPlan / 2)` sobre un `anioActual` ya incrementado. |
| `simulator_stagnation_alert` | Simulación completada que supera el 150 % de los diez semestres teóricos, en `useSimuladorEstado.jsx`. | `plan`, `semesters_projected` entero superior a 15 en el emisor actual. | Ambas | Flujo funcional con fachada simulada. Pendiente en Cloud. | Solo se emite cuando `semestres_totales > 15`. |
| `tutorial_interaction` | Inicio, paso, finalización, omisión temporal o desactivación permanente de una guía en `InteractiveTourOverlay.jsx`. | `tutorial_id` string estable del catálogo (`mis_materias`, `mi_agenda`, `simulador`, `equivalencias`, `cambio_plan`), `action: start\|step_view\|complete\|skip\|dismiss_permanently`, `step_index` entero desde cero y `step_title` texto del catálogo de guías. | Ambas | Directa y de componente (`InteractiveTourOverlay.test.jsx`, `analyticsService.test.js`). **Validado parcialmente en Cloud US (Ronda 2; pendiente re-test puntual de `dismiss_permanently` y `tutorial_id` tras PH-11/PH-12).** | `isOpenRef` evita inicios o cierres duplicados. «Omitir ×» emite `skip`; «No volver a mostrar» emite `dismiss_permanently`. |
| `app_error_reported` | Advertencia o error explícito dentro del límite de `logService.js`. | `code` del catálogo técnico `ANALYTICS_ERROR_CODES` o `unknown`, `fatal` booleano según nivel, `route` y `scope` (`app\|page`) opcionales. | Ambas | Directa y funcional. Pendiente en Cloud. | Sin mensaje, resumen libre, stack ni error serializado. |
| `theme_changed` | Botón de tema en `ThemeSwitcher.jsx`. | `tema: light\|dark`. | Ambas | Indirecta. Pendiente en Cloud. | Repetible por interacción. Preferencia visual. |
| `career_plan_selected` | Selección en onboarding, configuración o modal de plan en `OnboardingGate.jsx`, `SettingsPage.jsx` y `PlanSelectionModal.jsx`. | `plan`, `origin: welcome_modal\|saweb_import_onboarding\|settings\|settings_career`, `career` string del catálogo opcional. | Ambas | Flujos de onboarding con fachada simulada. Pendiente en Cloud. | Identifica oferta académica elegida. |
| `onboarding_started` | Apertura automática del onboarding inicial para navegador elegible en `OnboardingGate.jsx`. | `version` entero (`1` en esta release). | Ambas | Flujo funcional. Pendiente en Cloud. | Deduplicado por montaje con `startedTrackedRef`. |
| `onboarding_completed` | Onboarding manual o con PDF aplicado, en `OnboardingGate.jsx`. | `plan`, `method: manual\|saweb_pdf`, `marked_count` entero, `career` opcional del catálogo. | Ambas | Flujos funcionales con fachada simulada. Pendiente en Cloud. | Solo conteo agregado. |
| `saweb_import_completed` | Aplicación al progreso de una importación verificada en Mis Materias, Estadísticas u onboarding. | `plan`, `detected_plan` opcional, `origin: mis_materias\|estadisticas\|onboarding`, `imported_count` entero, `has_analitico` y `has_cursadas` booleanos. | Ambas | Directa y funcional. **Validado en Cloud US (Ronda 2 desde Mis Materias).** | Incluye cantidad y tipo de insumo, sin contenido del PDF. |
| `saweb_import_failed` | PDF ilegible, texto vacío, verificación fallida o sin coincidencias en `ImportarSawebModal.jsx`. | `origin: mis_materias\|estadisticas\|onboarding`, `error_category: pdf_read_error\|empty_pdf_text\|verification_error\|no_subjects_matched`. | Ambas | Directa y de componente. **Validado en Cloud US (Ronda 2 desde Estadísticas con `empty_pdf_text`).** | Categoría fija, sin nombre de archivo, texto ni objeto de error. |
| `agenda_action_completed` | Alta/baja de evaluación, alta de bloque o nuevo registro de bitácora en `useCursada.js`. | `action: create_eval\|delete_eval\|create_block\|log_entry`, `plan`. | Ambas | Funcional. Pendiente en Cloud. | Excluye títulos, fechas, materias y contenido. |
| `plan_transition_evaluated` | Apertura del simulador desde el resultado de Cambio de Plan en `TransicionPlan.jsx`. | `plan_source`, `plan_target`, `action: open_simulator`. | Ambas | Funcional. Pendiente en Cloud. | Cuenta aperturas iniciadas hacia el simulador de transición. |
| `pwa_status_changed` | `appinstalled` o aplicación de actualización en `usePwaInstall.js` y `PwaUpdatePrompt.jsx`. | `state: installed\|update_applied`. | Ambas | Funcional. Pendiente en Cloud. | Sin identificadores adicionales. |

### Contrato actualizado de `tutorial_interaction` (PH-11 y PH-12)

| Propiedad | Tipo | Valores permitidos / Fuente | Descripción |
| --- | --- | --- | --- |
| `tutorial_id` | `string` | `'mis_materias' \| 'mi_agenda' \| 'simulador' \| 'equivalencias' \| 'cambio_plan'` | Identificador estable del recorrido en `TUTORIAL_TOURS` (`src/config/tutorialTours.js`), independiente del título o texto de los pasos. |
| `action` | `string` | `'start' \| 'step_view' \| 'complete' \| 'skip' \| 'dismiss_permanently'` | `start`: apertura del tour; `step_view`: avance al paso siguiente; `complete`: clic en Finalizar / `ArrowRight` en el último paso; `skip`: clic en «Omitir ×» o tecla `Escape` (marca solo la versión actual de esa guía como vista); `dismiss_permanently`: clic en «No volver a mostrar» (activa `autoDisabled: true` y `pillHidden: true` globalmente). |
| `step_index` | `number` | Entero $\ge 0$ | Índice base cero del paso activo al momento de la acción. |
| `step_title` | `string` | Título estático del paso en `TUTORIAL_TOURS` | Etiqueta editorial legible del paso. |

### Semántica de proyección del Simulador (`PH-13`) e interpretación en PostHog

- `semesters_total` (`semestreActualPlan = historialSemestres.length + 1`): Representa la **cantidad total de cuatrimestres de la trayectoria simulada** para completar el plan de estudios.
  - Cuando el estudiante inicia una simulación desde cero (sin importar progreso), equivale a la cantidad de cuatrimestres avanzados en el simulador.
  - Cuando el estudiante **importa su progreso real** desde Mis Materias (`reconstruirHistorial`), `historialSemestres` se inicializa con los $N$ cuatrimestres históricos reconstruidos (incluyendo cuatrimestres intermedios vacíos si hubo pausas hasta el cuatrimestre actual). Al avanzar $M$ cuatrimestres adicionales hasta graduarse, se emiten $M$ eventos `simulator_progressed` y el evento final `simulator_completed` reporta `semesters_total = N + M` (por ejemplo, $5$ importados $+ 10$ simulados $= 15$ cuatrimestres totales) y `projected_year = Number(anioActual)` (el año calendario exacto del último cuatrimestre cursado, ej. `2031`).

### Comportamiento de Web Vitals en SPA y estrategia para insights (`PH-14`)

1. **Mecanismo nativo del SDK (`posthog-js@1.454.1`):**
   - La extensión `webVitalsAutocapture` registra los callbacks de `web-vitals` (`onLCP`, `onFCP`, `onINP`, `onCLS`) con `reportSoftNavs: false` por defecto.
   - Cuando el navegador informa una métrica en la ruta $A$ (`Vp(metric)`), el SDK toma la URL vigente en ese instante (`s = this.Gp(t.navigationURL)`), la guarda en el buffer `this.Rt.url` y dentro de `$web_vitals_<METRIC>_event.$current_url`, e inicia un temporizador de agrupación de `5000 ms` (`flushToCaptureTimeoutMs`).
   - Si dentro de esos 5 segundos el usuario navega en React Router hacia la ruta $B$ (o si al interactuar en la ruta $B$ se genera una métrica con distinta `navigationKey` que fuerza el vaciado del buffer anterior), `Up()` ejecuta `this._instance.capture('$web_vitals', { $current_url: this.Rt.url, ... })`.
   - En ese llamado, `capture()` construye las propiedades base del evento leyendo el `window.location.pathname` actual (ruta $B$, asignándolo a `$pathname`) y luego superpone `{ $current_url: this.Rt.url }` (que conserva la URL de la ruta $A$ donde se midió el Web Vital).
2. **Ciclo de vida de las métricas en el navegador:**
   - `FCP` y `LCP` son métricas de **carga inicial del documento HTML** (se miden una vez respecto de `navigationStart` en la ruta de entrada a la SPA).
   - `INP` y `CLS` se observan a lo largo de la sesión interactiva y se reportan al producirse interacciones/desplazamientos o al cambiar la visibilidad de la pestaña.
3. **Estrategia recomendada para insights de Web Vitals en PostHog:**
   - Para analizar rendimiento por pantalla en eventos `$web_vitals`, **utilizar siempre `$current_url` (o `$web_vitals_<METRIC>_event.$current_url`) y nunca `$pathname`**, ya que `$current_url` preserva la URL capturada por `Vp()` en el momento de la medición, mientras que `$pathname` refleja la ruta activa hasta 5 segundos después durante el flush diferido `Up()`.
   - Interpretar `FCP` y `LCP` como rendimiento de carga inicial de la aplicación en la ruta de aterrizaje (`landing page`), e `INP`/`CLS` como fluidez de interacción y estabilidad visual de la pantalla activa en `$current_url`.

### Sanitización antes de transmitir vs. filtrado posterior en Cloud (`PH-15`)

| Capa | Responsabilidad y alcance | Propiedades tratadas |
| --- | --- | --- |
| **1. Sanitización en el cliente antes de transmitir (`before_send` en `analyticsService.js`)** | Se ejecuta sincrónicamente en el navegador **antes** de que `posthog-js` encole o envíe el payload HTTP/`sendBeacon` hacia `us.i.posthog.com`. Garantiza que ningún dato personal o académico salga del dispositivo del estudiante. | • Validación de coherencia `auth_state` / `distinct_id` / `$user_id` / `$is_identified`.<br>• Rutas (`$pathname`, `page_path`, `route`, `$prev_pageview_pathname`, `$session_entry_pathname`, `$initial_pathname`) restringidas a rutas públicas indexables o `/404`.<br>• URLs (`$current_url`, `$session_entry_url`, `$initial_current_url`, `navigationURL` y `$current_url` dentro de `$web_vitals_*_event`) sin credenciales, sin hashes y solo con `utm_*` sintácticamente válidos.<br>• Referrers (`$referrer`, `$session_entry_referrer`, `$initial_referrer`, `referrer_url`) reducidos a `${origin}/` o `$direct`.<br>• Eliminación de `FORBIDDEN_PII_KEYS`, `UNNEEDED_ATTRIBUTION_KEYS` (`ph_keyword`, `gclid`, `fbclid`, etc.) y `attribution`/`entries` de Web Vitals. |
| **2. Filtrado e ingesta en PostHog Cloud US (Configuración externa del proyecto)** | Se ejecuta en los servidores de PostHog Cloud US al recibir la petición HTTP. Opera sobre metadatos de transporte de red (como la IP de la conexión TCP/HTTP) que el navegador envía a nivel de protocolo. | • **Discard client IP data:** Descarta el almacenamiento de la dirección IP del cliente.<br>• **GeoIP Transformation:** Calcula país, provincia/región y ciudad en memoria a partir de la IP en tránsito.<br>• **Filter Properties (post-GeoIP):** Elimina latitud, longitud, código postal, radio de precisión y sus variantes anidadas en `$set` y `$set_once`, conservando únicamente país, provincia y ciudad. |

### Compatibilidad con los insights guardados

| Dashboard | Insights | Dependencias verificadas |
| --- | --- | --- |
| Adopción y crecimiento | 5 | `$pageview`, país y provincia de GeoIP y `$referring_domain`. Se conserva el dominio de referencia. [Dashboard](https://us.posthog.com/project/762516/dashboard/2412842) |
| Uso de funcionalidades | 4 | `$pageview.page_path`, `feature_active_time.feature`, `pdf_exported.pdf_type` y `view_mode_changed`. Las rutas fuera del catálogo se agrupan en `/404`. [Dashboard](https://us.posthog.com/project/762516/dashboard/2412843) |
| Engagement y retención | 5 | `$pageview`, sesión nativa, `user_tenure`, `feature` y `active_seconds`. [Dashboard](https://us.posthog.com/project/762516/dashboard/2412844) |
| Experiencia y calidad | 3 | `$device_type`, `$browser` y `app_version` sobre `$pageview`. [Dashboard](https://us.posthog.com/project/762516/dashboard/2412845) |
| Desarrollo y QA | 6 | Totales, visitantes, sesiones, entorno, cuatro tipos de evento y tiempo activo (`local` y `preview`). [Dashboard](https://us.posthog.com/project/762516/dashboard/2412806) |

### PH-07 y significado de primera visita

`first_visit_recorded` marca el inicio observable de un ciclo de medición consentida en el almacenamiento local de un origen.

| `user_tenure` | Significado |
| --- | --- |
| `new_to_app` | Primera inicialización de este ciclo y sin indicadores locales de onboarding, plan activo ni bundle académico no vacío. |
| `returning_pre_analytics` | Primera inicialización del ciclo con algún indicador local de uso anterior a su activación (uso previo a PostHog, uso offline o uso durante un rechazo/revocación). |
| `returning_posthog` | Ya existía marcador local `unlu_analytics_first_seen:v1` cuando se inicializó la fachada. |
| `unknown` | No se pudo determinar si había evidencia local de uso en la primera inicialización. |

## D. Cambios implementados

- **Coherencia Auth y ciclo de consentimiento (`PH-02`, `PH-07`):** La fachada diferencia Auth pendiente (`undefined`), sesión anónima (`null`) y cuenta resuelta (`string`). Comprueba UID, ID del SDK y estado nativo antes de enviar. Revocación limpia `ph_*`, `unlu_analytics_first_seen:v1`, `unlu_traffic_attribution:v1` y reinicia `firstValueEmittedInSession = false`.
- **Sanitización integral (`PH-05`, `PH-15`):** `before_send` sanea propiedades de primer nivel, `$set`, `$set_once` y los cuatro sub-objetos `$web_vitals_{LCP,CLS,FCP,INP}_event`. Se conservan orígenes de referrer (`https://dominio/`), rutas públicas del catálogo SEO, dominios y etiquetas UTM acotadas.
- **Acciones e identificador estable de guías interactivas (`PH-11`, `PH-12`):** `InteractiveTourOverlay.jsx` incluye `tutorialId: tour?.id` en todas las llamadas a `trackTutorial`, emite `action: 'skip'` al pulsar «Omitir ×» o `Escape`, y emite `action: 'dismiss_permanently'` al pulsar «No volver a mostrar». Se añadió `isOpenRef` para impedir aperturas duplicadas al limpiar `location.state.startTour` o cierres repetidos, y `trackTutorial` valida la acción contra `TUTORIAL_ACTIONS`.
- **Cálculo exacto del año proyectado de egreso y normalización de tipos (`PH-13`):** En `useSimuladorEstado.jsx`, al completarse el plan (`completaPlanActual`), `anio_proyeccion` toma `Number(anioActual)` (sin volver a sumar `Math.ceil(semestreActualPlan / 2)`), se informa `isTransition: Boolean(transitionAppliedInfo)` y se normalizan `anio: Number(anio)` y `cuatri: String(cuatri)` tanto al importar historial como en `trackAvanceSemestre`.
- **Privacidad en errores, SAWeb y tiempo activo:** `logService.js` y `trackErrorGA` emiten solo códigos del catálogo `ANALYTICS_ERROR_CODES` y `fatal`. `ImportarSawebModal.jsx` recibe `origin` explícito. `usePageTracking.js` solo mide tiempo activo durante el consentimiento `'accepted'`.

## E. Pruebas

Se ejecutaron todas las suites automatizadas del repositorio con SDK simulado (cero tráfico de red hacia PostHog Cloud):

| Validación | Resultado |
| --- | --- |
| `npm test` | **367 pruebas aprobadas en 71 archivos** (incluye nuevas pruebas de regresión para `PH-11`, `PH-12`, `PH-13` y `PH-15`). |
| `npm run test:emulator` | **32 pruebas aprobadas en 2 archivos** sobre Firestore Emulator (`127.0.0.1:8088`). |
| `npm run lint` | **Aprobado** (`0` errores, `0` warnings). |
| `npm run typecheck` | **Aprobado** (`tsc --noEmit` sin errores). |
| `npm run build` | **Aprobado** (`vendor-analytics` diferido y excluido del precache PWA). |
| `git diff --check` | **Aprobado**. |

## F. Decisiones pendientes y diferidas al backlog

- **Identificador autenticado:** Se mantiene el UID de Firebase como identificador pseudónimo vinculable a la cuenta bajo consentimiento opt-in, declarándolo explícitamente en `/legal` durante la Etapa 4. Un identificador analítico desacoplado o HMAC requeriría backend propio de custodia y queda diferido.
- **PH-06 (`$raw_user_agent` y `$timezone`):** Se conserva en cliente durante la Release 2.0.0. Si se decide suprimir su almacenamiento en PostHog Cloud US, filtrar en la transformación externa `Filter Properties` (posterior a GeoIP) las claves `$raw_user_agent`, `$initial_raw_user_agent`, `$session_entry_raw_user_agent` (y opcionalmente `$timezone`, `$timezone_offset` y sus variantes `$initial_*` y `$session_entry_*`).

## G. Validación manual pendiente (estrictamente necesaria)

Dado que en la Ronda 2 ya se validaron en PostHog Cloud US los flujos de consentimiento, restauración de sesión (`PH-02`), Web Vitals, SAWeb, PDF, tiempo activo y eliminación de cuenta, **solo restan 3 comprobaciones puntuales** sobre los ajustes introducidos en este lote:

- [ ] **1. Guías interactivas (`PH-11` y `PH-12`):**
  1. Abrir una guía interactiva (ej. en `/mis-materias` pulsando *Ver tutorial*) y cerrarla con **«Omitir ×»** (esperar ~3–5 s a que la cola del SDK envíe el lote) → verificar en Live Events un único evento `tutorial_interaction` con `tutorial_id: "mis_materias"`, `action: "skip"`, `step_index` y `step_title`, y confirmar que la píldora *Ver tutorial* sigue visible.
  2. Volver a abrir la guía y pulsar **«No volver a mostrar»** → verificar en Live Events `tutorial_interaction` con `tutorial_id: "mis_materias"` y `action: "dismiss_permanently"`, y confirmar que las guías automáticas quedan desactivadas.
- [ ] **2. Año de egreso proyectado en Simulador (`PH-13`):**
  1. En `/simulador`, importar progreso o completar los cuatrimestres hasta finalizar el plan (ej. en `1°C 2031`) → verificar en Live Events que `simulator_completed` registre `projected_year: 2031` (coincidiendo exactamente con el año mostrado en el modal `¡Simulación Finalizada!`).
- [ ] **3. Procedimiento breve y reproducible para referrer externo y payload de red (`PH-15`):**
  1. Con el servidor local corriendo en `http://localhost:5173` y el consentimiento aceptado, abrir **Chrome DevTools → Console** y simular el aterrizaje desde un sitio externo con ruta, credenciales y parámetros sintéticos ejecutando:
     ```js
     window.sessionStorage.removeItem('unlu_traffic_attribution:v1');
     Object.defineProperty(document, 'referrer', {
       value: 'https://campus.ejemplo.test/alumnos/persona@ejemplo.test?dni=12345678&token=secreto_sintetico&q=busqueda#legajo=99999',
       configurable: true,
     });
     ```
  2. En **DevTools → Network** (filtrando por `us.i.posthog.com` o `/e/`), navegar internamente a otra ruta de la app (ej. clic en **Simulador** o **Estadísticas**) para disparar `$pageview`.
  3. Inspeccionar el payload de la petición `POST` saliente en **Network → Payload** (o en **PostHog Live Events**):
     - Confirmar que `referrer_host` y `$referring_domain` contienen únicamente `"campus.ejemplo.test"`.
     - Confirmar que `$referrer` (si está presente) contiene únicamente `"https://campus.ejemplo.test/"`.
     - Confirmar que en ningún campo del payload aparecen `persona@ejemplo.test`, `12345678`, `secreto_sintetico`, `busqueda` ni `99999`.

## H. Insumos para la política de privacidad (Etapa 4)

- **Proveedor y región:** PostHog Cloud US (`https://us.i.posthog.com`). En la Etapa 4 se actualizarán las referencias de texto público que mencionaban EU para reflejar Estados Unidos.
- **Consentimiento e identificadores:** Opt-in explícito (`unlu_analytics_consent:v1`). En modo anónimo se usan identificadores aleatorios de sesión/dispositivo sin perfil de Persona (`person_profiles: 'identified_only'`). En sesiones autenticadas con Google y consentimiento activo, se utiliza el **UID de Firebase** como **identificador pseudónimo vinculable a la cuenta**.
- **Geolocalización aproximada e IP:** Descarte de IP habilitado en ingesta de PostHog Cloud US; conservación exclusiva de país, provincia y ciudad tras `GeoIP` + `Filter Properties`.
- **Datos excluidos:** Nombre, apellido, correo, DNI, legajo, notas numéricas, promedios, materias cursadas/aprobadas individuales, contenido de Mi Agenda, archivos/texto SAWeb, respaldos JSON, PDFs exportados, mensajes de contacto y textos de errores.
- **Conservación y supresión:** 12 meses de retención predeterminada en PostHog Cloud US. La revocación limpia de inmediato el almacenamiento del navegador (`ph_*`, `unlu_analytics_first_seen:v1`, `unlu_traffic_attribution:v1`). La supresión de eventos históricos asociados a un UID puede solicitarse por `/contacto`.

## I. Backlog posterior a la release

- Evaluar la exclusión de `$raw_user_agent` y `$timezone` en la transformación externa `Filter Properties` de PostHog Cloud US (`PH-06`).
- Evaluar telemetría opcional para conciliación automática en segundo plano (`origin: 'auto_reconcile'`) y exportación/importación de respaldos JSON si Producto requiere medir su adopción en `v2.0.x`.
- Evaluar en `v2.0.x` si `view_mode_changed` (`tipo_progreso`) debe emitirse solo ante clic manual del usuario y no en el efecto de montaje inicial.

## J. Veredicto final

**GO para avanzar a la Etapa 4 (actualización de textos legales y de consentimiento).** Todos los defectos funcionales y de instrumentación (`PH-02`, `PH-05`, `PH-07`, `PH-09`, `PH-11`, `PH-12`, `PH-13`) se encuentran resueltos y verificados mediante 367 pruebas unitarias/integración y 32 pruebas de Firestore Emulator, restando únicamente las 3 comprobaciones manuales puntuales de la Sección G antes del cierre definitivo de la release.
