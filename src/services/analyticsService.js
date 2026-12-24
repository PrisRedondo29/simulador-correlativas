/**
 * analyticsService.js
 * Fachada centralizada para Product Analytics 2.0 (PostHog Cloud).
 * Ningún componente debe importar `posthog-js` directamente.
 *
 * Garantías:
 *  - Opt-in explícito (`unlu_analytics_consent:v1`): cero captura y cero persistencia antes de aceptar.
 *  - Separación explícita y fail-safe por entorno (`VITE_ANALYTICS_ENVIRONMENT`: `local | preview | production`).
 *  - Exclusión estricta de Vitest / `MODE === 'test'` y hosts que no coincidan con el entorno declarado.
 *  - Sincronización determinística de identidad y `auth_state` (PH-02): difiere la captura inicial mientras
 *    Firebase Auth resuelve la sesión persistida para evitar eventos con `$is_identified: true` y `auth_state: 'anonymous'`.
 *  - Sanitización centralizada de URLs, rutas y referrers (PH-05) en `before_send`
 *    (incluyendo `$set` y `$set_once` a nivel superior y en `properties`).
 *  - Resiliencia total: si PostHog falla o es bloqueado, la app continúa intacta.
 */

import storageRepository, { STORAGE_KEYS } from './storageRepository';
import { CURRENT_RELEASE_VERSION } from '../config/releaseNotes';
import { getRouteSeo } from '../config/routeSeo';
import {
    ATTRIBUTION_STORAGE_KEY,
    UTM_KEYS,
    getTrafficAttributionParams,
    sanitizeAnalyticsPath,
    sanitizeAnalyticsReferrer,
    sanitizeAnalyticsUrl,
    sanitizeReferringDomain,
    sanitizeUtmValue,
    validateAnalyticsEnvironmentConfig,
} from '../utils/analyticsAttribution';

export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';

const MAX_PROP_STRING_LENGTH = 100;
const PRESERVED_NESTED_OBJECT_KEYS = new Set(['$set', '$set_once']);

const NAVIGATION_SANITIZERS = new Map([
    ['current_url', sanitizeAnalyticsUrl],
    ['url', sanitizeAnalyticsUrl],
    ['navigationurl', sanitizeAnalyticsUrl],
    ['referrer', sanitizeAnalyticsReferrer],
    ['referrer_url', sanitizeAnalyticsReferrer],
    ['host', sanitizeReferringDomain],
    ['referring_domain', sanitizeReferringDomain],
    ['referrer_host', sanitizeReferringDomain],
    ['pathname', sanitizeAnalyticsPath],
    ['page_path', sanitizeAnalyticsPath],
    ['route', sanitizeAnalyticsPath],
    ...UTM_KEYS.map((key) => /** @type {const} */ ([key, sanitizeUtmValue])),
]);
const UNNEEDED_ATTRIBUTION_KEYS = new Set([
    'ph_keyword', 'search_term', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'fbclid',
    'msclkid', 'twclid', 'li_fat_id', 'igshid', 'ttclid', 'rdt_cid', 'epik', 'qclid',
    'sccid', 'sscid', 'oppref', 'bfcid', 'irclid', '_kx', 'gad_source', 'mc_cid', 'fbc', 'fbp',
]);
const WEB_VITALS_FIELDS = [
    'id', 'name', 'value', 'delta', 'rating', 'navigationType', 'navigationURL', '$current_url',
    'timestamp', '$session_id', '$window_id',
];
const WEB_VITALS_EVENT_KEY = /^\$web_vitals_(LCP|CLS|FCP|INP)_event$/;
const ANALYTICS_ERROR_CODES = new Set([
    'app/warning', 'js/unhandled', 'ui/error-boundary',
    'sync/failed', 'sync/adopt-failed', 'sync/observer-failed', 'sync/upload-failed',
    'sync/load-failed', 'sync/offline', 'sync/unauthenticated', 'sync/account-mismatch',
    'sync/invalid-uid', 'sync/payload-too-large',
    'account/delete-firestore-failed', 'account/delete-auth-failed',
    'auth/popup-blocked', 'auth/network-request-failed', 'auth/too-many-requests',
    'auth/internal-error', 'auth/user-disabled', 'auth/account-exists-with-different-credential',
    'auth/requires-recent-login', 'auth/user-mismatch', 'auth/user-not-found',
    'permission-denied', 'unavailable', 'not-found', 'already-exists', 'resource-exhausted',
]);

