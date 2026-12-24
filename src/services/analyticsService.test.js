// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import storageRepository, { STORAGE_KEYS } from './storageRepository';
import { CURRENT_RELEASE_VERSION } from '../config/releaseNotes';
import { updatePrivacyConsent, setPrivacyCategoryConsent } from './privacyConsentService';
import {
    __resetAnalyticsStateForTests,
    __setAnalyticsTestOverrides,
    getAnalyticsConsent,
    getAnalyticsEnvironmentMetadata,
    handlePostHogBeforeSend,
    sanitizeEventProperties,
    setAnalyticsConsent,
    syncAnalyticsAuthUser,
    trackDescargaPDF,
    trackErrorGA,
    trackImportarSaweb,
    trackLogin,
    trackLogout,
    trackAccountDeleted,
    trackCambioVista,
    trackCambioMateria,
    trackRecursada,
    trackSawebImportFailed,
    trackTutorial,
    trackAvanceSemestre,
    trackActiveFeatureTime,
    trackCloudSyncResult,
    trackPageView,
    trackProyeccionEgreso,
} from './analyticsService';

function createFakePostHog() {
    let distinctId = 'anon-0';
    let userId;
    let resetCount = 0;
    let optedOut = false;
    let beforeSend;
    let previousPageview;
    let pageviewCount = 0;
    const sent = [];
    const client = {
        sent,
        init: vi.fn((_key, config) => { beforeSend = config.before_send; }),
        capture: vi.fn((event, properties) => {
            if (optedOut) return;
            let pageviewProperties = {};
            if (event === '$pageview') {
                pageviewCount += 1;
                const id = `pageview-${pageviewCount}`;
                pageviewProperties = {
                    $pageview_id: id,
                    $prev_pageview_id: previousPageview?.id,
                    $prev_pageview_pathname: previousPageview?.path,
                };
                previousPageview = { id, path: window.location.pathname };
            }
            const wireEvent = beforeSend({
                event,
                properties: {
                    distinct_id: distinctId,
                    ...(userId ? { $user_id: userId } : {}),
                    $is_identified: Boolean(userId),
                    $session_id: 'fake-session',
                    ...pageviewProperties,
                    ...properties,
                },
            });
            if (wireEvent) sent.push(wireEvent);
        }),
        identify: vi.fn((uid, properties) => {
            const previousDistinctId = distinctId;
            distinctId = uid;
            userId = uid;
            client.capture(previousDistinctId === uid ? '$set' : '$identify', {
                ...(previousDistinctId !== uid ? { $anon_distinct_id: previousDistinctId } : {}),
                $set: properties,
            });
        }),
        reset: vi.fn(() => {
            resetCount += 1;
            distinctId = `anon-${resetCount}`;
            userId = undefined;
            previousPageview = undefined;
        }),
        get_distinct_id: () => distinctId,
        get_property: (key) => key === '$user_id' ? userId : undefined,
        _isIdentified: () => Boolean(userId),
        restoreIdentity(uid) {
            distinctId = uid;
            userId = uid;
        },
        has_opted_out_capturing: () => optedOut,
        opt_out_capturing: vi.fn(() => { optedOut = true; }),
        opt_in_capturing: vi.fn(() => { optedOut = false; }),
    };
    return client;
}

