import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
const root = process.cwd();
const cache = path.join(root, 'node_modules/.cache/sentry-audit');
fs.mkdirSync(cache, { recursive: true });
const profile = fs.mkdtempSync(path.join(cache, 'chrome-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = fs.openSync(path.join(cache, 'browser-server.log'), 'w');
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '4179', '--strictPort'], { cwd: root, windowsHide: true, stdio: ['ignore', log, log] });
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', '--disable-background-networking', '--disable-default-apps', '--disable-sync', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
let preview;
let socket;
const pending = new Map();
let seq = 0;
let sentry = [];
let firestoreWrites = 0;
let externalBlocked = 0;
let sdkLoads = 0;
const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 40000);
    pending.set(id, { resolve: value => { clearTimeout(timeout); resolve(value); }, reject: error => { clearTimeout(timeout); reject(error); } }); socket.send(JSON.stringify({ id, method, params }));
});
const evalJs = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + result.exceptionDetails.exception?.description);
    return result.result.value;
};
const assert = (condition, message) => { if (!condition) throw new Error(message); };
try {
    let port;
    for (let i = 0; i < 150; i++) {
        const file = path.join(profile, 'DevToolsActivePort');
        if (fs.existsSync(file)) { port = fs.readFileSync(file, 'utf8').split('\n')[0]; break; }
        await delay(100);
    }
    assert(port, 'Chrome CDP did not start');
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    socket.addEventListener('message', async message => {
        const event = JSON.parse(message.data);
        if (event.id) {
            const item = pending.get(event.id); pending.delete(event.id);
            if (event.error) item?.reject(new Error(event.error.message)); else item?.resolve(event.result);
        } else if (event.method === 'Fetch.requestPaused') {
            const { requestId, request } = event.params;
            const url = new URL(request.url);
            if (['http://127.0.0.1:4179', 'http://127.0.0.1:4180'].includes(url.origin)) {
                if (url.pathname.includes('@sentry_react') || url.pathname.includes('vendor-diagnostics-')) sdkLoads++;
                await send('Fetch.continueRequest', { requestId });
            }
            else {
                externalBlocked++;
                if (/Firestore\/Write/.test(url.pathname)) firestoreWrites++;
                if (url.hostname.endsWith('.sentry.io') && url.pathname.endsWith('/envelope/')) sentry.push(request.postData || '');
                await send('Fetch.fulfillRequest', { requestId, responseCode: url.hostname.endsWith('.sentry.io') ? 200 : 503,
                    responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Type', value: 'application/json' }],
                    body: Buffer.from('{}').toString('base64') });
            }
        }
    });
    await send('Runtime.enable');
    await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    for (let i = 0; i < 100; i++) {
        try { if ((await fetch('http://127.0.0.1:4179/')).ok) break; } catch {}
        await delay(100);
    }
    await send('Page.navigate', { url: 'http://127.0.0.1:4179/como-usar' });
    await delay(1500);
    await evalJs(`(async()=>{for(let i=0;i<300;i++){if(window.__UNLU_QA_SENTRY__) return true;await new Promise(r=>setTimeout(r,100));}throw new Error('QA harness not installed');})()`);
    const state = await evalJs('window.__UNLU_QA_SENTRY__.getState()');
    assert(state.privacyConsent.categories.diagnostics === 'pending', 'Fresh browser must have pending consent');
    await evalJs('window.__UNLU_QA_SENTRY__.triggerManualError()');
    await delay(300);
    assert(sentry.length === 0, 'Event sent before consent');
    assert(sdkLoads === 0, 'Sentry SDK downloaded before consent');
    await evalJs(`window.__UNLU_QA_SENTRY__.setConsent({analytics:'rejected',diagnostics:'accepted'})`);
    for (const method of ['triggerManualError', 'triggerGlobalError', 'triggerUnhandledRejection']) {
        const previous = sentry.length;
        await evalJs(`window.__UNLU_QA_SENTRY__.${method}()`);
        for (let i = 0; i < 40 && sentry.length === previous; i++) await delay(100);
        assert(sentry.length > previous, `${method} produced no envelope`);
    }
    const beforeWarning = sentry.length;
    await evalJs('window.__UNLU_QA_SENTRY__.triggerWarning()');
    await delay(300);
    assert(sentry.length === beforeWarning, 'Generic warning consumed a Sentry event');
    await evalJs(`window.__UNLU_QA_SENTRY__.triggerErrorBoundary('page')`);
    for (let i = 0; i < 40 && sentry.length === beforeWarning; i++) await delay(100);
    assert(sentry.length > beforeWarning, 'Page ErrorBoundary produced no envelope: ' + await evalJs('document.body.innerText.slice(0,900)'));
    const beforeApp = sentry.length;
    await evalJs(`window.__UNLU_QA_SENTRY__.triggerErrorBoundary('app')`);
    for (let i = 0; i < 40 && sentry.length === beforeApp; i++) await delay(100);
    assert(sentry.length > beforeApp, 'App ErrorBoundary produced no envelope');
    await evalJs('window.__UNLU_QA_SENTRY__.rejectAll()');
    const afterReject = sentry.length;
    await evalJs('window.__UNLU_QA_SENTRY__.triggerManualError()');
    await delay(300);
    assert(sentry.length === afterReject, 'Event sent after rejection');
    assert(firestoreWrites === 0, 'QA attempted a Firestore write');
    assert(!/Juan|Ignacio|Perez|42987654|154321|11071|SAWEB|unlu.edu.ar|eyJhbGci|secreto/i.test(sentry.join('')), 'Synthetic sensitive marker in final envelope');
    assert(sdkLoads > 0, 'Sentry SDK was not dynamically loaded');
    preview = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', '4180', '--strictPort'], { cwd: root, windowsHide: true, stdio: ['ignore', log, log] });
    for (let i = 0; i < 100; i++) {
        try { if ((await fetch('http://127.0.0.1:4180/')).ok) break; } catch {}
        await delay(100);
    }
    await send('Page.navigate', { url: 'http://127.0.0.1:4180/como-usar' });
    await delay(2000);
    assert(await evalJs('typeof window.__UNLU_QA_SENTRY__') === 'undefined', 'QA harness exposed in production preview');
    const summary = { browser: 'isolated headless Chrome', envelopesIntercepted: sentry.length,
        firestoreWriteRequests: firestoreWrites, externalRequestsIntercepted: externalBlocked,
        sensitiveMarkersDetected: false, sentToExternalServices: 0,
        checks: ['pending', 'diagnostics-only', 'manual', 'global', 'unhandled-rejection', 'warning-excluded', 'page-boundary', 'app-boundary', 'revocation', 'lazy-sdk', 'production-preview-no-harness'] };
    fs.writeFileSync(path.join(cache, 'browser-results.json'), JSON.stringify(summary, null, 2));
    console.log(JSON.stringify(summary, null, 2));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
} finally {
    if (socket?.readyState === 1) {
        try { await Promise.race([send('Browser.close'), delay(1000)]); } catch {}
        socket.close();
    }
    for (const item of pending.values()) item.resolve({});
    chrome.kill(); server.kill(); preview?.kill(); fs.closeSync(log);
}
