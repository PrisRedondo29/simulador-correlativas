/**
 * Utilidades puras de atribución de tráfico, separación explícita por entorno (`local`, `preview`, `production`)
 * y control multi-dominio para Product Analytics 2.0 (PostHog Cloud EU).
 * Sin dependencias de Firebase para evitar ciclos de importación entre `firebase.js` y `analyticsService.js`.
 */

export const VALID_ANALYTICS_ENVIRONMENTS = Object.freeze(['local', 'preview', 'production']);
export const LOCAL_ANALYTICS_HOSTS = Object.freeze(['localhost', '127.0.0.1']);
export const DEFAULT_PRODUCTION_ANALYTICS_HOSTS = Object.freeze([
    'mi-avance-academico.vercel.app',
    'trayectoria.codesunlu.tech',
]);
export const DEFAULT_ALLOWED_ANALYTICS_HOSTS = DEFAULT_PRODUCTION_ANALYTICS_HOSTS;
export const ATTRIBUTION_STORAGE_KEY = 'unlu_traffic_attribution:v1';

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
const MAX_PARAM_LENGTH = 100;

/**
 * @typedef {'local' | 'preview' | 'production'} AnalyticsEnvironment
 */

/**
 * @typedef {{
 *   app_hostname?: string,
 *   referrer_host?: string,
 *   utm_source?: string,
 *   utm_medium?: string,
 *   utm_campaign?: string,
 *   utm_content?: string,
 *   utm_term?: string,
 * }} TrafficAttribution
 */

/**
 * @typedef {{
 *   allowed: boolean,
 *   environment: AnalyticsEnvironment | null,
 *   hostname: string,
 *   reason:
 *     | 'ok'
 *     | 'test_environment'
 *     | 'missing_or_invalid_environment'
 *     | 'missing_hostname'
 *     | 'environment_host_mismatch'
 *     | 'missing_preview_allowed_hosts'
 *     | 'unauthorized_hostname',
 * }} AnalyticsEnvironmentValidation
 */

/**
 * Normaliza y valida el nombre del entorno analítico.
 * Si falta o no coincide con `local | preview | production`, retorna `null` (fail-safe: nunca asume `production`).
 *
 * @param {string | null | undefined} rawEnvironment
 * @returns {AnalyticsEnvironment | null}
 */
export function normalizeAnalyticsEnvironment(rawEnvironment) {
    if (typeof rawEnvironment !== 'string') return null;
    const normalized = rawEnvironment.trim().toLowerCase();
    return VALID_ANALYTICS_ENVIRONMENTS.includes(/** @type {AnalyticsEnvironment} */ (normalized))
        ? /** @type {AnalyticsEnvironment} */ (normalized)
        : null;
}

/**
 * Parsea una lista separada por comas de hostnames permitidos.
 * @param {string | null | undefined} rawEnv
 * @param {readonly string[]} [fallbackHosts]
 * @returns {string[]}
 */
export function parseAllowedAnalyticsHosts(
    rawEnv,
    fallbackHosts = DEFAULT_PRODUCTION_ANALYTICS_HOSTS,
) {
    if (typeof rawEnv !== 'string' || !rawEnv.trim()) {
        return [...fallbackHosts];
    }
    const parsed = rawEnv
        .split(',')
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean);
    return parsed.length > 0 ? parsed : [...fallbackHosts];
}

/**
 * Evalúa si un hostname coincide con una entrada de `VITE_ANALYTICS_ALLOWED_HOSTS`.
 * Soporta coincidencia exacta o comodín acotado de subdominio/prefijo para despliegues Preview de Vercel
 * (ej. `mi-avance-academico-*.vercel.app`), rechazando comodines globales (`*` o `*.vercel.app`).
 *
 * @param {string} hostname
 * @param {string} pattern
 * @returns {boolean}
 */
function matchesAllowedHostPattern(hostname, pattern) {
    if (!hostname || !pattern) return false;
    if (hostname === pattern) return true;

    if (!pattern.includes('*')) return false;
    // Rechazar comodines demasiado permisivos como '*' o '*.vercel.app' sin prefijo de proyecto
    if (pattern === '*' || pattern === '*.vercel.app' || pattern.startsWith('*.')) {
        return false;
    }

    const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '[a-z0-9-]+');
    const regex = new RegExp(`^${escaped}$`, 'i');
    return regex.test(hostname);
}

/**
 * Valida de forma explícita y fail-safe la combinación de `VITE_ANALYTICS_ENVIRONMENT`,
 * `window.location.hostname` y `VITE_ANALYTICS_ALLOWED_HOSTS`.
 *
 * Reglas:
 * 1. En Vitest / `MODE === 'test'` siempre se desactiva.
 * 2. Si `VITE_ANALYTICS_ENVIRONMENT` falta o es inválido, se desactiva (nunca asume `production`).
 * 3. `local`: solo permite `localhost` o `127.0.0.1` (cualquier puerto de Vite).
 * 4. `preview`: rechaza hosts locales y dominios canónicos de producción; exige coincidencia explícita en `VITE_ANALYTICS_ALLOWED_HOSTS`.
 * 5. `production`: rechaza hosts locales y URLs preview no listadas; exige coincidencia exacta en la lista permitida de producción.
 *
 * @param {{
 *   environment?: string | null | undefined,
 *   hostname?: string | null | undefined,
 *   allowedHostsEnv?: string | null | undefined,
 *   isTestEnv?: boolean,
 * }} [options]
 * @returns {AnalyticsEnvironmentValidation}
 */