describe('analyticsService - PostHog Cloud US, separación de entornos, consentimiento opt-in e identificación', () => {
    let fakePostHog;
    let loadPostHogMock;
    it('v2 isolates diagnostics changes from PostHog identity, UTM/referrer and revocation', async () => {
        window.location.href = 'http://localhost:5173/simulador?utm_source=instagram&utm_medium=social&utm_campaign=ingreso2026&dni=42987654';
        vi.spyOn(document, 'referrer', 'get').mockReturnValue('https://example.org/private?email=synthetic@example.invalid#secret');
        syncAnalyticsAuthUser('uid-synthetic-v2');
        await updatePrivacyConsent({ analytics: 'rejected', diagnostics: 'accepted' });
        await trackPageView({ path: '/simulador' });
        expect(loadPostHogMock).not.toHaveBeenCalled();
        await setPrivacyCategoryConsent('analytics', 'accepted');
        await trackPageView({ path: '/mis-materias' });
        const first = fakePostHog.sent.find(e => e.event === '$pageview');
        expect(first.properties).toMatchObject({
            distinct_id: 'uid-synthetic-v2', $user_id: 'uid-synthetic-v2', auth_state: 'authenticated',
            utm_source: 'instagram', utm_medium: 'social', utm_campaign: 'ingreso2026', referrer_host: 'example.org',
        });
        await setPrivacyCategoryConsent('diagnostics', 'rejected');
        await trackPageView({ path: '/estadisticas' });
        expect(fakePostHog.reset).not.toHaveBeenCalled();
        expect(fakePostHog.sent.at(-1).properties).toMatchObject({
            distinct_id: 'uid-synthetic-v2', $user_id: 'uid-synthetic-v2', auth_state: 'authenticated',
        });
        storageRepository.setCategoryConsent('analytics', 'rejected', { silent: true });
        window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.PRIVACY_CONSENT }));
        const count = fakePostHog.sent.length;
        await trackPageView({ path: '/simulador' });
        expect(fakePostHog.sent).toHaveLength(count);
        expect(fakePostHog.opt_out_capturing).toHaveBeenCalled();
        expect(window.localStorage.getItem('unlu_traffic_attribution:v1')).toBeNull();
        syncAnalyticsAuthUser(null);
        await setPrivacyCategoryConsent('analytics', 'accepted');
        await trackPageView({ path: '/inicio' });
        const last = fakePostHog.sent.at(-1).properties;
        expect(last.auth_state).toBe('anonymous');
        expect(last.$user_id).toBeUndefined();
        expect(last.distinct_id).not.toBe('uid-synthetic-v2');
        expect(JSON.stringify(fakePostHog.sent)).not.toMatch(/42987654|synthetic@example.invalid|private\?/);
    });

    beforeEach(() => {
        window.localStorage.clear();
        window.sessionStorage.clear();
        window.location.href = 'http://localhost:5173/';
        __resetAnalyticsStateForTests();
        fakePostHog = createFakePostHog();
        loadPostHogMock = vi.fn(async () => ({ default: fakePostHog }));
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: 'local',
                allowedHostsEnv: '',
                deploymentBranch: 'dev',
                deploymentCommit: '6df768c',
                isTestEnv: false,
            }),
        });
        syncAnalyticsAuthUser(null);
    });

    afterEach(() => {
        __setAnalyticsTestOverrides(null);
        __resetAnalyticsStateForTests();
    });

    it('no inicializa PostHog ni emite eventos ni persiste identificadores antes del consentimiento opt-in', async () => {
        expect(getAnalyticsConsent()).toBe('pending');

        await trackPageView({ path: '/mis-materias' });
        await trackDescargaPDF({ plan: '17.14' });

        expect(loadPostHogMock).not.toHaveBeenCalled();
        expect(fakePostHog.init).not.toHaveBeenCalled();
        expect(fakePostHog.capture).not.toHaveBeenCalled();
        expect(storageRepository.getAnalyticsFirstSeen()).toBeNull();
    });

    it('al aceptar opt-in en entorno local inicializa con before_send, registra app_environment y app_version y emite $pageview sin duplicar', async () => {
        await trackPageView({ path: '/simulador' });
        expect(fakePostHog.capture).not.toHaveBeenCalled();

        await setAnalyticsConsent('accepted');

        expect(getAnalyticsConsent()).toBe('accepted');
        expect(fakePostHog.init).toHaveBeenCalledWith(
            'phc_test_public_key',
            expect.objectContaining({
                api_host: 'https://us.i.posthog.com',
                autocapture: false,
                disable_session_recording: true,
                enable_heatmaps: false,
                capture_pageview: false,
                capture_pageleave: false,
                capture_performance: { network_timing: false, web_vitals_attribution: false },
                persistence: 'localStorage',
                person_profiles: 'identified_only',
                before_send: expect.any(Function),
            }),
        );
        // Confirma que sanitize_properties deprecado fue reemplazado por before_send
        const initConfig = fakePostHog.init.mock.calls[0][1];
        expect(initConfig.sanitize_properties).toBeUndefined();

        expect(storageRepository.getAnalyticsFirstSeen()?.userTenure).toBe('new_to_app');
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'first_visit_recorded',
            expect.objectContaining({
                user_tenure: 'new_to_app',
                auth_state: 'anonymous',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
                deployment_branch: 'dev',
                deployment_commit: '6df768c',
            }),
        );
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            '$pageview',
            expect.objectContaining({
                page_path: '/simulador',
                page_title: 'Simulador de Avance',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );

        // Re-navegar a la misma ruta no duplica $pageview
        const pageviewCallsBefore = fakePostHog.capture.mock.calls.filter(
            ([name]) => name === '$pageview',
        ).length;
        await trackPageView({ path: '/simulador' });
        const pageviewCallsAfter = fakePostHog.capture.mock.calls.filter(
            ([name]) => name === '$pageview',
        ).length;
        expect(pageviewCallsAfter).toBe(pageviewCallsBefore);
    });

    it('soporta entornos preview y production válidos e incluye app_environment y app_version sin exponer metadatos git en production', async () => {
        // 1. Entorno preview válido
        window.location.href = 'https://mi-avance-academico-git-dev-priscila.vercel.app/mis-materias';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_preview_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: 'preview',
                allowedHostsEnv: 'mi-avance-academico-*.vercel.app',
                deploymentBranch: 'dev',
                deploymentCommit: 'abcdef123456',
                isTestEnv: false,
            }),
        });

        await setAnalyticsConsent('accepted');
        await trackDescargaPDF({ plan: '17.14' });

        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'pdf_exported',
            expect.objectContaining({
                plan: '17.14',
                pdf_type: 'planilla_progreso',
                app_environment: 'preview',
                app_version: CURRENT_RELEASE_VERSION,
                deployment_branch: 'dev',
                deployment_commit: 'abcdef123456',
            }),
        );

        // 2. Entorno production válido (no adjunta deployment_branch ni deployment_commit)
        __resetAnalyticsStateForTests();
        fakePostHog.capture.mockClear();
        window.location.href = 'https://mi-avance-academico.vercel.app/mis-materias';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_prod_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: 'production',
                allowedHostsEnv: 'mi-avance-academico.vercel.app,trayectoria.codesunlu.tech',
                deploymentBranch: 'main',
                deploymentCommit: '999999',
                isTestEnv: false,
            }),
        });

        syncAnalyticsAuthUser(null);
        expect(getAnalyticsEnvironmentMetadata()).toEqual({
            app_environment: 'production',
            app_version: CURRENT_RELEASE_VERSION,
        });

        await trackDescargaPDF({ plan: '17.14' });
        const prodCallProps = fakePostHog.capture.mock.calls.find(
            ([name]) => name === 'pdf_exported',
        )?.[1];
        expect(prodCallProps).toMatchObject({
            plan: '17.14',
            app_environment: 'production',
            app_version: CURRENT_RELEASE_VERSION,
        });
        expect(prodCallProps.deployment_branch).toBeUndefined();
        expect(prodCallProps.deployment_commit).toBeUndefined();
    });

    it('bloquea inicialización ante entorno ausente, inválido, discrepancia entorno/hostname, host no autorizado o Vitest', async () => {
        // Caso A: Entorno ausente
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: '',
                allowedHostsEnv: 'localhost',
                isTestEnv: false,
            }),
        });
        await setAnalyticsConsent('accepted');
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso B: Entorno inválido
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: 'staging',
                allowedHostsEnv: 'localhost',
                isTestEnv: false,
            }),
        });
        await trackDescargaPDF({ plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso C: Discrepancia entre entorno declarado (production) y hostname actual (localhost)
        window.location.href = 'http://localhost:5173/';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: 'production',
                allowedHostsEnv: 'mi-avance-academico.vercel.app',
                isTestEnv: false,
            }),
        });
        await trackDescargaPDF({ plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso D: Discrepancia inversa (entorno local en hostname productivo)
        window.location.href = 'https://mi-avance-academico.vercel.app/';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: 'local',
                allowedHostsEnv: 'mi-avance-academico.vercel.app',
                isTestEnv: false,
            }),
        });
        await trackDescargaPDF({ plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso E: Hostname no autorizado en preview
        window.location.href = 'https://clon-no-autorizado.vercel.app/';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: 'preview',
                allowedHostsEnv: 'mi-avance-academico-git-dev.vercel.app',
                isTestEnv: false,
            }),
        });
        await trackDescargaPDF({ plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();

        // Caso F: Vitest (isTestEnv: true) bloquea siempre sin realizar llamadas de red
        window.location.href = 'http://localhost:5173/';
        __setAnalyticsTestOverrides({
            loadPostHog: loadPostHogMock,
            getEnv: () => ({
                posthogKey: 'phc_test_public_key',
                posthogHost: 'https://us.i.posthog.com',
                analyticsEnvironment: 'local',
                allowedHostsEnv: '',
                isTestEnv: true,
            }),
        });
        await trackDescargaPDF({ plan: '17.14' });
        expect(loadPostHogMock).not.toHaveBeenCalled();
    });

    it('distingue usuario histórico previo a PostHog cuando ya existía uso en localStorage', async () => {
        window.localStorage.setItem(STORAGE_KEYS.PLAN_ACTIVO, '17.14');

        await setAnalyticsConsent('accepted');

        expect(storageRepository.getAnalyticsFirstSeen()?.userTenure).toBe('returning_pre_analytics');
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'first_visit_recorded',
            expect.objectContaining({
                user_tenure: 'returning_pre_analytics',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );
    });

    it('al rechazar o revocar detiene capturas, limpia ph_* y first_seen pero conserva unlu_analytics_consent:v1', async () => {
        await setAnalyticsConsent('accepted');
        window.localStorage.setItem('ph_phc_test_public_key_posthog', '{"distinct_id":"anon-1"}');

        await setAnalyticsConsent('rejected');

        expect(fakePostHog.opt_out_capturing).toHaveBeenCalledTimes(1);
        expect(fakePostHog.reset).toHaveBeenCalledTimes(1);
        expect(window.localStorage.getItem('ph_phc_test_public_key_posthog')).toBeNull();
        expect(storageRepository.getAnalyticsFirstSeen()).toBeNull();
        expect(getAnalyticsConsent()).toBe('rejected');

        await trackDescargaPDF({ plan: '17.14' });
        expect(loadPostHogMock).toHaveBeenCalledTimes(1);
    });

    it('reconcilia sesión de Firebase Auth restaurada antes de aceptar y evita fusionar cuentas distintas', async () => {
        syncAnalyticsAuthUser('uid-A');
        await setAnalyticsConsent('accepted');

        expect(fakePostHog.identify).toHaveBeenCalledWith(
            'uid-A',
            expect.objectContaining({
                auth_state: 'authenticated',
                has_google_account: true,
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );

        // Cambio a otra cuenta Google uid-B en el mismo navegador -> reset() antes de identify(uid-B)
        syncAnalyticsAuthUser('uid-B');
        expect(fakePostHog.reset).toHaveBeenCalledTimes(1);
        expect(fakePostHog.identify).toHaveBeenLastCalledWith(
            'uid-B',
            expect.objectContaining({
                auth_state: 'authenticated',
                has_google_account: true,
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );

        // Logout -> reset() pero mantiene preferencia de consentimiento
        syncAnalyticsAuthUser(null);
        expect(fakePostHog.reset).toHaveBeenCalledTimes(2);
        expect(getAnalyticsConsent()).toBe('accepted');
    });

    it('espera la restauración de Firebase y emite una sola primera vista coherente con la identidad persistida', async () => {
        __resetAnalyticsStateForTests();
        storageRepository.setAnalyticsConsent('accepted');
        fakePostHog.restoreIdentity('uid-restaurado');
        window.location.href = 'http://localhost:5173/simulador?token=sintetico#privado';

        await trackPageView({ path: '/simulador' });
        await trackPageView({ path: '/simulador' });
        expect(loadPostHogMock).not.toHaveBeenCalled();
        expect(fakePostHog.sent).toEqual([]);
        expect(storageRepository.getAnalyticsFirstSeen()).toBeNull();

        syncAnalyticsAuthUser('uid-restaurado');
        await trackPageView({ path: '/simulador' });
        expect(fakePostHog.reset).not.toHaveBeenCalled();
        expect(fakePostHog.sent.map(({ event }) => event)).toEqual(['$set', 'first_visit_recorded', '$pageview']);
        expect(fakePostHog.sent.at(-1).properties).toMatchObject({
            distinct_id: 'uid-restaurado',
            $user_id: 'uid-restaurado',
            $is_identified: true,
            auth_state: 'authenticated',
            $current_url: 'http://localhost:5173/simulador',
            page_path: '/simulador',
        });
    });

    it.each([null, 'uid-nuevo'])('reinicia la identidad persistida si Firebase resuelve %s', async (uid) => {
        __resetAnalyticsStateForTests();
        storageRepository.setAnalyticsConsent('accepted');
        fakePostHog.restoreIdentity('uid-anterior');
        await trackPageView({ path: '/mis-materias' });
        syncAnalyticsAuthUser(uid);
        await trackPageView({ path: '/mis-materias' });

        expect(fakePostHog.reset).toHaveBeenCalledExactlyOnceWith(true);
        expect(JSON.stringify(fakePostHog.sent)).not.toContain('uid-anterior');
        const pageview = fakePostHog.sent.find(({ event }) => event === '$pageview');
        expect(pageview.properties).toMatchObject({
            distinct_id: uid || 'anon-1',
            $is_identified: Boolean(uid),
            auth_state: uid ? 'authenticated' : 'anonymous',
        });
    });

    it('descarta un evento nativo si su identidad diverge de Firebase', async () => {
        await setAnalyticsConsent('accepted');
        fakePostHog.restoreIdentity('uid-inesperado');
        fakePostHog.capture('$pageview', { auth_state: 'anonymous', page_path: '/simulador' });
        expect(fakePostHog.sent.map(({ event }) => event)).toEqual(['first_visit_recorded']);
    });

    it('conserva el payload de cada navegación consentida mientras carga el SDK', async () => {
        let finishLoading;
        loadPostHogMock.mockImplementationOnce(() => new Promise((resolve) => { finishLoading = resolve; }));
        storageRepository.setAnalyticsConsent('accepted');
        window.location.href = 'http://localhost:5173/simulador?utm_source=qa';
        const first = trackPageView({ path: '/simulador' });
        window.location.href = 'http://localhost:5173/estadisticas?code=sintetico';
        const second = trackPageView({ path: '/estadisticas' });
        await vi.waitFor(() => expect(finishLoading).toBeTypeOf('function'));
        finishLoading({ default: fakePostHog });
        await Promise.all([first, second]);

        expect(fakePostHog.sent.filter(({ event }) => event === '$pageview').map(({ properties }) => [
            properties.page_path, properties.$pathname, properties.$current_url, properties.$prev_pageview_pathname,
        ])).toEqual([
            ['/simulador', '/simulador', 'http://localhost:5173/simulador?utm_source=qa', undefined],
            ['/estadisticas', '/estadisticas', 'http://localhost:5173/estadisticas', '/simulador'],
        ]);
    });

    it('descarta el trabajo pendiente al revocar durante la importación y permite reactivar', async () => {
        let finishLoading;
        loadPostHogMock.mockImplementationOnce(() => new Promise((resolve) => { finishLoading = resolve; }));
        await trackPageView({ path: '/mis-materias' });
        const initialOptIn = setAnalyticsConsent('accepted');
        await vi.waitFor(() => expect(finishLoading).toBeTypeOf('function'));
        const abandonedEvent = trackDescargaPDF({ plan: '17.14' });
        await setAnalyticsConsent('rejected');
        await setAnalyticsConsent('accepted');
        finishLoading({ default: fakePostHog });
        await Promise.all([initialOptIn, abandonedEvent]);

        expect(fakePostHog.init).toHaveBeenCalledTimes(1);
        expect(fakePostHog.sent.map(({ event }) => event)).toEqual(['first_visit_recorded', '$pageview']);
    });

    it('descarta eventos pendientes si se revoca desde otra pestaña antes de resolver Auth', async () => {
        __resetAnalyticsStateForTests();
        storageRepository.setAnalyticsConsent('accepted');
        await trackPageView({ path: '/simulador' });
        await trackDescargaPDF({ plan: '17.14' });

        storageRepository.setAnalyticsConsent('rejected', { silent: true });
        window.dispatchEvent(new StorageEvent('storage', {
            key: STORAGE_KEYS.ANALYTICS_CONSENT,
            newValue: 'rejected',
        }));
        syncAnalyticsAuthUser(null);
        await setAnalyticsConsent('accepted');

        expect(fakePostHog.sent.map(({ event }) => event)).toEqual(['first_visit_recorded', '$pageview']);
    });

    it('omite el login sin consentimiento e identifica al aceptar, enlaza el login consentido y renueva identidad al salir o eliminar la cuenta', async () => {
        await trackLogin({ userId: 'uid-A' });
        expect(loadPostHogMock).not.toHaveBeenCalled();
        await setAnalyticsConsent('accepted');
        expect(fakePostHog.sent.map(({ event }) => event)).toEqual(['$identify', 'first_visit_recorded']);
        await trackLogout();
        await trackLogin({ userId: 'uid-A' });
        await trackAccountDeleted();

        const actions = fakePostHog.sent.filter(({ event }) => event === 'auth_session_changed');
        expect(actions.map(({ properties }) => [properties.action, properties.auth_state, properties.distinct_id])).toEqual([
            ['logout', 'anonymous', 'anon-1'],
            ['login', 'authenticated', 'uid-A'],
            ['account_deleted', 'anonymous', 'anon-2'],
        ]);
        expect(fakePostHog.sent.filter(({ event }) => event === '$identify').at(-1).properties.$anon_distinct_id).toBe('anon-1');
        expect(fakePostHog.sent.filter(({ event }) => event === 'first_visit_recorded')).toHaveLength(1);
    });

    it('desvincula el navegador al revocar y registra una sola primera visita y primera acción por ciclo', async () => {
        await setAnalyticsConsent('accepted');
        await trackImportarSaweb({ plan: '17.14', totalImported: 3, usedAnalitico: true });
        window.sessionStorage.setItem('unlu_traffic_attribution:v1', '{"utm_source":"qa"}');
        await setAnalyticsConsent('rejected');
        expect(window.sessionStorage.getItem('unlu_traffic_attribution:v1')).toBeNull();
        await trackLogin({ userId: 'uid-A' });
        expect(fakePostHog.identify).not.toHaveBeenCalled();
        await trackLogout();
        await setAnalyticsConsent('accepted');
        await trackImportarSaweb({ plan: '17.14', totalImported: 3, usedAnalitico: true });
        await setAnalyticsConsent('accepted');
        await trackImportarSaweb({ plan: '17.14', totalImported: 3, usedAnalitico: true });

        expect(fakePostHog.init).toHaveBeenCalledTimes(1);
        expect(fakePostHog.opt_in_capturing).toHaveBeenCalledExactlyOnceWith({ captureEventName: false });
        for (const name of ['first_visit_recorded', 'first_action_completed']) {
            expect(fakePostHog.sent.filter(({ event }) => event === name).map(({ properties }) => properties.distinct_id)).toEqual([
                'anon-0', 'anon-1',
            ]);
        }
    });

    it('redacta la navegación presente, previa e inicial y preserva las métricas seguras de Web Vitals', async () => {
        await setAnalyticsConsent('accepted');
        fakePostHog.capture('$web_vitals', {
            $current_url: 'https://user:clave@trayectoria.codesunlu.tech/simulador?token=secreto&utm_source=qr#correo',
            $prev_pageview_pathname: '/personas/persona%40example.test',
            $session_entry_url: 'https://trayectoria.codesunlu.tech/codigo-identificador-12345678#clave',
            $session_entry_referrer: 'https://referente.test/dni/12345678?q=secreto',
            $session_entry_ph_keyword: 'identificador',
            $session_entry_gclid: 'identificador',
            referrer_host: 'https://referente.test:443/dni/12345678',
            $set_once: {
                $initial_referrer: '$direct',
                $initial_pathname: '/mis-materias?dni=12345678',
                $initial_current_url: 'javascript:alert(1)',
                $initial_utm_term: 'persona@example.test',
                refresh_token: 'secreto',
            },
            $web_vitals_LCP_event: {
                name: 'LCP', value: 1200, timestamp: Date.now(), $session_id: 'fake-session',
                navigationURL: 'https://trayectoria.codesunlu.tech/?q=secreto',
                $current_url: 'https://user:clave@trayectoria.codesunlu.tech/simulador?dni=12345678&utm_medium=referral#token=abc',
                attribution: { target: '#persona', url: 'https://trayectoria.codesunlu.tech/?dni=12345678' },
                entries: [{ name: 'https://trayectoria.codesunlu.tech/?token=secreto' }],
            },
            $web_vitals_LCP_value: 1200,
            $web_vitals_FCP_event: {
                name: 'FCP', value: 450, timestamp: Date.now(), $session_id: 'fake-session',
                navigationURL: 'https://trayectoria.codesunlu.tech/mis-materias?email=persona@example.test#hash',
                $current_url: 'https://trayectoria.codesunlu.tech/ruta-privada/12345678?token=secreto',
            },
            $web_vitals_FCP_value: 450,
            $web_vitals_INP_event: {
                name: 'INP', value: 80, timestamp: Date.now(), $session_id: 'fake-session',
                navigationURL: 'https://trayectoria.codesunlu.tech/simulador?legajo=999999&utm_campaign=lanzamiento',
            },
            $web_vitals_INP_value: 80,
            $web_vitals_CLS_event: { value: 0.2, timestamp: Date.now(), $session_id: 'old-session' },
            $web_vitals_CLS_value: 0.2,
        });
        const { properties } = fakePostHog.sent.at(-1);
        expect(properties).toMatchObject({
            $current_url: 'https://trayectoria.codesunlu.tech/simulador?utm_source=qr',
            $prev_pageview_pathname: '/404',
            $session_entry_url: 'https://trayectoria.codesunlu.tech/404',
            $session_entry_referrer: 'https://referente.test/',
            referrer_host: 'referente.test',
            $set_once: { $initial_referrer: '$direct', $initial_pathname: '/mis-materias' },
            $web_vitals_LCP_event: {
                name: 'LCP',
                navigationURL: 'https://trayectoria.codesunlu.tech/',
                $current_url: 'https://trayectoria.codesunlu.tech/simulador?utm_medium=referral',
            },
            $web_vitals_LCP_value: 1200,
            $web_vitals_FCP_event: {
                name: 'FCP',
                navigationURL: 'https://trayectoria.codesunlu.tech/mis-materias',
                $current_url: 'https://trayectoria.codesunlu.tech/404',
            },
            $web_vitals_FCP_value: 450,
            $web_vitals_INP_event: {
                name: 'INP',
                navigationURL: 'https://trayectoria.codesunlu.tech/simulador?utm_campaign=lanzamiento',
            },
            $web_vitals_INP_value: 80,
        });
        expect(properties.$web_vitals_CLS_value).toBeUndefined();
        expect(properties.$web_vitals_LCP_event.attribution).toBeUndefined();
        expect(properties.$web_vitals_LCP_event.entries).toBeUndefined();
        expect(JSON.stringify(properties)).not.toMatch(/secreto|identificador|12345678|999999|example\.test|user:clave/);
    });

    it('envía indicadores acotados de SAWeb, errores y progreso, incluso con objetos de entrada ampliados', async () => {
        await setAnalyticsConsent('accepted');
        await trackImportarSaweb({
            plan: '17.14', totalImported: 2, usedAnalitico: true,
            raw_text: 'privado', materias: [{ nota: 10 }],
        });
        await trackSawebImportFailed({ origin: 'estadisticas', errorCategory: 'pdf_read_error', error: new Error('privado') });
        await trackErrorGA({ code: 'usuario@ejemplo.test', message: 'privado' });
        await trackCambioVista({ tipo: 'tipo_progreso', valor: 'privado' });
        await trackCambioMateria({ plan: '17.14', estadoNuevo: 'Regular', codigoMateria: 'privado' });
        await trackRecursada({ plan: '17.14', materia_nombre: 'privado' });
        await trackTutorial({
            tutorialId: 'mis_materias',
            action: 'skip',
            stepIndex: 0,
            stepTitle: 'Subí tu Analítico oficial',
        });
        await trackTutorial({
            tutorialId: 'mis_materias',
            action: 'dismiss_permanently',
            stepIndex: 1,
            stepTitle: 'Buscá y filtrá rápido',
        });
        await trackTutorial({
            tutorialId: 'mis_materias',
            action: 'accion_invalida',
            stepIndex: 0,
            stepTitle: 'Ignorado',
        });
        await trackAvanceSemestre({ plan: '17.14', anio: '2026', cuatri: 2 });

        const events = fakePostHog.sent.filter(({ event }) => event !== 'first_visit_recorded' && event !== 'first_action_completed');
        expect(events.map(({ event, properties }) => [event, properties])).toEqual([
            ['saweb_import_completed', expect.objectContaining({ imported_count: 2, has_analitico: true, has_cursadas: false })],
            ['saweb_import_failed', expect.objectContaining({ origin: 'estadisticas', error_category: 'pdf_read_error' })],
            ['app_error_reported', expect.objectContaining({ code: 'unknown', fatal: false })],
            ['subject_progress_updated', expect.objectContaining({ action_type: 'manual_toggle', state_bucket: 'Regular' })],
            ['subject_progress_updated', expect.objectContaining({ action_type: 'retake_marked' })],
            ['tutorial_interaction', expect.objectContaining({ tutorial_id: 'mis_materias', action: 'skip', step_index: 0, step_title: 'Subí tu Analítico oficial' })],
            ['tutorial_interaction', expect.objectContaining({ tutorial_id: 'mis_materias', action: 'dismiss_permanently', step_index: 1, step_title: 'Buscá y filtrá rápido' })],
            ['simulator_progressed', expect.objectContaining({ plan: '17.14', anio: 2026, cuatri: '2' })],
        ]);
        expect(JSON.stringify(events)).not.toMatch(/privado|usuario@ejemplo\.test|"materias"|"nota"|"summary"|accion_invalida/);
    });

    it('elimina propiedades PII prohibidas, sanitiza URLs y preserva $set/$set_once e inyección de entorno en before_send', async () => {
        syncAnalyticsAuthUser('uid-A');
        await setAnalyticsConsent('accepted');
        const sanitized = sanitizeEventProperties({
            plan: '17.14',
            uid: 'secret-uid',
            email: 'alumno@unlu.edu.ar',
            dni: '40123456',
            nota: 9,
            search_term: 'analisis',
            $current_url: 'https://mi-avance-academico.vercel.app/simulador?dni=123&utm_source=ig',
            $set: {
                auth_state: 'authenticated',
                has_google_account: true,
                email: 'leak@unlu.edu.ar',
            },
            $set_once: {
                first_plan: '17.14',
                dni: '12345678',
            },
        });

        expect(sanitized).toEqual({
            plan: '17.14',
            $current_url: 'https://mi-avance-academico.vercel.app/simulador?utm_source=ig',
            $set: {
                auth_state: 'authenticated',
                has_google_account: true,
            },
            $set_once: {
                first_plan: '17.14',
            },
        });

        const processedEvent = handlePostHogBeforeSend({
            uuid: '018f0000-0000-7000-8000-000000000001',
            event: '$identify',
            timestamp: '2026-11-25T15:00:00.000Z',
            properties: {
                token: 'phc_test_public_key',
                distinct_id: 'uid-A',
                $user_id: 'uid-A',
                $is_identified: true,
                $anon_distinct_id: 'anon-uuid-1',
                $device_id: 'dev-uuid-1',
                email: 'forbidden@unlu.edu.ar',
                $set: {
                    auth_state: 'authenticated',
                    has_google_account: true,
                    nombre: 'Secreto',
                },
            },
            $set: {
                auth_state: 'authenticated',
                has_google_account: true,
                dni: '40111222',
                legajo: '123456',
            },
            $set_once: {
                initial_tenure: 'new_to_app',
                correo: 'secret@unlu.edu.ar',
            },
        });

        expect(processedEvent).toEqual({
            uuid: '018f0000-0000-7000-8000-000000000001',
            event: '$identify',
            timestamp: '2026-11-25T15:00:00.000Z',
            properties: {
                token: 'phc_test_public_key',
                distinct_id: 'uid-A',
                $user_id: 'uid-A',
                $is_identified: true,
                $anon_distinct_id: 'anon-uuid-1',
                $device_id: 'dev-uuid-1',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
                deployment_branch: 'dev',
                deployment_commit: '6df768c',
                auth_state: 'authenticated',
                user_tenure: 'new_to_app',
                $set: {
                    auth_state: 'authenticated',
                    has_google_account: true,
                },
            },
            $set: {
                auth_state: 'authenticated',
                has_google_account: true,
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
                deployment_branch: 'dev',
                deployment_commit: '6df768c',
            },
            $set_once: {
                initial_tenure: 'new_to_app',
            },
        });
    });

    it('verifica contrato completo de first_visit_recorded, first_action_completed (único entre recargas), feature_active_time, simulator_completed y cloud_sync_result con metadatos de entorno', async () => {
        await setAnalyticsConsent('accepted');

        // 1. first_visit_recorded emitido una única vez
        const firstVisitCalls = () =>
            fakePostHog.capture.mock.calls.filter(([name]) => name === 'first_visit_recorded');
        expect(firstVisitCalls()).toHaveLength(1);

        // 2. simulator_completed dispara first_action_completed una única vez
        await trackProyeccionEgreso({
            plan: '17.14',
            semestres_totales: 8,
            anio_proyeccion: 2029,
            isTransition: false,
        });
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'simulator_completed',
            expect.objectContaining({
                plan: '17.14',
                semesters_total: 8,
                projected_year: 2029,
                is_transition: false,
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );
        expect(
            fakePostHog.capture.mock.calls.filter(([name]) => name === 'first_action_completed'),
        ).toHaveLength(1);

        // Simular recarga de página: first_visit_recorded y first_action_completed NO se repiten
        __resetAnalyticsStateForTests();
        syncAnalyticsAuthUser(null);
        await setAnalyticsConsent('accepted');
        await trackProyeccionEgreso({
            plan: '17.14',
            semestres_totales: 9,
            anio_proyeccion: 2030,
            isTransition: true,
        });
        expect(firstVisitCalls()).toHaveLength(1);
        expect(
            fakePostHog.capture.mock.calls.filter(([name]) => name === 'first_action_completed'),
        ).toHaveLength(1);

        // 3. feature_active_time y cloud_sync_result sin PII y con metadatos obligatorios
        await trackActiveFeatureTime({
            route: '/simulador',
            feature: 'simulador',
            activeSeconds: 42,
        });
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'feature_active_time',
            expect.objectContaining({
                route: '/simulador',
                feature: 'simulador',
                active_seconds: 42,
                user_tenure: 'returning_posthog',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );

        await trackCloudSyncResult({ result: 'synced', origin: 'manual' });
        await trackCloudSyncResult({
            result: 'conflict_resolved',
            resolution: 'use_remote',
            origin: 'manual',
        });
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'cloud_sync_result',
            expect.objectContaining({
                result: 'synced',
                origin: 'manual',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );
        expect(fakePostHog.capture).toHaveBeenCalledWith(
            'cloud_sync_result',
            expect.objectContaining({
                result: 'conflict_resolved',
                resolution: 'use_remote',
                origin: 'manual',
                app_environment: 'local',
                app_version: CURRENT_RELEASE_VERSION,
            }),
        );
    });
});
