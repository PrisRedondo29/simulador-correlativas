/**
 * Utilidades puras de atribución de tráfico, separación explícita por entorno (`local`, `preview`, `production`),
 * sanitización centralizada de URLs/rutas/referrers y control multi-dominio para Product Analytics 2.0 (PostHog).
 * Sin dependencias de Firebase para evitar ciclos de importación entre `firebase.js` y `analyticsService.js`.
 */

import { getRouteSeo } from '../config/routeSeo';

export const VALID_ANALYTICS_ENVIRONMENTS = Object.freeze(['local', 'preview', 'production']);
export const LOCAL_ANALYTICS_HOSTS = Object.freeze(['localhost', '127.0.0.1']);
export const DEFAULT_PRODUCTION_ANALYTICS_HOSTS = Object.freeze([
    'mi-avance-academico.vercel.app',
    'trayectoria.codesunlu.tech',
]);
export const DEFAULT_ALLOWED_ANALYTICS_HOSTS = DEFAULT_PRODUCTION_ANALYTICS_HOSTS;
export const ATTRIBUTION_STORAGE_KEY = 'unlu_traffic_attribution:v1';
export const POSTHOG_DIRECT_REFERRER = '$direct';

export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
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
 * Sanitiza un valor de parámetro UTM descartando correos electrónicos, JWTs o tokens infiltrados.
 * @param {string | null | undefined} rawVal
 * @returns {string | null}
 */
export function sanitizeUtmValue(rawVal) {
    if (typeof rawVal !== 'string') return null;
    const value = rawVal.trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,49}$/i.test(value)) return null;
    if (!/[a-z]/i.test(value) || /\d{6,}|[a-z0-9]{24,}/i.test(value)) return null;
    return value;
}

/**
 * Sanitiza una ruta (`$pathname`, `page_path`, `route`, `$session_entry_pathname`, `$initial_pathname`).
 * Solo conserva rutas públicas del catálogo de navegación.
 *
 * @param {string | null | undefined} rawPath
 * @returns {string | null}
 */
export function sanitizeAnalyticsPath(rawPath) {
    if (typeof rawPath !== 'string') return null;
    const path = rawPath.trim().split(/[?#]/, 1)[0];
    if (!path.startsWith('/') || path.startsWith('//')) return null;
    const normalized = path.replace(/\/+$/, '') || '/';
    return getRouteSeo(normalized).robots === 'index, follow' ? normalized : '/404';
}

/**
 * Sanitiza una URL de navegación (`$current_url`, `$session_entry_url`, `$initial_current_url`)
 * conservando origen, pathname sanitizado y únicamente parámetros UTM válidos.
 * Elimina tokens, correos, DNI, legajos, búsquedas, fragmentos hash y cualquier otro query param.
 *
 * @param {string | null | undefined} rawUrl
 * @returns {string | null}
 */
export function sanitizeAnalyticsUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl.trim())) return null;
    try {
        const parsed = new URL(rawUrl);
        const safePath = sanitizeAnalyticsPath(parsed.pathname) || '/404';
        const query = new URLSearchParams(parseUtmParams(parsed.search)).toString();
        return `${parsed.origin}${safePath}${query ? `?${query}` : ''}`;
    } catch {
        return null;
    }
}

/**
 * Sanitiza una URL de referencia (`$referrer`, `$session_entry_referrer`, `$initial_referrer`, `referrer_url`).
 * Preserva el marcador especial `$direct` de PostHog.
 * Conserva el origen para atribución. El pathname del sitio referente puede incluir datos personales.
 *
 * @param {string | null | undefined} rawReferrer
 * @returns {string | null}
 */
export function sanitizeAnalyticsReferrer(rawReferrer) {
    if (!rawReferrer || typeof rawReferrer !== 'string') return null;
    const trimmed = rawReferrer.trim();
    if (!trimmed) return null;
    if (trimmed === POSTHOG_DIRECT_REFERRER) return POSTHOG_DIRECT_REFERRER;

    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        return `${parsed.origin}/`;
    } catch {
        return null;
    }
}

/**
 * Sanitiza un dominio referente (`$referring_domain`, `$session_entry_referring_domain`, `$initial_referring_domain`, `referrer_host`).
 * Preserva `$direct` y devuelve únicamente el hostname en minúsculas sin puerto, credenciales ni ruta.
 *
 * @param {string | null | undefined} rawDomain
 * @returns {string | null}
 */
export function sanitizeReferringDomain(rawDomain) {
    if (!rawDomain || typeof rawDomain !== 'string') return null;
    const trimmed = rawDomain.trim();
    if (!trimmed) return null;
    if (trimmed === POSTHOG_DIRECT_REFERRER) return POSTHOG_DIRECT_REFERRER;

    try {
        const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
        if (!['http:', 'https:'].includes(parsed.protocol)) return null;
        const host = parsed.hostname.trim().toLowerCase();
        return host ? host.slice(0, MAX_PARAM_LENGTH) : null;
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
    if (referrer.trim() === POSTHOG_DIRECT_REFERRER) return null;
    try {
        const parsed = new URL(referrer);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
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
        const safeVal = sanitizeUtmValue(params.get(key));
        if (safeVal) {
            found[key] = safeVal;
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
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        const referrerHost = sanitizeReferringDomain(parsed.referrer_host);
        return {
            ...(referrerHost ? { referrer_host: referrerHost } : {}),
            ...parseUtmParams(new URLSearchParams(
                UTM_KEYS.flatMap((key) => typeof parsed[key] === 'string' ? [[key, parsed[key]]] : []),
            ).toString()),
        };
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