const FORBIDDEN_PII_KEYS = new Set([
    'uid',
    'email',
    'correo',
    'dni',
    'legajo',
    'nombre',
    'apellido',
    'displayname',
    'nota',
    'notas',
    'calificacion',
    'password',
    'token_auth',
    'id_token',
    'access_token',
    'refresh_token',
    'materias_codigos',
    'materia_codigo',
    'materia_nombre',
    'codigo_materia',
    'codigomateria',
    'raw_text',
    'file_name',
    'alias',
    'mensaje',
]);

/** @type {any} */
let posthogClient = null;
/** @type {Promise<any> | null} */
let posthogInitPromise = null;
/** @type {string | null | undefined} */
let currentAuthUid = undefined;
/** @type {string | null} */
let lastIdentifiedUid = null;
/** @type {boolean} */
let analyticsActive = false;
let consentGeneration = 0;
/** @type {Array<(client: any) => void>} */
let pendingEvents = [];
/** @type {string | null} */
let currentRoutePath = null;
/** @type {string | null} */
let lastQueuedPageview = null;
/** @type {{id: string, path: string} | null} */
let lastCapturedPageview = null;
/** @type {string | null} */
let userTenure = null;
let consentStartedAt = 0;
/** @type {boolean} */
let firstValueEmittedInSession = false;

/** @type {{ loadPostHog?: () => Promise<any>, getEnv?: () => Record<string, any> } | null} */
let testOverrides = null;

/**
 * Permite inyectar dependencias en tests unitarios sin depender de red ni SDK real.
 * @param {{ loadPostHog?: () => Promise<any>, getEnv?: () => Record<string, any> } | null} overrides
 */
export function __setAnalyticsTestOverrides(overrides) {
    testOverrides = overrides;
}

/**
 * Reinicia el estado en memoria de la fachada (solo para tests unitarios).
 */
export function __resetAnalyticsStateForTests() {
    window.removeEventListener('storage', handleConsentStorage);
    posthogClient = null;
    posthogInitPromise = null;
    currentAuthUid = undefined;
    lastIdentifiedUid = null;
    analyticsActive = false;
    consentGeneration += 1;
    pendingEvents = [];
    currentRoutePath = null;
    lastQueuedPageview = null;
    lastCapturedPageview = null;
    userTenure = null;
    consentStartedAt = 0;
    firstValueEmittedInSession = false;
}

function getEnvValues() {
    if (testOverrides?.getEnv) {
        return testOverrides.getEnv();
    }
    return {
        posthogKey: import.meta.env.VITE_POSTHOG_KEY || '',
        posthogHost: import.meta.env.VITE_POSTHOG_HOST || DEFAULT_POSTHOG_HOST,
        analyticsEnvironment: import.meta.env.VITE_ANALYTICS_ENVIRONMENT || '',
        allowedHostsEnv: import.meta.env.VITE_ANALYTICS_ALLOWED_HOSTS,
        deploymentBranch:
            import.meta.env.VITE_DEPLOYMENT_BRANCH ||
            import.meta.env.VITE_VERCEL_GIT_COMMIT_REF ||
            '',
        deploymentCommit:
            import.meta.env.VITE_DEPLOYMENT_COMMIT ||
            import.meta.env.VITE_VERCEL_GIT_COMMIT_SHA ||
            '',
        isTestEnv: import.meta.env.MODE === 'test' || Boolean(import.meta.env.VITEST),
    };
}

/**
 * Valida la configuración activa de entorno y hostname.
 */
function resolveAnalyticsValidation() {
    const env = getEnvValues();
    const hostname = typeof window !== 'undefined' ? window.location?.hostname : '';
    return validateAnalyticsEnvironmentConfig({
        environment: env.analyticsEnvironment,
        hostname,
        allowedHostsEnv: env.allowedHostsEnv,
        isTestEnv: env.isTestEnv,
    });
}