export function validateAnalyticsEnvironmentConfig(options = {}) {
    const isTestEnv =
        options.isTestEnv !== undefined
            ? Boolean(options.isTestEnv)
            : import.meta.env.MODE === 'test' || Boolean(import.meta.env.VITEST);

    const normalizedHost = String(options.hostname || '').trim().toLowerCase();
    const environment = normalizeAnalyticsEnvironment(
        options.environment !== undefined
            ? options.environment
            : import.meta.env.VITE_ANALYTICS_ENVIRONMENT,
    );

    if (isTestEnv) {
        return {
            allowed: false,
            environment,
            hostname: normalizedHost,
            reason: 'test_environment',
        };
    }

    if (!environment) {
        return {
            allowed: false,
            environment: null,
            hostname: normalizedHost,
            reason: 'missing_or_invalid_environment',
        };
    }

    if (!normalizedHost) {
        return {
            allowed: false,
            environment,
            hostname: '',
            reason: 'missing_hostname',
        };
    }

    const isLocalHost = LOCAL_ANALYTICS_HOSTS.includes(normalizedHost);

    if (environment === 'local') {
        if (!isLocalHost) {
            return {
                allowed: false,
                environment,
                hostname: normalizedHost,
                reason: 'environment_host_mismatch',
            };
        }
        return {
            allowed: true,
            environment,
            hostname: normalizedHost,
            reason: 'ok',
        };
    }

    if (isLocalHost) {
        return {
            allowed: false,
            environment,
            hostname: normalizedHost,
            reason: 'environment_host_mismatch',
        };
    }

    const rawAllowedHosts =
        options.allowedHostsEnv !== undefined
            ? options.allowedHostsEnv
            : import.meta.env.VITE_ANALYTICS_ALLOWED_HOSTS;

    if (environment === 'preview') {
        if (DEFAULT_PRODUCTION_ANALYTICS_HOSTS.includes(normalizedHost)) {
            return {
                allowed: false,
                environment,
                hostname: normalizedHost,
                reason: 'environment_host_mismatch',
            };
        }
        const explicitPreviewHosts = parseAllowedAnalyticsHosts(rawAllowedHosts, []);
        if (explicitPreviewHosts.length === 0) {
            return {
                allowed: false,
                environment,
                hostname: normalizedHost,
                reason: 'missing_preview_allowed_hosts',
            };
        }
        const matched = explicitPreviewHosts.some((pattern) =>
            matchesAllowedHostPattern(normalizedHost, pattern),
        );
        return {
            allowed: matched,
            environment,
            hostname: normalizedHost,
            reason: matched ? 'ok' : 'unauthorized_hostname',
        };
    }

    // environment === 'production'
    const allowedProductionHosts = parseAllowedAnalyticsHosts(
        rawAllowedHosts,
        DEFAULT_PRODUCTION_ANALYTICS_HOSTS,
    ).filter((host) => !LOCAL_ANALYTICS_HOSTS.includes(host) && !host.includes('*'));

    const isAllowedProd = allowedProductionHosts.includes(normalizedHost);
    return {
        allowed: isAllowedProd,
        environment,
        hostname: normalizedHost,
        reason: isAllowedProd ? 'ok' : 'unauthorized_hostname',
    };
}

/**
 * Verifica si el hostname actual está autorizado para enviar métricas según la configuración de entorno.
 *
 * @param {string | null | undefined} hostname
 * @param {{
 *   environment?: string | null | undefined,
 *   isTestEnv?: boolean,
 *   allowedHostsEnv?: string | null | undefined,
 * }} [options]
 * @returns {boolean}
 */
export function isAnalyticsHostAllowed(hostname, options = {}) {
    return validateAnalyticsEnvironmentConfig({
        hostname,
        environment: options.environment,
        isTestEnv: options.isTestEnv,
        allowedHostsEnv: options.allowedHostsEnv,
    }).allowed;
}

/**
 * Sanitiza una URL conservando origen, pathname y únicamente parámetros UTM permitidos.
 * Elimina tokens, fragmentos hash u otros query params potencialmente sensibles.
 *
 * @param {string | null | undefined} rawUrl
 * @returns {string | null}
 */
