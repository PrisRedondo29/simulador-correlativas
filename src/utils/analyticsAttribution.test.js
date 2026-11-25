import { describe, it, expect } from 'vitest';
import {
    ATTRIBUTION_STORAGE_KEY,
    captureTrafficAttribution,
    extractReferrerHost,
    getTrafficAttributionParams,
    isAnalyticsHostAllowed,
    normalizeAnalyticsEnvironment,
    parseAllowedAnalyticsHosts,
    sanitizeAnalyticsUrl,
    validateAnalyticsEnvironmentConfig,
} from './analyticsAttribution';

function createMemoryStorage() {
    const map = new Map();
    return {
        getItem: (key) => (map.has(key) ? map.get(key) : null),
        setItem: (key, val) => {
            map.set(key, String(val));
        },
        removeItem: (key) => {
            map.delete(key);
        },
        clear: () => map.clear(),
        key: (index) => Array.from(map.keys())[index] ?? null,
        get length() {
            return map.size;
        },
    };
}

describe('analyticsAttribution - separación de entornos PostHog, hostnames y persistencia UTM SPA', () => {
    it('valida entorno local únicamente para localhost y 127.0.0.1 (cualquier puerto)', () => {
        expect(normalizeAnalyticsEnvironment('local')).toBe('local');
        expect(normalizeAnalyticsEnvironment(' LOCAL ')).toBe('local');

        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'local',
                hostname: 'localhost',
                isTestEnv: false,
            }),
        ).toEqual({
            allowed: true,
            environment: 'local',
            hostname: 'localhost',
            reason: 'ok',
        });

        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'local',
                hostname: '127.0.0.1',
                isTestEnv: false,
            }),
        ).toEqual({
            allowed: true,
            environment: 'local',
            hostname: '127.0.0.1',
            reason: 'ok',
        });

        // Discrepancia: entorno local pero corriendo en dominio productivo o preview
        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'local',
                hostname: 'mi-avance-academico.vercel.app',
                isTestEnv: false,
            }),
        ).toMatchObject({
            allowed: false,
            reason: 'environment_host_mismatch',
        });
    });

    it('valida entorno preview solo en hostnames preview autorizados y bloquea localhost o producción', () => {
        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'preview',
                hostname: 'simulador-correlativas-git-dev-priscila.vercel.app',
                allowedHostsEnv: 'simulador-correlativas-git-dev-priscila.vercel.app',
                isTestEnv: false,
            }),
        ).toEqual({
            allowed: true,
            environment: 'preview',
            hostname: 'simulador-correlativas-git-dev-priscila.vercel.app',
            reason: 'ok',
        });

        // Soporta patrón acotado con prefijo del proyecto pero rechaza comodín global *.vercel.app
        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'preview',
                hostname: 'mi-avance-academico-git-dev-team.vercel.app',
                allowedHostsEnv: 'mi-avance-academico-*.vercel.app',
                isTestEnv: false,
            }).allowed,
        ).toBe(true);

        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'preview',
                hostname: 'otro-proyecto.vercel.app',
                allowedHostsEnv: '*.vercel.app',
                isTestEnv: false,
            }),
        ).toMatchObject({
            allowed: false,
            reason: 'unauthorized_hostname',
        });

        // Preview sin VITE_ANALYTICS_ALLOWED_HOSTS se desactiva por seguridad
        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'preview',
                hostname: 'mi-avance-academico-git-dev.vercel.app',
                allowedHostsEnv: '',
                isTestEnv: false,
            }),
        ).toMatchObject({
            allowed: false,
            reason: 'missing_preview_allowed_hosts',
        });

        // Preview nunca puede ejecutarse sobre localhost ni sobre el dominio canónico de producción
        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'preview',
                hostname: 'localhost',
                allowedHostsEnv: 'localhost',
                isTestEnv: false,
            }),
        ).toMatchObject({
            allowed: false,
            reason: 'environment_host_mismatch',
        });

        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'preview',
                hostname: 'mi-avance-academico.vercel.app',
                allowedHostsEnv: 'mi-avance-academico.vercel.app',
                isTestEnv: false,
            }),
        ).toMatchObject({
            allowed: false,
            reason: 'environment_host_mismatch',
        });
    });

    it('valida entorno production únicamente en dominios productivos autorizados y rechaza localhost o URLs preview', () => {
        expect(parseAllowedAnalyticsHosts('')).toEqual([
            'mi-avance-academico.vercel.app',
            'trayectoria.codesunlu.tech',
        ]);

        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'production',
                hostname: 'mi-avance-academico.vercel.app',
                allowedHostsEnv: '',
                isTestEnv: false,
            }),
        ).toEqual({
            allowed: true,
            environment: 'production',
            hostname: 'mi-avance-academico.vercel.app',
            reason: 'ok',
        });

        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'production',
                hostname: 'trayectoria.codesunlu.tech',
                allowedHostsEnv: '',
                isTestEnv: false,
            }).allowed,
        ).toBe(true);

        // Un despliegue Preview de Vercel con VITE_ANALYTICS_ENVIRONMENT=production mal configurado es bloqueado
        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'production',
                hostname: 'mi-avance-academico-git-dev-user.vercel.app',
                allowedHostsEnv: '',
                isTestEnv: false,
            }),
        ).toMatchObject({
            allowed: false,
            reason: 'unauthorized_hostname',
        });

        // Localhost nunca puede enviar eventos etiquetados como production aunque figure en allowedHostsEnv
        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'production',
                hostname: 'localhost',
                allowedHostsEnv: 'localhost,mi-avance-academico.vercel.app',
                isTestEnv: false,
            }),
        ).toMatchObject({
            allowed: false,
            reason: 'environment_host_mismatch',
        });
    });

    it('desactiva analítica de forma fail-safe ante entorno ausente, inválido o ejecución en Vitest', () => {
        expect(normalizeAnalyticsEnvironment('')).toBeNull();
        expect(normalizeAnalyticsEnvironment('staging')).toBeNull();
        expect(normalizeAnalyticsEnvironment(null)).toBeNull();

        expect(
            validateAnalyticsEnvironmentConfig({
                environment: '',
                hostname: 'mi-avance-academico.vercel.app',
                isTestEnv: false,
            }),
        ).toMatchObject({
            allowed: false,
            environment: null,
            reason: 'missing_or_invalid_environment',
        });

        expect(
            validateAnalyticsEnvironmentConfig({
                environment: 'production-typo',
                hostname: 'mi-avance-academico.vercel.app',
                isTestEnv: false,
            }),
        ).toMatchObject({
            allowed: false,
            environment: null,
            reason: 'missing_or_invalid_environment',
        });

        // En Vitest (isTestEnv por defecto) bloquea siempre
        expect(
            isAnalyticsHostAllowed('mi-avance-academico.vercel.app', {
                environment: 'production',
            }),
        ).toBe(false);
    });

    it('sanitiza URLs eliminando query params arbitrarios y hashes pero conservando UTMs', () => {
        expect(
            sanitizeAnalyticsUrl(
                'https://mi-avance-academico.vercel.app/mis-materias?token=secret123&utm_source=ig&dni=12345678#hash',
            ),
        ).toBe('https://mi-avance-academico.vercel.app/mis-materias?utm_source=ig');
    });

    it('extrae referrer externo excluyendo autoreferencias o URLs inválidas', () => {
        expect(
            extractReferrerHost('https://priscila-redondo.netlify.app/cv', 'mi-avance-academico.vercel.app'),
        ).toBe('priscila-redondo.netlify.app');
        expect(
            extractReferrerHost(
                'https://mi-avance-academico.vercel.app/inicio',
                'mi-avance-academico.vercel.app',
            ),
        ).toBeNull();
        expect(extractReferrerHost('not-a-valid-url', 'mi-avance-academico.vercel.app')).toBeNull();
    });

    it('conserva UTMs y referrer en sessionStorage al navegar internamente y actualiza si llega una campaña nueva', () => {
        const storage = createMemoryStorage();

        const landing = getTrafficAttributionParams({
            search: '?utm_source=portfolio&utm_medium=referral&utm_campaign=lanzamiento',
            referrer: 'https://priscila-redondo.netlify.app/',
            hostname: 'mi-avance-academico.vercel.app',
            storage,
        });

        expect(landing).toEqual({
            app_hostname: 'mi-avance-academico.vercel.app',
            referrer_host: 'priscila-redondo.netlify.app',
            utm_source: 'portfolio',
            utm_medium: 'referral',
            utm_campaign: 'lanzamiento',
        });

        // Navegación interna SPA ya sin query string ni referrer nuevo: preserva atribución inicial
        const internalNav = getTrafficAttributionParams({
            search: '',
            referrer: '',
            hostname: 'mi-avance-academico.vercel.app',
            storage,
        });
        expect(internalNav).toEqual(landing);

        // Si el usuario vuelve a entrar con otra etiqueta UTM explícita, actualiza la sesión
        const updated = captureTrafficAttribution({
            search: '?utm_source=codes&utm_medium=qr',
            referrer: '',
            hostname: 'mi-avance-academico.vercel.app',
            storage,
        });
        expect(updated.utm_source).toBe('codes');
        expect(updated.utm_medium).toBe('qr');
        expect(updated.referrer_host).toBe('priscila-redondo.netlify.app');
        expect(JSON.parse(storage.getItem(ATTRIBUTION_STORAGE_KEY))).toEqual(updated);
    });
});