/**
 * Construye los metadatos obligatorios de entorno y versión que viajan en todos los eventos.
 * En entornos no productivos (`local`, `preview`), adjunta opcionalmente `deployment_branch` y `deployment_commit`.
 *
 * @returns {Record<string, string>}
 */
export function getAnalyticsEnvironmentMetadata() {
    const env = getEnvValues();
    const validation = resolveAnalyticsValidation();
    if (!validation.environment) return {};

    /** @type {Record<string, string>} */
    const metadata = {
        app_environment: validation.environment,
        app_version: CURRENT_RELEASE_VERSION,
    };

    if (validation.environment !== 'production') {
        const branch =
            typeof env.deploymentBranch === 'string' ? env.deploymentBranch.trim() : '';
        const commit =
            typeof env.deploymentCommit === 'string' ? env.deploymentCommit.trim() : '';
        if (branch) {
            metadata.deployment_branch = branch.slice(0, 60);
        }
        if (commit) {
            metadata.deployment_commit = commit.slice(0, 40);
        }
    }

    return metadata;
}

function getCurrentAuthStateLabel() {
    return currentAuthUid ? 'authenticated' : 'anonymous';
}

function canRunAnalytics() {
    if (typeof window === 'undefined') return false;
    if (storageRepository.getAnalyticsConsent() !== 'accepted') return false;

    const env = getEnvValues();
    if (!env.posthogKey) return false;

    const validation = resolveAnalyticsValidation();
    return validation.allowed;
}

/**
 * Sanitiza propiedades de eventos y propiedades automáticas de PostHog para impedir filtración de PII.
 * Preserva y sanitiza recursivamente sub-objetos de propiedades de persona (`$set` y `$set_once`),
 * y aplica sanitización específica a todas las variantes de URL, ruta y referrer (PH-05).
 *
 * @param {Record<string, any>} props
 * @param {number} [depth]
 * @returns {Record<string, any>}
 */
export function sanitizeEventProperties(props = {}, depth = 0) {
    if (!props || typeof props !== 'object' || Array.isArray(props)) return {};
    /** @type {Record<string, any>} */
    const clean = {};

    for (const [key, value] of Object.entries(props)) {
        if (value === undefined) continue;
        const metadataKey = key.toLowerCase().replace(/^\$?(?:initial_|session_entry_|prev_pageview_)?/, '');
        if (FORBIDDEN_PII_KEYS.has(metadataKey) || UNNEEDED_ATTRIBUTION_KEYS.has(metadataKey)) continue;

        const sanitizeNavigationValue = NAVIGATION_SANITIZERS.get(metadataKey);
        if (sanitizeNavigationValue) {
            const safeValue = sanitizeNavigationValue(value);
            if (safeValue) clean[key] = safeValue;
            continue;
        }

        if (depth === 0 && WEB_VITALS_EVENT_KEY.test(key) && value && typeof value === 'object') {
            const metric = Object.fromEntries(WEB_VITALS_FIELDS.map((field) => [field, value[field]]));
            clean[key] = sanitizeEventProperties(metric, 1);
            continue;
        }

        if (
            depth === 0 &&
            PRESERVED_NESTED_OBJECT_KEYS.has(key) &&
            value &&
            typeof value === 'object' &&
            !Array.isArray(value)
        ) {
            clean[key] = sanitizeEventProperties(value, depth + 1);
            continue;
        }

        if (typeof value === 'string') {
            clean[key] = value.slice(0, MAX_PROP_STRING_LENGTH);
        } else if (Number.isFinite(value) || typeof value === 'boolean' || value === null) {
            clean[key] = value;
        }
    }

    return clean;
}

/**
 * Hook `before_send` para `posthog.init` (compatible con `CaptureResult` de `posthog-js@1.454.1`).
 * Sanitiza `event.properties`, `event.properties.$set`, `event.properties.$set_once` y también los campos
 * de nivel superior `event.$set` y `event.$set_once` que `posthog.identify()` adjunta en `CaptureResult`.
 * Garantiza que todo evento enviado conserve sus propiedades técnicas (`token`, `distinct_id`, `$anon_distinct_id`, `uuid`, `timestamp`)
 * e incluya siempre `app_environment`, `app_version` y un `auth_state` coherente con el estado de sesión (PH-02).
 *
 * @param {any} event
 * @returns {any | null}
 */
