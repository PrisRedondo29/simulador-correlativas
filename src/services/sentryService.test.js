// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import storageRepository, { STORAGE_KEYS } from './storageRepository';
import { CURRENT_RELEASE_VERSION } from '../config/releaseNotes';
import {
    __resetSentryStateForTests,
    __setSentryTestOverrides,
    SENTRY_SESSION_MAX_EVENTS,
    SENTRY_THROTTLE_MAX_PER_WINDOW,
    canRunDiagnostics,
    captureDiagnosticError,
    createConsentGatedTransportFactory,
    ensureSentryInitialized,
    handleSentryBeforeSend,
    sanitizeDebugMeta,
    sanitizeDiagnosticComponentStack,
    sanitizeDiagnosticMessage,
    sanitizeStackFilename,
    sanitizeStackFunctionName,
    stopDiagnostics,
    syncDiagnosticsConsentState,
} from './sentryService';
import {
    __resetAnalyticsStateForTests,
    __setAnalyticsTestOverrides,
    getAnalyticsConsent,
    syncAnalyticsAuthUser,
    trackPageView,
} from './analyticsService';
import {
    acceptAllPrivacyConsent,
    getPrivacyConsentState,
    isPrivacyConsentBannerPending,
    setPrivacyCategoryConsent,
} from './privacyConsentService';

function createFakeSentry() {
    let beforeSendFn = null;
    let transportInstance = null;
    const options = { enabled: true };
    const sent = [];
    const networkEnvelopes = [];

    const client = {
        getOptions: vi.fn(() => options),
        close: vi.fn(() => {
            options.enabled = false;
            return Promise.resolve(true);
        }),
    };

    const sdk = {
        sent,
        networkEnvelopes,
        client,
        makeFetchTransport: vi.fn((transportOpts, customFetch) => ({
            send: async (envelope) => {
                const res = await customFetch(transportOpts?.url || 'https://ingest.us.sentry.io/api/1/envelope/', {
                    method: 'POST',
                    body: JSON.stringify(envelope),
                });
                if (res.status === 200 && res.headers?.get('x-sentry-transmitted') === '1') {
                    networkEnvelopes.push(envelope);
                }
                return { statusCode: res.status };
            },
            flush: vi.fn(() => Promise.resolve(true)),
        })),
        globalHandlersIntegration: vi.fn((opts) => ({ name: 'GlobalHandlers', opts })),
        dedupeIntegration: vi.fn(() => ({ name: 'Dedupe' })),
        linkedErrorsIntegration: vi.fn(() => ({ name: 'LinkedErrors' })),
        getClient: vi.fn(() => client),
        init: vi.fn((config) => {
            options.enabled = true;
            beforeSendFn = config.beforeSend;
            client.captureException = (err, hint, ctx) => sdk.processException(err, ctx, hint);
            client.captureEvent = vi.fn();
            client.captureMessage = vi.fn();
            config.integrations.forEach((integration) => integration.setup?.(client));
            if (typeof config.transport === 'function') {
                transportInstance = config.transport({
                    url: 'https://o1.ingest.us.sentry.io/api/1/envelope/',
                });
            }
            return client;
        }),
        getTransport: () => transportInstance,
        captureException: vi.fn((err, captureContext) => client.captureException(err, {}, captureContext)),
        processException: vi.fn((err, captureContext, captureHint) => {
            if (!beforeSendFn || !options.enabled) return;
            const hint = {
                ...captureHint,
                originalException: err,
                attachments: [
                    {
                        filename: 'analitico_saweb_secreto.pdf',
                        data: 'DNI 42123456 Juan Ignacio Perez',
                    },
                ],
            };
            const rawEvent = {
                event_id: (sent.length + 1).toString(16).padStart(32, '0'),
                timestamp: Date.now() / 1000,
                platform: 'javascript',
                level: captureContext?.level || 'error',
                tags: { ...(captureContext?.tags || {}) },
                extra: { ...(captureContext?.extra || {}) },
                user: {
                    id: 'firebase-uid-secret-12345',
                    email: 'alumno.secreto@unlu.edu.ar',
                    username: 'Juan Ignacio Perez',
                    ip_address: '190.10.20.30',
                },
                breadcrumbs: [
                    {
                        category: 'ui.click',
                        message: 'input[name="dni"][value="42123456"] nota=9',
                    },
                ],
                contexts: {
                    device: { name: 'PC de Juan' },
                    customAcademic: { legajo: '154321', promedio: 8.75, materias: ['11071'] },
                },
                debug_meta: {
                    images: [
                        {
                            type: 'sourcemap',
                            code_file:
                                'http://localhost:5173/src/pages/Simulador.jsx?token=abc#hash',
                            debug_id: '12345678-1234-4234-8234-1234567890ab',
                        },
                        {
                            type: 'invalid_type',
                            code_file: 'C:\\Users\\Priscila\\secret.txt',
                            debug_id: 'not-a-uuid',
                        },
                    ],
                },
                request: {
                    url: window.location.href,
                    query_string: 'dni=42123456&token=eyJhbGciOiJIUzI1NiJ9.eyJ1aWQiOiIxMjMifQ.sig',
                    cookies: 'session=secret_cookie_123',
                    headers: {
                        Authorization: 'Bearer secret_jwt_token',
                        Cookie: 'session=secret_cookie_123',
                    },
                    data: { rawSawebText: 'ANALITICO COMPLETO DNI 42123456 NOTA 10' },
                },
                exception: {
                    values: [
                        {
                            type: err?.name || 'Error',
                            value: err?.message || String(err),
                            mechanism: { type: 'generic', handled: true },
                            stacktrace: {
                                frames: [
                                    {
                                        filename:
                                            'http://localhost:5173/src/pages/Simulador.jsx?token=abc#hash',
                                        abs_path:
                                            'http://localhost:5173/src/pages/Simulador.jsx?token=abc#hash',
                                        function: 'calcularAvance',
                                        lineno: 42,
                                        colno: 15,
                                        in_app: true,
                                        vars: {
                                            dni: '42123456',
                                            legajo: '154321',
                                            notaFinal: 10,
                                            agendaBitacora: 'Reunión privada de estudio',
                                        },
                                    },
                                ],
                            },
                        },
                    ],
                },
                sdk: {
                    name: 'sentry.javascript.react',
                    version: '11.20.0',
                },
            };

            const sanitized = beforeSendFn(rawEvent, hint);
            if (sanitized && hint.attachments.length === 0) {
                sent.push(sanitized);
            }
        }),
    };

    return sdk;
}

