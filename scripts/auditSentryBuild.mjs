// Full application builds with real Sentry debug-ID injection and simulated uploads only.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { build, loadConfigFromFile } from 'vite';
import { sentryVitePlugin } from '@sentry/vite-plugin';

const root = process.cwd();
if (process.env.SENTRY_AUTH_TOKEN) throw new Error('Remove upload credentials for this offline audit');
const listFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? listFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
const reports = [];
for (const scenario of ['upload-success', 'upload-failure']) {
    const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' });
    if (!loaded) throw new Error('Missing Vite configuration');
    const outDir = path.join(root, 'node_modules/.cache/sentry-audit', scenario);
    let simulatedUpload;
    const config = loaded.config;
    await build({
        ...config, configFile: false, logLevel: 'error',
        build: { ...config.build, sourcemap: 'hidden', outDir },
        plugins: [
            ...(config.plugins || []),
            sentryVitePlugin({ telemetry: false, release: { create: false, finalize: false, inject: false },
                sourcemaps: { upload: false, delete: false } }),
            {
                name: 'audit-simulated-upload',
                async writeBundle() {
                    const files = listFiles(outDir);
                    const maps = files.filter(file => file.endsWith('.map'));
                    if (!maps.length) throw new Error('No source maps generated for upload simulation');
                    const html = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
                    const registry = JSON.parse(html.match(/id="unlu-diagnostic-assets">(.*?)<\/script>/)[1]);
                    let correlated = 0;
                    for (const [asset, debugId] of Object.entries(registry)) {
                        if (!debugId) throw new Error('Missing artifact debug ID');
                        const code = fs.readFileSync(path.join(outDir, asset.slice(1)), 'utf8');
                        const map = JSON.parse(fs.readFileSync(path.join(outDir, `${asset.slice(1)}.map`), 'utf8'));
                        if (!code.includes(debugId) || (map.debug_id || map.debugId) !== debugId) {
                            throw new Error('Artifact/source map/registry mismatch');
                        }
                        correlated++;
                    }
                    let handledFailures = 0;
                    const upload = async () => {
                        if (scenario === 'upload-failure') throw new Error('Simulated upload failure');
                        return { uploaded: true };
                    };
                    try { await upload(); }
                    catch { handledFailures++; }
                    simulatedUpload = { outcome: scenario, mapsAvailable: maps.length,
                        correlatedArtifacts: correlated, handledFailures };
                    // Deliberately no network. The catch models the configured nonfatal errorHandler.
                },
            },
        ],
    });
    const files = listFiles(outDir);
    const mapsRemaining = files.filter(file => file.endsWith('.map')).length;
    const sw = fs.readFileSync(path.join(outDir, 'sw.js'), 'utf8');
    const forbiddenPrecache = /\.map["']|vendor-diagnostics-/.test(sw);
    if (mapsRemaining || forbiddenPrecache) throw new Error('Unsafe build artifacts');
    reports.push({ scenario, simulatedUpload, mapsRemaining, forbiddenPrecache });
}
fs.writeFileSync(path.join(root, 'node_modules/.cache/sentry-audit/full-build-simulations.json'), JSON.stringify(reports, null, 2));
console.log(JSON.stringify(reports, null, 2));