export function handlePostHogBeforeSend(event) {
    if (!event?.properties || !canRunAnalytics() || currentAuthUid === undefined || !userTenure) {
        return null;
    }
    const { distinct_id: distinctId, $user_id: userId, $is_identified: identified } = event.properties;
    const identityMatches = currentAuthUid
        ? identified === true && distinctId === currentAuthUid && userId === currentAuthUid
        : identified === false && !userId;
    if (!identityMatches) return null;

    const envMeta = getAnalyticsEnvironmentMetadata();
    const authState = getCurrentAuthStateLabel();
    const sanitizedProps = sanitizeEventProperties(event.properties || {});
    if (event.event === '$pageview' && typeof sanitizedProps.$pageview_id === 'string' &&
        typeof sanitizedProps.page_path === 'string') {
        // El SDK toma la ruta previa de window.location en el momento de capturar.
        if (lastCapturedPageview && sanitizedProps.$prev_pageview_id === lastCapturedPageview.id) {
            sanitizedProps.$prev_pageview_pathname = lastCapturedPageview.path;
        }
        lastCapturedPageview = { id: sanitizedProps.$pageview_id, path: sanitizedProps.page_path };
    }
    if (event.event === '$web_vitals') {
        let hasMetrics = false;
        for (const metric of ['LCP', 'CLS', 'FCP', 'INP']) {
            const eventKey = `$web_vitals_${metric}_event`;
            const valueKey = `$web_vitals_${metric}_value`;
            const measurement = sanitizedProps[eventKey];
            if (!measurement || !Number.isFinite(measurement.timestamp) ||
                measurement.timestamp < consentStartedAt || typeof measurement.$session_id !== 'string' ||
                measurement.$session_id !== sanitizedProps.$session_id) {
                delete sanitizedProps[eventKey];
                delete sanitizedProps[valueKey];
                continue;
            }
            hasMetrics ||= Number.isFinite(sanitizedProps[valueKey]);
        }
        if (!hasMetrics) return null;
    }
    /** @type {Record<string, any>} */
    const nextEvent = {
        ...event,
        properties: {
            ...sanitizedProps,
            ...envMeta,
            auth_state: authState,
            user_tenure: userTenure,
        },
    };

    if (event.$set && typeof event.$set === 'object' && !Array.isArray(event.$set)) {
        nextEvent.$set = {
            ...sanitizeEventProperties(event.$set, 1),
            ...envMeta,
            auth_state: authState,
        };
    }

    if (event.$set_once && typeof event.$set_once === 'object' && !Array.isArray(event.$set_once)) {
        nextEvent.$set_once = sanitizeEventProperties(event.$set_once, 1);
    }

    return nextEvent;
}

function clearPostHogPersistence() {
    if (typeof window === 'undefined') return;
    try {
        const key = getEnvValues().posthogKey;
        if (key) {
            const persistenceKey = `ph_${key}_posthog`;
            window.localStorage.removeItem(persistenceKey);
            for (const suffix of ['', '_window_id', '_primary_window_exists']) {
                window.sessionStorage.removeItem(persistenceKey + suffix);
            }
        }
        window.sessionStorage.removeItem(ATTRIBUTION_STORAGE_KEY);
    } catch {
        // Ignorar errores de storage restringido
    }
    storageRepository.clearAnalyticsFirstSeen();
}

/**
 * Resuelve la antigüedad del usuario distinguiendo uso histórico previo a PostHog.
 * @returns {{ userTenure: 'new_to_app' | 'returning_pre_analytics' | 'returning_posthog' | 'unknown', isFirstAnalyticsSession: boolean, firstSeenAt: string }}
 */