function createFakePostHogWithIdentity() {
    let distinctId = 'anon-0';
    let userId;
    let beforeSend;
    const sent = [];
    const client = {
        sent,
        init: vi.fn((_k, cfg) => {
            beforeSend = cfg.before_send;
            return client;
        }),
        capture: vi.fn((event, properties) => {
            const res = beforeSend?.({
                event,
                properties: {
                    distinct_id: distinctId,
                    ...(userId ? { $user_id: userId } : {}),
                    $is_identified: Boolean(userId),
                    $session_id: 's1',
                    ...properties,
                },
            });
            if (res) sent.push(res);
        }),
        identify: vi.fn((uid, props) => {
            const prev = distinctId;
            distinctId = uid;
            userId = uid;
            client.capture('$identify', { $anon_distinct_id: prev, $set: props });
        }),
        reset: vi.fn(() => {
            distinctId = 'anon-reset';
            userId = undefined;
        }),
        get_distinct_id: () => distinctId,
        get_property: (k) => (k === '$user_id' ? userId : undefined),
        _isIdentified: () => Boolean(userId),
        has_opted_out_capturing: () => false,
        opt_out_capturing: vi.fn(),
        opt_in_capturing: vi.fn(),
    };
    return client;
}

describe('Auditoría focalizada TRA-25 (SE-01 a SE-06): Consentimiento modular y Sentry', () => {
    let fakeSentry;
    let loadSentryMock;
    let fakePostHog;
    let loadPostHogMock;

    beforeEach(() => {
        window.localStorage.clear();
        window.sessionStorage.clear();
        document.head.innerHTML = '<script type="application/json" id="unlu-diagnostic-assets">' +
            JSON.stringify({
                '/src/pages/Simulador.jsx': '12345678-1234-4234-8234-1234567890ab',
                '/assets/index-123.js': null,
                '/assets/vendor-ui-123.js': 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            }) + '</script>';
        window.location.href = 'http://localhost:5173/simulador?dni=42123456&token=secreto#fragmento';
        __resetSentryStateForTests();
        __resetAnalyticsStateForTests();

        fakeSentry = createFakeSentry();
        loadSentryMock = vi.fn(async () => fakeSentry);
        __setSentryTestOverrides({
            loadSentry: loadSentryMock,
            getEnv: () => ({
                sentryDsn: 'https://public@o1.ingest.us.sentry.io/1',
                environment: 'local',
                allowedHostsEnv: 'localhost,127.0.0.1',
                release: `mi-avance-academico@${CURRENT_RELEASE_VERSION}`,
                isTestEnv: false,
            }),
        });

        fakePostHog = createFakePostHogWithIdentity();
        loadPostHogMock = vi.fn(async () => ({ default: fakePostHog }));
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: 'local',
                allowedHostsEnv: 'localhost,127.0.0.1',
                deploymentBranch: 'dev',
                deploymentCommit: 'abc1234',
                isTestEnv: false,
            }),
        });
        syncAnalyticsAuthUser(null);
    });

    afterEach(() => {
        __setSentryTestOverrides(null);
        __resetSentryStateForTests();
        __setAnalyticsTestOverrides(null);
        __resetAnalyticsStateForTests();
        vi.restoreAllMocks();
    });

    it('usuario nuevo sin consentimiento: no carga ni inicializa Sentry ni PostHog ni reenvía errores previos tras aceptar', async () => {
        expect(isPrivacyConsentBannerPending()).toBe(true);
        expect(canRunDiagnostics()).toBe(false);

        const capturedBefore = await captureDiagnosticError({
            error: new TypeError('Error previo al consentimiento'),
            errorCode: 'ui/error-boundary',
            route: '/simulador',
        });

        expect(capturedBefore).toBe(false);
        expect(loadSentryMock).not.toHaveBeenCalled();
        expect(fakeSentry.init).not.toHaveBeenCalled();
        expect(fakeSentry.sent).toHaveLength(0);

        await setPrivacyCategoryConsent('diagnostics', 'accepted');
        expect(loadSentryMock).toHaveBeenCalledTimes(1);
        expect(fakeSentry.init).toHaveBeenCalledTimes(1);
        expect(fakeSentry.sent).toHaveLength(0);
    });

    it('SE-05: migración v1 -> v2 exige renovación informada si v1 era accepted, respeta rejected y preserva identidad/atribución en PostHog tras renovar', async () => {
        // 1. v1 = accepted -> requiere renovación en v2.0.0 (no inicializa Sentry ni PostHog)
        window.localStorage.setItem(STORAGE_KEYS.ANALYTICS_CONSENT, 'accepted');
        window.location.href = 'http://localhost:5173/simulador?utm_source=instagram&utm_campaign=ingreso2026';

        expect(isPrivacyConsentBannerPending()).toBe(true);
        expect(getAnalyticsConsent()).toBe('pending');
        expect(canRunDiagnostics()).toBe(false);

        syncAnalyticsAuthUser('uid-estudiante-1');
        await trackPageView({ path: '/simulador' });
        expect(loadPostHogMock).not.toHaveBeenCalled();
        expect(loadSentryMock).not.toHaveBeenCalled();

        // 2. El usuario renueva aceptando ambas categorías en v2.0.0 -> PostHog identifica con uid y conserva UTMs
        await acceptAllPrivacyConsent();
        expect(window.localStorage.getItem(STORAGE_KEYS.ANALYTICS_CONSENT)).toBeNull();
        expect(fakePostHog.identify).toHaveBeenCalledWith(
            'uid-estudiante-1',
            expect.objectContaining({
                auth_state: 'authenticated',
                has_google_account: true,
            }),
        );
        const pageview = fakePostHog.sent.find((e) => e.event === '$pageview');
        expect(pageview?.properties).toMatchObject({
            distinct_id: 'uid-estudiante-1',
            $user_id: 'uid-estudiante-1',
            auth_state: 'authenticated',
            page_path: '/simulador',
            utm_source: 'instagram',
            utm_campaign: 'ingreso2026',
        });

        // 3. Si v1 = rejected -> respeta rechazo previo para ambas categorías
        window.localStorage.clear();
        window.localStorage.setItem(STORAGE_KEYS.ANALYTICS_CONSENT, 'rejected');
        expect(isPrivacyConsentBannerPending()).toBe(false);
        expect(getPrivacyConsentState().categories).toEqual({
            analytics: 'rejected',
            diagnostics: 'rejected',
        });
    });

    it('SE-01: revocación durante importación dinámica, durante procesamiento, en cola de transporte, desde otra pestaña y re-aceptación sin listeners duplicados', async () => {
        // A. Revocación mientras import('@sentry/react') sigue en vuelo
        let resolveDynamicImport;
        loadSentryMock.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolveDynamicImport = resolve;
                }),
        );

        const pendingAccept = setPrivacyCategoryConsent('diagnostics', 'accepted');
        await vi.waitFor(() => expect(resolveDynamicImport).toBeTypeOf('function'));

        // Revocamos antes de que termine de cargar el chunk
        await setPrivacyCategoryConsent('diagnostics', 'rejected');
        resolveDynamicImport(fakeSentry);
        await pendingAccept;

        // El cliente debe haber quedado deshabilitado (`options.enabled === false`) y sin enviar eventos
        expect(fakeSentry.init).not.toHaveBeenCalled();
        expect(fakeSentry.sent).toHaveLength(0);

        // B. Re-aceptación y múltiples ciclos accept -> reject -> accept sin duplicar init ni listeners storage
        const addListenerSpy = vi.spyOn(window, 'addEventListener');
        for (let cycle = 0; cycle < 4; cycle++) {
            await setPrivacyCategoryConsent('diagnostics', 'accepted');
            expect(fakeSentry.client.getOptions().enabled).toBe(true);
            await setPrivacyCategoryConsent('diagnostics', 'rejected');
            expect(fakeSentry.client.getOptions().enabled).toBe(false);
        }

        // sdk.init solo se llamó 1 vez en toda la sesión (reutiliza cliente y evita duplicar globalHandlers)
        expect(fakeSentry.init).toHaveBeenCalledTimes(1);
        const storageListenerCalls = addListenerSpy.mock.calls.filter(([ev]) => ev === 'storage');
        expect(storageListenerCalls.length).toBe(0); // Ya estaba adjunto una única vez

        // C. Reactivamos y verificamos que un evento nuevo sí se procesa
        await setPrivacyCategoryConsent('diagnostics', 'accepted');
        const okAfterReaccept = await captureDiagnosticError({
            error: new TypeError('Error tras reaceptar'),
            errorCode: 'sync/load-failed',
            route: '/simulador',
        });
        expect(okAfterReaccept).toBe(true);
        expect(fakeSentry.sent).toHaveLength(1);

        // D. Revocación durante el procesamiento (en beforeSend) o en la barrera de transporte
        const rawFetchSpy = vi.fn(async () => new Response('', { status: 200, headers: { 'x-sentry-transmitted': '1' } }));
        vi.stubGlobal('fetch', rawFetchSpy);

        let deferredSendTask = null;
        const bufferedSdk = {
            makeFetchTransport: (opts, gatedFetch) => ({
                send: (env) => {
                    // Simula que el evento pasó beforeSend y quedó encolado en el PromiseBuffer del transporte
                    deferredSendTask = () => gatedFetch(opts.url, { method: 'POST', body: JSON.stringify(env) });
                    return Promise.resolve({ statusCode: 200 });
                },
                flush: () => Promise.resolve(true),
            }),
        };

        const transportFactory = createConsentGatedTransportFactory(bufferedSdk);
        const transport = transportFactory({ url: 'https://o1.ingest.us.sentry.io/api/1/envelope/' });

        // Encolamos un envelope mientras diagnostics está activo
        const queuedEvent = handleSentryBeforeSend({
            event_id: 'a'.repeat(32), message: 'queued synthetic error', tags: { error_code: 'sync/failed' },
        });
        expect(queuedEvent).not.toBeNull();
        await transport.send([{ event_id: queuedEvent.event_id }, [[{ type: 'event' }, queuedEvent]]]);
        expect(deferredSendTask).toBeTypeOf('function');

        // Antes de que el buffer ejecute el fetch de red, el usuario revoca desde otra pestaña
        storageRepository.setDiagnosticsConsent('rejected', { silent: true });
        window.dispatchEvent(
            new StorageEvent('storage', {
                key: STORAGE_KEYS.PRIVACY_CONSENT,
                newValue: JSON.stringify(storageRepository.getPrivacyConsent()),
            }),
        );

        // Cuando el buffer intenta drenar la tarea pendiente, la barrera de transporte bloquea el fetch real
        await setPrivacyCategoryConsent('diagnostics', 'accepted');
        await deferredSendTask();
        expect(rawFetchSpy).not.toHaveBeenCalled();
    });

    it('SE-02 y SE-03: sanitización por catálogo cerrado (sin texto libre, nombres, legajos sin prefijo, materias ni SAWeb), eliminación de attachments y preservación de debug_meta.images', async () => {
        await setPrivacyCategoryConsent('diagnostics', 'accepted');

        // Error con datos sintéticos que NO tienen prefijos "dni=" o "legajo=" (nombre propio, legajo 6 dígitos suelto, materia, texto SAWeb)
        const freeTextSensitiveError = new TypeError(
            'Juan Ignacio Perez 154321 11071 Introducción a la Programación Aprobado Diez (10) Acta 9876 Folio 54 Certificado Analítico SAWeb UNLu',
        );

        await captureDiagnosticError({
            error: freeTextSensitiveError,
            errorCode: 'sync/upload-failed',
            route: '/mis-materias?dni=42123456&nota=10#privado',
            componentStack:
                '\n    in MateriaCard (at C:\\Users\\Priscila\\proyecto\\src\\MateriaCard.jsx:20)\n    in MisMateriasPage (created by Juan Ignacio Perez 154321)',
            context: {
                scope: 'sync',
                offline: false,
                retries: 3,
                source: 'cloud-sync',
                action: 'upload-snapshot',
                dni: '42123456',
                legajo: '154321',
                nombre: 'Juan Ignacio Perez',
                materia: '11071 Introducción a la Programación',
                notaFinal: 10,
                rawText: 'ANALITICO SAWEB PRIVADO',
            },
        });

        expect(fakeSentry.sent).toHaveLength(1);
        const sentEvent = fakeSentry.sent[0];

        // 1. El mensaje de excepción es estático de catálogo cerrado (cero texto libre del error)
        expect(sentEvent.exception.values[0].value).toBe(
            '[sync/upload-failed] Cloud snapshot upload failed (TypeError)',
        );

        // 2. Stack frame sanitizado y coincidente con debug_meta.images[*].code_file (SE-03)
        const frame = sentEvent.exception.values[0].stacktrace.frames[0];
        expect(frame).toEqual({
            filename: 'http://localhost:5173/src/pages/Simulador.jsx',
            abs_path: 'http://localhost:5173/src/pages/Simulador.jsx',
            function: '<anonymous>',
            lineno: 42,
            colno: 15,
            in_app: true,
        });
        expect(sentEvent.debug_meta).toEqual({
            images: [
                {
                    type: 'sourcemap',
                    code_file: 'http://localhost:5173/src/pages/Simulador.jsx',
                    debug_id: '12345678-1234-4234-8234-1234567890ab',
                },
            ],
        });

        // 3. Extra y Tags estrictamente desde catálogos cerrados
        expect(sentEvent.tags).toEqual({
            error_code: 'sync/upload-failed',
            route: '/mis-materias',
            scope: 'sync',
            app_version: CURRENT_RELEASE_VERSION,
        });
        expect(sentEvent.extra).toEqual({
            offline: false,
            retries: 3,
            source: 'cloud-sync',
            action: 'upload-snapshot',
        });

        // 4. Ningún dato sintético (ni siquiera sin prefijos) aparece en el evento serializado
        const serialized = JSON.stringify(sentEvent);
        expect(serialized).not.toMatch(
            /Juan|Ignacio|Perez|154321|42123456|11071|Introducci|Programaci|Diez|Acta|Folio|Analítico|SAWeb|Priscila|alumno\.secreto|firebase-uid-secret|secret_cookie|secret_jwt/i,
        );
    });

    it('SE-02 y SE-03: valida helpers de sanitización ante valores fuera de catálogo en source, action, mechanism, function y debug_meta', () => {
        expect(
            sanitizeDiagnosticMessage(
                'María Gómez 149876 Base de Datos I nota 8',
                'ui/error-boundary',
                'ReferenceError',
            ),
        ).toBe('[ui/error-boundary] Unhandled React ErrorBoundary render exception (ReferenceError)');

        expect(
            sanitizeStackFilename('http://localhost:5173/assets/index-123.js?token=abc#hash'),
        ).toBe('http://localhost:5173/assets/index-123.js');
        expect(sanitizeStackFilename('C:\\Users\\AlumnoSecreto\\Desktop\\archivo_privado.pdf')).toBe(
            '<anonymous>',
        );
        expect(sanitizeStackFunctionName('calcularPromedio_154321')).toBe('<anonymous>');
        expect(sanitizeStackFunctionName('useSimuladorEstado')).toBe('<anonymous>');
        expect(sanitizeDiagnosticComponentStack('in App (at C:\\Users\\Prisc\\src\\App.jsx:12)')).toBe(
            null,
        );

        // Valores de source, action y mechanism.type fuera de catálogo cerrado son descartados o normalizados
        storageRepository.setPrivacyConsent({ analytics: 'rejected', diagnostics: 'accepted' });
        const hint = { attachments: [{ filename: 'leak.txt', data: 'secret' }] };
        const result = handleSentryBeforeSend(
            {
                level: 'error',
                tags: {
                    error_code: 'codigo-inventado-con-pii-154321',
                    route: '/ruta-privada/JuanPerez?dni=123',
                    scope: 'scope-inventado',
                },
                extra: {
                    source: 'source-fuera-de-catalogo-Juan',
                    action: 'action-fuera-de-catalogo-154321',
                    componentStack: 'in ComponenteValido (props: Juan Perez)',
                },
                debug_meta: {
                    images: [
                        {
                            type: 'sourcemap',
                            code_file: 'http://localhost:5173/assets/vendor-ui-123.js?secret=1',
                            debug_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
                        },
                        {
                            type: 'sourcemap',
                            code_file: 'chrome-extension://xyz/content.js',
                            debug_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
                        },
                    ],
                },
                exception: {
                    values: [
                        {
                            type: 'CustomClassWithPII_JuanPerez',
                            value: 'Texto libre sensible 154321',
                            mechanism: {
                                type: 'custom_untrusted_mechanism',
                                handled: false,
                            },
                            stacktrace: {
                                frames: [
                                    {
                                        filename:
                                            'http://localhost:5173/assets/vendor-ui-123.js?secret=1',
                                        abs_path:
                                            'http://localhost:5173/assets/vendor-ui-123.js?secret=1',
                                        function: 'Juan Perez 154321',
                                        lineno: 10,
                                        colno: 5,
                                    },
                                ],
                            },
                        },
                    ],
                },
            },
            hint,
        );

        expect(hint.attachments).toEqual([]);
        expect(result).toMatchObject({
            transaction: '/404',
            tags: {
                error_code: 'js/unhandled',
                route: '/404',
                scope: 'app',
            },
            debug_meta: {
                images: [
                    {
                        type: 'sourcemap',
                        code_file: 'http://localhost:5173/assets/vendor-ui-123.js',
                        debug_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
                    },
                ],
            },
            exception: {
                values: [
                    {
                        type: 'Error',
                        value: '[js/unhandled] Unhandled runtime exception (Error)',
                        mechanism: {
                            type: 'generic',
                            handled: false,
                        },
                        stacktrace: {
                            frames: [
                                {
                                    filename:
                                        'http://localhost:5173/assets/vendor-ui-123.js',
                                    abs_path:
                                        'http://localhost:5173/assets/vendor-ui-123.js',
                                    function: '<anonymous>',
                                    lineno: 10,
                                    colno: 5,
                                    in_app: true,
                                },
                            ],
                        },
                    },
                ],
            },
        });
        expect(result.extra?.source).toBeUndefined();
        expect(result.extra?.action).toBeUndefined();
        expect(sanitizeDebugMeta({ images: [] })).toBeUndefined();
    });

    it('aplica deduplicación por huella, límite de 5 eventos por ventana de 60s y tope de sesión de 20 eventos, sin descartar errores reales de red', async () => {
        let now = 1_000_000;
        vi.spyOn(Date, 'now').mockImplementation(() => now);
        __resetSentryStateForTests();
        __setSentryTestOverrides({
            loadSentry: loadSentryMock,
            getEnv: () => ({
                sentryDsn: 'https://public@o1.ingest.us.sentry.io/1',
                environment: 'local',
                allowedHostsEnv: 'localhost,127.0.0.1',
                release: `mi-avance-academico@${CURRENT_RELEASE_VERSION}`,
                isTestEnv: false,
            }),
        });
        await setPrivacyCategoryConsent('diagnostics', 'accepted');

        // 1. Un error real de red ("Failed to fetch") NO es descartado
        await captureDiagnosticError({
            error: new TypeError('Failed to fetch'),
            errorCode: 'auth/network-request-failed',
            route: '/configuracion',
        });
        expect(fakeSentry.sent).toHaveLength(1);

        // 2. El mismo código + tipo + topFrame dentro de los 60s de cooldown es deduplicado
        await captureDiagnosticError({
            error: new TypeError('Failed to fetch again'),
            errorCode: 'auth/network-request-failed',
            route: '/configuracion',
        });
        expect(fakeSentry.sent).toHaveLength(1);

        // 3. No permite capturar dos veces la misma instancia de Error
        const sameErrorInstance = new Error('Unique render crash');
        await captureDiagnosticError({
            error: sameErrorInstance,
            errorCode: 'ui/error-boundary',
            route: '/simulador',
        });
        await captureDiagnosticError({
            error: sameErrorInstance,
            errorCode: 'ui/error-boundary',
            route: '/simulador',
        });
        expect(fakeSentry.sent).toHaveLength(2);

        // 4. Límite de 5 eventos distintos por ventana de 60 segundos (variando código/tipo)
        const codesWindow0 = [
            'sync/failed',
            'sync/upload-failed',
            'sync/load-failed',
            'sync/adopt-failed',
            'permission-denied',
            'unavailable',
        ];
        for (const code of codesWindow0) {
            await captureDiagnosticError({
                error: new RangeError(`Failure ${code}`),
                errorCode: code,
                route: '/simulador',
            });
        }
        expect(fakeSentry.sent).toHaveLength(SENTRY_THROTTLE_MAX_PER_WINDOW);

        // 5. Al avanzar el reloj > 60s se abren nuevas ventanas hasta el tope de sesión (20 eventos)
        const errorTypes = ['Error', 'TypeError', 'RangeError', 'URIError', 'SyntaxError', 'EvalError'];
        for (let w = 1; w <= 5; w++) {
            now += 61_000;
            for (const errType of errorTypes) {
                const err = new Error(`Window ${w} ${errType}`);
                err.name = errType;
                await captureDiagnosticError({
                    error: err,
                    errorCode: 'js/unhandled',
                    route: '/simulador',
                });
            }
        }
        expect(fakeSentry.sent).toHaveLength(SENTRY_SESSION_MAX_EVENTS);
    });

    it('bloquea inicialización si falta DSN, si el entorno contradice el hostname o en modo test, y tolera fallos offline sin romper la app', async () => {
        __setSentryTestOverrides({
            loadSentry: loadSentryMock,
            getEnv: () => ({
                sentryDsn: '',
                environment: 'local',
                allowedHostsEnv: 'localhost',
                isTestEnv: false,
            }),
        });
        await setPrivacyCategoryConsent('diagnostics', 'accepted');
        expect(await ensureSentryInitialized()).toBeNull();
        expect(loadSentryMock).not.toHaveBeenCalled();

        __resetSentryStateForTests();
        const failingLoad = vi.fn(async () => {
            throw new Error('ChunkLoadError: offline');
        });
        __setSentryTestOverrides({
            loadSentry: failingLoad,
            getEnv: () => ({
                sentryDsn: 'https://public@o1.ingest.us.sentry.io/1',
                environment: 'local',
                allowedHostsEnv: 'localhost',
                isTestEnv: false,
            }),
        });
        await expect(
            captureDiagnosticError({
                error: new Error('Offline action error'),
                errorCode: 'sync/offline',
                route: '/simulador',
            }),
        ).resolves.toBe(false);
    });

    it('descarta eventos de extensiones de navegador, ResizeObserver y transacciones no-error en beforeSend', async () => {
        await setPrivacyCategoryConsent('diagnostics', 'accepted');

        expect(
            handleSentryBeforeSend({
                type: 'transaction',
                exception: { values: [{ type: 'Error', value: 'tx' }] },
            }),
        ).toBeNull();

        expect(
            handleSentryBeforeSend({
                exception: {
                    values: [
                        {
                            type: 'Error',
                            value: 'ResizeObserver loop completed with undelivered notifications.',
                        },
                    ],
                },
            }),
        ).toBeNull();

        expect(
            handleSentryBeforeSend({
                exception: {
                    values: [
                        {
                            type: 'Error',
                            value: 'Extension script error',
                            stacktrace: {
                                frames: [
                                    {
                                        filename: 'chrome-extension://abcdef/content.js',
                                        function: 'inject',
                                        lineno: 1,
                                    },
                                ],
                            },
                        },
                    ],
                },
            }),
        ).toBeNull();

        stopDiagnostics();
        await syncDiagnosticsConsentState('rejected');
    });
});
