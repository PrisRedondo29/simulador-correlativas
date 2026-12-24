import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { build } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { sentryVitePlugin } from '@sentry/vite-plugin';
import { diagnosticAssetsPlugin, stripDistSourceMapsPlugin } from './sentryBuildPlugins';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const parent = path.join(projectRoot, 'node_modules/.cache/sentry-audit');
const listFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? listFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);

describe('Private source maps: real Vite/Sentry injection/PWA, simulated upload', () => {
    it.each(['no-credentials', 'upload-success', 'upload-failure', 'upload-throws'])(
        'cleans output and PWA in %s', async scenario => {
            fs.mkdirSync(parent, { recursive: true });
            const root = fs.mkdtempSync(path.join(parent, 'build-'));
            const outDir = path.join(root, 'dist');
            fs.writeFileSync(path.join(root, 'index.html'), '<html><head></head><body><script type="module" src="/entry.js"></script></body></html>');
            fs.writeFileSync(path.join(root, 'entry.js'), 'document.body.onclick = () => import("./diagnostics.js");');
            fs.writeFileSync(path.join(root, 'diagnostics.js'), 'export function fail() { throw new Error("synthetic"); }');
            const upload = scenario !== 'no-credentials';
            const attempted = [];
            let mapsDuringUpload = [];
            const run = build({
                configFile: false, envFile: false, root, logLevel: 'silent',
                build: { sourcemap: upload ? 'hidden' : false, outDir,
                    rollupOptions: { output: { manualChunks: id => id.endsWith('/diagnostics.js') ? 'vendor-diagnostics' : undefined } } },
                plugins: [
                    VitePWA({ manifest: false, workbox: { globPatterns: ['**/*.js', '**/*.html'],
                        globIgnores: ['**/*.map', 'assets/vendor-diagnostics-*.js'] } }),
                    ...(upload ? sentryVitePlugin({ telemetry: false, release: { create: false, finalize: false, inject: false },
                        sourcemaps: { upload: false, delete: false } }) : []),
                    {
                        name: 'simulated-sentry-upload',
                        async writeBundle() {
                            mapsDuringUpload = listFiles(outDir).filter(file => file.endsWith('.map'));
                            if (!upload) return;
                            expect(mapsDuringUpload.length).toBeGreaterThan(0);
                            const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
                            const registry = JSON.parse(html.match(/id="unlu-diagnostic-assets">(.*?)<\/script>/)[1]);
                            for (const [asset, debugId] of Object.entries(registry)) {
                                expect(debugId).toMatch(/^[a-f0-9-]{36}$/);
                                const code = fs.readFileSync(path.join(outDir, asset.slice(1)), 'utf8');
                                expect(code).toContain(debugId);
                                const map = JSON.parse(fs.readFileSync(path.join(outDir, `${asset.slice(1)}.map`), 'utf8'));
                                expect(map.debug_id || map.debugId).toBe(debugId);
                                expect(code).not.toContain('sourceMappingURL=');
                            }
                            attempted.push(scenario);
                            if (scenario === 'upload-throws') throw new Error('simulated upload exception');
                            const errorHandler = vi.fn();
                            try {
                                await (scenario === 'upload-failure'
                                    ? Promise.reject(new Error('simulated upload failure'))
                                    : Promise.resolve({ uploaded: true }));
                            } catch (error) { errorHandler(error); }
                            expect(errorHandler).toHaveBeenCalledTimes(scenario === 'upload-failure' ? 1 : 0);
                        },
                    },
                    diagnosticAssetsPlugin(), stripDistSourceMapsPlugin(),
                ],
            });
            if (scenario === 'upload-throws') await expect(run).rejects.toThrow('simulated upload exception');
            else await run;
            expect(listFiles(outDir).filter(file => file.endsWith('.map'))).toEqual([]);
            if (upload) expect(attempted).toEqual([scenario]);
            else expect(mapsDuringUpload).toEqual([]);
            const sw = path.join(outDir, 'sw.js');
            if (scenario !== 'upload-throws') expect(fs.existsSync(sw)).toBe(true);
            if (fs.existsSync(sw)) {
                const text = fs.readFileSync(sw, 'utf8');
                expect(text).not.toMatch(/\.map["']|vendor-diagnostics-/);
            }
        }, 60000,
    );

    it('fails closed when a map cannot be deleted, and forbids cleanup outside the project', () => {
        fs.mkdirSync(parent, { recursive: true });
        const root = fs.mkdtempSync(path.join(parent, 'cleanup-'));
        const outDir = path.join(root, 'dist');
        fs.mkdirSync(outDir);
        fs.writeFileSync(path.join(outDir, 'private.js.map'), '{}');
        const plugin = stripDistSourceMapsPlugin();
        plugin.configResolved({ root, build: { outDir } });
        const spy = vi.spyOn(fs, 'unlinkSync').mockImplementation(() => { throw new Error('simulated permission denied'); });
        try { expect(() => plugin.closeBundle.handler()).toThrow('simulated permission denied'); }
        finally { spy.mockRestore(); }
        plugin.closeBundle.handler();
        expect(() => plugin.configResolved({ root, build: { outDir: '..' } })).toThrow('inside the project');
    });
});