function resolveFirstSeen() {
    const existing = storageRepository.getAnalyticsFirstSeen();
    if (existing) {
        return {
            userTenure: 'returning_posthog',
            isFirstAnalyticsSession: false,
            firstSeenAt: existing.firstSeenAt,
        };
    }

    const hadHistoricalUsage = storageRepository.hasHistoricalAppUsage();
    /** @type {'new_to_app' | 'returning_pre_analytics' | 'unknown'} */
    let userTenure = 'unknown';
    if (hadHistoricalUsage === true) {
        userTenure = 'returning_pre_analytics';
    } else if (hadHistoricalUsage === false) {
        userTenure = 'new_to_app';
    }

    return {
        userTenure,
        isFirstAnalyticsSession: true,
        firstSeenAt: new Date().toISOString(),
    };
}

function applyIdentityOnClient(client) {
    const sdkUid = client.get_property('$user_id');
    const distinctId = client.get_distinct_id();
    // `_isIdentified` also detects older persisted SDK state without a $user_id.
    const wasIdentified = Boolean(sdkUid || lastIdentifiedUid || client._isIdentified?.());

    if (wasIdentified && (!currentAuthUid || distinctId !== currentAuthUid)) {
        client.reset(true);
        lastIdentifiedUid = null;
    }

    if (currentAuthUid && lastIdentifiedUid !== currentAuthUid) {
        client.identify(currentAuthUid, {
            auth_state: 'authenticated',
            has_google_account: true,
            ...getAnalyticsEnvironmentMetadata(),
        });
        lastIdentifiedUid = currentAuthUid;
    }
}

async function ensurePostHogInitialized() {
    if (!canRunAnalytics()) return null;
    if (analyticsActive) return posthogClient;
    window.addEventListener('storage', handleConsentStorage);
    if (currentAuthUid === undefined) return null;
    if (posthogInitPromise) return posthogInitPromise;

    const generation = consentGeneration;
    const env = getEnvValues();
    posthogInitPromise = Promise.resolve().then(async () => {
        try {
            if (!posthogClient) {
                const mod = testOverrides?.loadPostHog
                    ? await testOverrides.loadPostHog()
                    : await import('posthog-js');
                if (generation !== consentGeneration || !canRunAnalytics()) return null;
                const sdk = mod?.default ?? mod;
                if (!sdk || typeof sdk.init !== 'function') return null;

                posthogClient = sdk.init(env.posthogKey, {
                    api_host: env.posthogHost || DEFAULT_POSTHOG_HOST,
                    debug: false,
                    autocapture: false,
                    disable_session_recording: true,
                    enable_heatmaps: false,
                    capture_exceptions: false,
                    capture_pageview: false,
                    capture_pageleave: false,
                    capture_dead_clicks: false,
                    capture_performance: { network_timing: false, web_vitals_attribution: false },
                    advanced_disable_feature_flags: true,
                    disable_surveys: true,
                    disable_product_tours: true,
                    disable_conversations: true,
                    disable_capture_url_hashes: true,
                    mask_personal_data_properties: true,
                    custom_personal_data_properties: [
                        ...FORBIDDEN_PII_KEYS, 'token', 'code', 'state', 'q',
                    ],
                    persistence: 'localStorage',
                    opt_out_persistence_by_default: true,
                    person_profiles: 'identified_only',
                    before_send: handlePostHogBeforeSend,
                }) ?? sdk;
            }
            if (generation !== consentGeneration || !canRunAnalytics()) return null;

            const client = posthogClient;
            if (client.has_opted_out_capturing()) {
                client.opt_in_capturing({ captureEventName: false });
            }

            const firstSeen = resolveFirstSeen();
            userTenure = firstSeen.userTenure;
            consentStartedAt = Date.now();
            applyIdentityOnClient(client);
            analyticsActive = true;

            if (firstSeen.isFirstAnalyticsSession) {
                storageRepository.setAnalyticsFirstSeen({ firstSeenAt: firstSeen.firstSeenAt, userTenure });
                capture(client, 'first_visit_recorded', getTrafficAttributionParams());
            }
            return client;
        } catch {
            return null;
        } finally {
            if (generation === consentGeneration) posthogInitPromise = null;
        }
    });

    return posthogInitPromise;
}

async function flushPendingEvents() {
    const generation = consentGeneration;
    const client = await ensurePostHogInitialized();
    if (!client || generation !== consentGeneration || !canRunAnalytics()) return;

    const queue = pendingEvents;
    pendingEvents = [];
    for (const emit of queue) {
        try {
            emit(client);
        } catch {
            // Un fallo de analítica no interrumpe la aplicación ni el resto de la cola.
        }
    }
}