export function sanitizeAnalyticsUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
        const parsed = new URL(rawUrl, 'https://mi-avance-academico.vercel.app');
        const safeParams = new URLSearchParams();
        for (const key of UTM_KEYS) {
            const val = parsed.searchParams.get(key);
            if (typeof val === 'string' && val.trim()) {
                safeParams.set(key, val.trim().slice(0, MAX_PARAM_LENGTH));
            }
        }
        const query = safeParams.toString();
        return `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ''}`;
    } catch {
        return null;
    }
}

/**
 * Extrae el hostname externo de `document.referrer`, ignorando referencias vacías, inválidas o del mismo dominio.
 * @param {string | null | undefined} referrer
 * @param {string | null | undefined} [currentHostname]
 * @returns {string | null}
 */
export function extractReferrerHost(referrer, currentHostname = '') {
    if (!referrer || typeof referrer !== 'string') return null;
    try {
        const parsed = new URL(referrer);
        const refHost = parsed.hostname.trim().toLowerCase();
        const ownHost = String(currentHostname || '').trim().toLowerCase();
        if (!refHost || (ownHost && refHost === ownHost)) return null;
        return refHost.slice(0, MAX_PARAM_LENGTH);
    } catch {
        return null;
    }
}

/**
 * @param {string} search
 * @returns {Partial<TrafficAttribution>}
 */
function parseUtmParams(search) {
    /** @type {Partial<TrafficAttribution>} */
    const found = {};
    if (!search || typeof search !== 'string') return found;
    const params = new URLSearchParams(search);
    for (const key of UTM_KEYS) {
        const raw = params.get(key);
        if (typeof raw === 'string' && raw.trim()) {
            found[key] = raw.trim().slice(0, MAX_PARAM_LENGTH);
        }
    }
    return found;
}

/**
 * @param {Storage | null | undefined} storage
 * @returns {TrafficAttribution | null}
 */
function readStoredAttribution(storage) {
    if (!storage) return null;
    try {
        const raw = storage.getItem(ATTRIBUTION_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * @param {Storage | null | undefined} storage
 * @param {TrafficAttribution} data
 */
function writeStoredAttribution(storage, data) {
    if (!storage) return;
    try {
        storage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(data));
    } catch {
        // Ignorar errores de cuota o sessionStorage bloqueado
    }
}

/**
 * Captura y persiste los parámetros UTM y el referrer externo en `sessionStorage` para no perderlos
 * al navegar entre rutas internas de la SPA.
 *
 * @param {{
 *   search?: string,
 *   referrer?: string,
 *   hostname?: string,
 *   storage?: Storage | null,
 * }} [options]
 * @returns {TrafficAttribution}
 */
export function captureTrafficAttribution(options = {}) {
    const hasWindow = typeof window !== 'undefined';
    const search =
        options.search !== undefined
            ? options.search
            : hasWindow
              ? window.location?.search ?? ''
              : '';
    const referrer =
        options.referrer !== undefined
            ? options.referrer
            : typeof document !== 'undefined'
              ? document.referrer ?? ''
              : '';
    const rawHost =
        options.hostname !== undefined
            ? options.hostname
            : hasWindow
              ? window.location?.hostname ?? ''
              : '';
    const appHostname = String(rawHost || '').trim().toLowerCase().slice(0, MAX_PARAM_LENGTH);

    /** @type {Storage | null} */
    let storage = options.storage !== undefined ? options.storage : null;
    if (options.storage === undefined && hasWindow) {
        try {
            storage = window.sessionStorage ?? null;
        } catch {
            storage = null;
        }
    }

    const utmParams = parseUtmParams(search);
    const hasUtms = Object.keys(utmParams).length > 0;
    const referrerHost = extractReferrerHost(referrer, appHostname);
    const existing = readStoredAttribution(storage);

    /** @type {TrafficAttribution} */
    let resolved;
    if (hasUtms) {
        resolved = {
            ...(appHostname ? { app_hostname: appHostname } : {}),
            ...(referrerHost
                ? { referrer_host: referrerHost }
                : existing?.referrer_host
                  ? { referrer_host: existing.referrer_host }
                  : {}),
            ...utmParams,
        };
        writeStoredAttribution(storage, resolved);
    } else if (existing) {
        resolved = {
            ...existing,
            ...(appHostname ? { app_hostname: appHostname } : {}),
        };
    } else {
        resolved = {
            ...(appHostname ? { app_hostname: appHostname } : {}),
            ...(referrerHost ? { referrer_host: referrerHost } : {}),
        };
        writeStoredAttribution(storage, resolved);
    }

    return resolved;
}

/**
 * Devuelve un objeto compacto con los parámetros de origen y hostname listos para enviar en eventos.
 * @param {Parameters<typeof captureTrafficAttribution>[0]} [options]
 * @returns {Record<string, string>}
 */
export function getTrafficAttributionParams(options = {}) {
    const attribution = captureTrafficAttribution(options);
    /** @type {Record<string, string>} */
    const compact = {};
    for (const [key, val] of Object.entries(attribution)) {
        if (typeof val === 'string' && val.trim()) {
            compact[key] = val.trim();
        }
    }
    return compact;
}
