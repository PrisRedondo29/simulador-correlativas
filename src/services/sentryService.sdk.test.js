// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sdk from '@sentry/react';
import storageRepository, { STORAGE_KEYS } from './storageRepository';
import {
    __resetSentryStateForTests, __setSentryTestOverrides,
    captureDiagnosticError, ensureSentryInitialized, handleSentryBeforeSend,
    sanitizeStackFilename, stopDiagnostics,
} from './sentryService';

const debugId = '12345678-1234-4234-8234-1234567890ab';
const sensitive = 'JuanPerez 42987654 154321 alumno@example.invalid Algebra nota=10 token=secreto SAWeb';
const environment = () => ({
    sentryDsn: 'https://public@o1.ingest.us.sentry.io/1', environment: 'local',
    allowedHostsEnv: 'localhost', isTestEnv: false,
});
let requests;
let fetchMock;
const accept = async () => {
    storageRepository.setDiagnosticsConsent('accepted');
    await ensureSentryInitialized();
};
const reject = () => {
    storageRepository.setDiagnosticsConsent('rejected');
    stopDiagnostics();
};
const flush = () => sdk.getClient().flush(1000);

describe('Sentry 11.20.0 real SDK, simulated network only', () => {
    beforeEach(() => {
        __resetSentryStateForTests();
        window.localStorage.clear();
        window.location.href = 'http://localhost:5173/simulador?token=secreto#privado';
        document.head.innerHTML = `<script type="application/json" id="unlu-diagnostic-assets">${JSON.stringify({
            '/assets/index-tested.js': debugId,
        })}</script>`;
        requests = [];
        fetchMock = vi.spyOn(window, 'fetch').mockImplementation(async (url, init) => {
            requests.push({ url, ...init });
            return new Response(null, { status: 200 });
        });
        __setSentryTestOverrides({ loadSentry: async () => sdk, getEnv: environment });
    });
    afterEach(async () => {
        reject();
        __resetSentryStateForTests();
        __setSentryTestOverrides(null);
        await Promise.resolve();
        vi.restoreAllMocks();
    });

    it('sends an allowlisted envelope despite SDK enrichment, attachments and late mutations', async () => {
        await accept();
        const client = sdk.getClient();
        client.on('beforeSendEvent', (event, hint) => {
            event.user = { email: sensitive };
            event.sdk = { name: sensitive, version: sensitive };
            event.sdkProcessingMetadata = { dynamicSamplingContext: { user: sensitive } };
            event.exception.values[0].value = sensitive;
            hint.attachments = [{ filename: 'private.pdf', data: sensitive }];
        });
        sdk.captureEvent({
            event_id: 'a'.repeat(32),
            user: { id: sensitive },
            exception: { values: [{ type: 'TypeError', value: sensitive, stacktrace: { frames: [{
                filename: 'http://localhost:5173/assets/index-tested.js?token=secreto#privado',
                function: 'JuanPerez', lineno: 7, colno: 4, vars: { private: sensitive },
            }] } }] },
            debug_meta: { images: [{ type: 'sourcemap', debug_id: debugId,
                code_file: 'http://localhost:5173/assets/index-tested.js?token=secreto#privado' }] },
        });
        await flush();
        expect(requests).toHaveLength(1);
        const parts = requests[0].body.split('\n').map(JSON.parse);
        expect(parts).toHaveLength(3);
        expect(Object.keys(parts[0]).sort()).toEqual(['event_id', 'sent_at']);
        expect(parts[1]).toEqual({ type: 'event' });
        expect(parts[2].exception.values[0].value).toBe('[js/unhandled] Unhandled runtime exception (TypeError)');
        expect(parts[2].debug_meta.images[0].code_file).toBe(parts[2].exception.values[0].stacktrace.frames[0].filename);
        expect(requests[0].body).not.toMatch(/Juan|42987654|154321|alumno|Algebra|nota=|secreto|SAWeb|private.pdf|dynamicSamplingContext|"sdk"|"vars"/);
        expect(requests[0]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: false });
    });

    it.each(['conversion', 'processor'])('drops an old capture after revoke/reaccept during async %s', async (stage) => {
        await accept();
        const client = sdk.getClient();
        let release;
        let pendingEvent;
        if (stage === 'conversion') {
            vi.spyOn(client, 'eventFromException').mockImplementationOnce(() => new Promise(resolve => {
                release = resolve;
                pendingEvent = { exception: { values: [{ type: 'Error', value: sensitive }] } };
            }));
        } else {
            let first = true;
            client.addEventProcessor(event => first ? (first = false, new Promise(resolve => {
                release = resolve; pendingEvent = event;
            })) : event);
        }
        sdk.captureException(new Error(sensitive));
        await vi.waitFor(() => expect(release).toBeTypeOf('function'));
        reject();
        await accept();
        release(pendingEvent);
        await flush();
        expect(requests).toHaveLength(0);
        await captureDiagnosticError({ error: new TypeError('new synthetic error'), errorCode: 'sync/load-failed' });
        await flush();
        expect(requests).toHaveLength(1);
    });

    it('aborts in-flight requests on cross-tab revocation and never retries them', async () => {
        let signal;
        fetchMock.mockImplementation((_url, init) => new Promise((_resolve, rejectRequest) => {
            signal = init.signal;
            signal.addEventListener('abort', () => rejectRequest(new DOMException('aborted', 'AbortError')));
        }));
        await accept();
        await captureDiagnosticError({ error: new Error('network error'), errorCode: 'unavailable' });
        await vi.waitFor(() => expect(signal).toBeDefined());
        storageRepository.setDiagnosticsConsent('rejected', { silent: true });
        window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.PRIVACY_CONSENT }));
        expect(signal.aborted).toBe(true);
        await accept();
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('deduplicates one Error captured manually then through a global handler', async () => {
        await accept();
        const error = new TypeError(sensitive);
        await captureDiagnosticError({ error, errorCode: 'ui/error-boundary' });
        window.onerror(sensitive, window.location.href, 1, 1, error);
        await flush();
        expect(requests).toHaveLength(1);
    });
    it('honors a queued cross-tab rejection even when storage already contains reacceptance', async () => {
        await accept();
        window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.PRIVACY_CONSENT,
            newValue: JSON.stringify({ version: 2, categories: { analytics: 'accepted', diagnostics: 'rejected' } }) }));
        expect(sdk.getClient().getOptions().enabled).toBe(false);
        expect(requests).toHaveLength(0);
        await accept();
        expect(sdk.getClient().getOptions().enabled).toBe(true);
    });

    it('captures global exceptions and unhandled rejections without payload text', async () => {
        await accept();
        window.onerror(sensitive, window.location.href, 1, 1, new ReferenceError(sensitive));
        const event = new Event('unhandledrejection');
        Object.defineProperty(event, 'reason', { value: new TypeError(sensitive) });
        window.onunhandledrejection(event);
        await flush();
        expect(requests).toHaveLength(2);
        expect(requests.map(r => r.body).join('')).not.toMatch(/JuanPerez|42987654|154321|Algebra|secreto|SAWeb/);
    });

    it('never sends directly injected envelopes or reports outside the allowlist', async () => {
        await accept();
        await sdk.getClient().getTransport().send([{ trace: sensitive }, [[{ type: 'event' }, { message: sensitive }]]]);
        await sdk.getClient().getTransport().send([{}, [[{ type: 'attachment' }, sensitive]]]);
        expect(requests).toHaveLength(0);
    });

    it('rejects plausible names, external URLs, unreferenced maps and arbitrary UUIDs', async () => {
        await accept();
        for (const filename of [
            'http://localhost:5173/assets/JuanPerez.js',
            'http://localhost:5173/src/154321.js',
            'https://JuanPerez.example/assets/index-tested.js',
            'C:\\Users\\JuanPerez\\src\\App.jsx',
        ]) expect(sanitizeStackFilename(filename)).toBe('<anonymous>');
        const event = handleSentryBeforeSend({
            event_id: sensitive, message: sensitive,
            extra: { componentStack: 'in JuanPerez', source: 'JuanPerez', action: 'Algebra' },
            sdk: { name: sensitive, version: sensitive },
            debug_meta: { images: [{ type: 'sourcemap', debug_id: debugId,
                code_file: 'http://localhost:5173/assets/index-tested.js' }] },
        });
        expect(event.debug_meta).toBeUndefined();
        expect(JSON.stringify(event)).not.toMatch(/JuanPerez|Algebra|42987654|154321|SAWeb/);
    });

    it('fails closed if the SDK has no gated transport, then recovers from import failure', async () => {
        const init = vi.fn();
        __setSentryTestOverrides({ loadSentry: async () => ({ init }), getEnv: environment });
        await accept();
        expect(init).not.toHaveBeenCalled();
        __setSentryTestOverrides({ loadSentry: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(sdk), getEnv: environment });
        expect(await ensureSentryInitialized()).toBeNull();
        expect(await ensureSentryInitialized()).toBe(sdk);
    });
    it('a stale import failure cannot disable a successfully initialized newer consent cycle', async () => {
        let rejectOldImport;
        const load = vi.fn().mockImplementationOnce(() => new Promise((_resolve, rejectImport) => {
            rejectOldImport = rejectImport;
        })).mockResolvedValue(sdk);
        __setSentryTestOverrides({ loadSentry: load, getEnv: environment });
        storageRepository.setDiagnosticsConsent('accepted');
        const oldInit = ensureSentryInitialized();
        await vi.waitFor(() => expect(rejectOldImport).toBeTypeOf('function'));
        reject();
        await accept();
        rejectOldImport(new Error('old import failed'));
        expect(await oldInit).toBeNull();
        // The SDK enables new clients by default when this option is undefined.
        expect(sdk.getClient().getOptions().enabled).not.toBe(false);
        expect(await captureDiagnosticError({ error: new Error('new cycle'), errorCode: 'sync/failed' })).toBe(true);
        await flush();
        expect(requests).toHaveLength(1);
    });
});