function enqueueCapture(emit) {
    if (!canRunAnalytics()) return Promise.resolve();
    // Conserva la primera navegación sin acumular actividad ilimitada si Auth se demora.
    if (pendingEvents.length < 50) pendingEvents.push(emit);
    return flushPendingEvents();
}

/** @returns {'pending' | 'accepted' | 'rejected'} */
export function getAnalyticsConsent() {
    return storageRepository.getAnalyticsConsent();
}

function stopAnalytics() {
    consentGeneration += 1;
    posthogInitPromise = null;
    analyticsActive = false;
    userTenure = null;
    consentStartedAt = 0;
    lastIdentifiedUid = null;
    lastQueuedPageview = null;
    lastCapturedPageview = null;
    firstValueEmittedInSession = false;
    pendingEvents = [];
    try {
        posthogClient?.reset(true);
    } catch {
        // La desactivación debe intentarse incluso si falla el reinicio.
    }
    try {
        posthogClient?.opt_out_capturing();
    } catch {
        // Se limpia el almacenamiento aunque falle el proveedor.
    } finally {
        clearPostHogPersistence();
    }
}

function handleConsentStorage(event) {
    if (
        ((event.key === STORAGE_KEYS.PRIVACY_CONSENT ||
            event.key === STORAGE_KEYS.ANALYTICS_CONSENT ||
            event.key === null) &&
            getAnalyticsConsent() !== 'accepted')
    ) {
        stopAnalytics();
    }
}

/**
 * Sincroniza el motor de PostHog con el estado actual de la categoría `analytics`
 * sin volver a escribir en `localStorage` cuando la escritura ya fue realizada por `privacyConsentService`.
 * @param {'accepted' | 'rejected' | 'pending'} status
 */
export async function syncAnalyticsConsentState(status) {
    if (status !== 'accepted') {
        stopAnalytics();
        return;
    }

    if (currentRoutePath && lastQueuedPageview === null) {
        await trackPageView({ path: currentRoutePath });
    } else {
        await flushPendingEvents();
    }
}

/** @param {'accepted' | 'rejected'} status */
export async function setAnalyticsConsent(status) {
    if (status !== 'accepted' && status !== 'rejected') return;
    storageRepository.setAnalyticsConsent(status);
    await syncAnalyticsConsentState(status);
}

/**
 * Firebase confirma una sesión o confirma que el visitante es anónimo.
 * Hasta esa confirmación, undefined representa autenticación pendiente.
 * @param {string | null} uid
 */
export function syncAnalyticsAuthUser(uid) {
    if (currentAuthUid === uid) return;
    currentAuthUid = uid;
    if (!canRunAnalytics()) return;

    try {
        if (analyticsActive) applyIdentityOnClient(posthogClient);
        void flushPendingEvents();
    } catch {
        // before_send descarta eventos si el SDK y Firebase quedaron desalineados.
    }
}

function capture(client, eventName, params) {
    client.capture(eventName, {
        ...params,
        ...getAnalyticsEnvironmentMetadata(),
        auth_state: getCurrentAuthStateLabel(),
        user_tenure: userTenure,
    });
}

const track = (eventName, params) => {
    const authUid = currentAuthUid;
    return enqueueCapture((client) => {
        if (authUid === undefined || authUid === currentAuthUid) {
            capture(client, eventName, sanitizeEventProperties(params));
        }
    });
};

/**
 * Conserva los datos de la navegación cuando ocurre, aunque el SDK todavía esté cargando.
 * @param {{ path: string }} params
 */
export const trackPageView = ({ path }) => {
    const safePath = sanitizeAnalyticsPath(path) || '/404';
    currentRoutePath = safePath;
    if (!canRunAnalytics()) return Promise.resolve();
    if (lastQueuedPageview === safePath) return flushPendingEvents();
    if (pendingEvents.length >= 50) return Promise.resolve();

    const url = new URL(window.location.href);
    const search = sanitizeAnalyticsPath(url.pathname) === safePath ? url.search : '';
    const safeUrl = sanitizeAnalyticsUrl(`${url.origin}${safePath}${search}`);
    const seo = getRouteSeo(safePath);
    lastQueuedPageview = safePath;
    const attribution = getTrafficAttributionParams({ search });
    return enqueueCapture((client) => capture(client, '$pageview', {
        ...attribution,
        page_path: safePath,
        page_title: seo.title,
        $current_url: safeUrl,
        $pathname: safePath,
        title: seo.documentTitle,
    }));
};

/** @param {'onboarding_completed' | 'simulator_completed' | 'saweb_import_completed' | 'agenda_action_completed'} actionName */
const trackFirstUsefulAction = (actionName) => {
    if (firstValueEmittedInSession) return;
    const authUid = currentAuthUid;
    return enqueueCapture((client) => {
        if (firstValueEmittedInSession || (authUid !== undefined && authUid !== currentAuthUid)) return;
        firstValueEmittedInSession = true;
        const firstSeen = storageRepository.getAnalyticsFirstSeen();
        if (firstSeen?.firstActionAt) return;

        const now = Date.now();
        const elapsedMs = firstSeen ? now - Date.parse(firstSeen.firstSeenAt) : 0;
        const elapsedSec = Number.isFinite(elapsedMs) ? Math.max(0, Math.round(elapsedMs / 1000)) : 0;
        capture(client, 'first_action_completed', {
            action_name: actionName,
            time_to_first_action_sec: elapsedSec,
        });
        if (firstSeen) {
            storageRepository.setAnalyticsFirstSeen({ ...firstSeen, firstActionAt: new Date(now).toISOString() });
        }
    });
};

// ─── Helpers del contrato de eventos ─────────────────────────────────────────

export const trackLogin = ({ userId }) => {
    syncAnalyticsAuthUser(userId);
    return track('auth_session_changed', { action: 'login' });
};

export const trackLogout = () => {
    syncAnalyticsAuthUser(null);
    return track('auth_session_changed', { action: 'logout' });
};

export const trackAccountDeleted = () => {
    syncAnalyticsAuthUser(null);
    return track('auth_session_changed', { action: 'account_deleted' });
};

export const trackCambioMateria = ({ plan, estadoNuevo, actionType = 'manual_toggle' }) =>
    track('subject_progress_updated', {
        plan,
        action_type: actionType,
        state_bucket: estadoNuevo,
    });

export const trackAvanceSemestre = ({ plan, anio, cuatri }) =>
    track('simulator_progressed', {
        plan,
        anio: Number(anio),
        cuatri: String(cuatri),
    });

const TUTORIAL_ACTIONS = new Set([
    'start',
    'step_view',
    'complete',
    'skip',
    'dismiss_permanently',
]);

/**
 * @param {{
 *   tutorialId?: string,
 *   action: 'start' | 'step_view' | 'complete' | 'skip' | 'dismiss_permanently' | string,
 *   stepIndex: number,
 *   stepTitle?: string,
 * }} params
 */
export const trackTutorial = ({ tutorialId, action, stepIndex, stepTitle }) => {
    if (!TUTORIAL_ACTIONS.has(action)) return Promise.resolve();
    return track('tutorial_interaction', {
        ...(tutorialId ? { tutorial_id: String(tutorialId) } : {}),
        action,
        step_index: stepIndex,
        step_title: stepTitle,
    });
};

/** @param {{ code?: string, fatal?: boolean, route?: string, scope?: 'app' | 'page' }} params */
export const trackErrorGA = ({ code, fatal = false, route, scope }) =>
    track('app_error_reported', {
        code: code && ANALYTICS_ERROR_CODES.has(code) ? code : 'unknown',
        fatal: Boolean(fatal),
        route: sanitizeAnalyticsPath(route) ?? undefined,
        scope: scope === 'app' || scope === 'page' ? scope : undefined,
    });

export const trackCambioTema = ({ tema }) =>
    track('theme_changed', { tema });

export const trackDescargaPDF = ({ plan, pdfType = 'planilla_progreso', includeProgress = false }) =>
    track('pdf_exported', {
        plan,
        pdf_type: pdfType,
        include_progress: Boolean(includeProgress),
    });

export const trackSeleccionCarrera = ({ plan, origen_plan, carrera = '' }) =>
    track('career_plan_selected', {
        plan,
        origin: origen_plan,
        ...(carrera ? { career: carrera } : {}),
    });

export const trackOnboardingComplete = ({ plan, method, totalMarked, carrera = '' }) => {
    trackFirstUsefulAction('onboarding_completed');
    return track('onboarding_completed', {
        plan,
        method,
        marked_count: totalMarked,
        ...(carrera ? { career: carrera } : {}),
    });
};

export const trackOnboardingStarted = ({ version }) =>
    track('onboarding_started', { version });

export const trackProgresoInicial = () => Promise.resolve();

export const trackRecursada = ({ plan }) =>
    track('subject_progress_updated', {
        plan,
        action_type: 'retake_marked',
    });

export const trackProyeccionEgreso = ({ plan, semestres_totales, anio_proyeccion, isTransition = false }) => {
    trackFirstUsefulAction('simulator_completed');
    return track('simulator_completed', {
        plan,
        semesters_total: semestres_totales,
        projected_year: anio_proyeccion,
        is_transition: Boolean(isTransition),
    });
};

export const trackIntencionCursada = () => Promise.resolve();

export const trackAlertaDesercion = ({ plan, semestres_proyectados }) =>
    track('simulator_stagnation_alert', {
        plan,
        semesters_projected: semestres_proyectados,
    });

const VIEW_MODES = new Map([
    ['tipo_progreso', ['grid', 'list']],
    ['diseno_simulador', ['panel', 'hud']],
    ['tipo_simulacion', ['planificar', 'explorar']],
]);

/** @param {{ tipo: string, valor: string }} params */
export const trackCambioVista = ({ tipo, valor }) => {
    if (!VIEW_MODES.get(tipo)?.includes(valor)) return Promise.resolve();
    return track('view_mode_changed', { view_group: tipo, view_value: valor });
};

export const trackImportarSaweb = ({
    plan,
    detectedPlan = null,
    totalImported,
    usedAnalitico,
    usedCursadas,
    origin = 'mis_materias',
}) => {
    trackFirstUsefulAction('saweb_import_completed');
    return track('saweb_import_completed', {
        plan,
        origin,
        ...(detectedPlan ? { detected_plan: detectedPlan } : {}),
        imported_count: totalImported,
        has_analitico: Boolean(usedAnalitico),
        has_cursadas: Boolean(usedCursadas),
    });
};

/**
 * @param {{
 *   origin?: 'mis_materias' | 'estadisticas' | 'onboarding',
 *   errorCategory?: 'parse_error' | 'no_subjects_matched' | 'verification_error' | 'empty_pdf_text' | 'pdf_read_error',
 * }} params
 */
export const trackSawebImportFailed = ({ origin = 'mis_materias', errorCategory = 'parse_error' }) =>
    track('saweb_import_failed', {
        origin,
        error_category: errorCategory,
    });

export const trackSearch = () => Promise.resolve();

export const trackAgendaAction = ({ action, plan }) => {
    trackFirstUsefulAction('agenda_action_completed');
    return track('agenda_action_completed', { action, plan });
};

export const trackStatsViewed = ({ plan, hasGrades = false }) =>
    track('stats_viewed', { plan, has_grades: Boolean(hasGrades) });

export const trackEquivalenciasChecked = ({ planSource, planTarget }) =>
    track('equivalencias_checked', {
        plan_source: planSource,
        plan_target: planTarget,
    });

export const trackPlanTransitionEvaluated = ({ planSource, planTarget, action }) =>
    track('plan_transition_evaluated', {
        plan_source: planSource,
        plan_target: planTarget,
        action,
    });

export const trackCloudSyncResult = ({ result, resolution = null, origin = 'manual' }) =>
    track('cloud_sync_result', {
        result,
        origin,
        ...(resolution ? { resolution } : {}),
    });

export const trackPwaStatusChanged = ({ state }) =>
    track('pwa_status_changed', { state });

export const trackActiveFeatureTime = ({ route, feature, activeSeconds }) =>
    track('feature_active_time', {
        route: sanitizeAnalyticsPath(route) || '/',
        feature,
        active_seconds: activeSeconds,
    });
