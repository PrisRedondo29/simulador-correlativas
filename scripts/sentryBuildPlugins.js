import fs from 'node:fs';
import path from 'node:path';

const ASSET_TAG_ID = 'unlu-diagnostic-assets';

/** Exact build-owned paths; no stack-provided names become an allowlist. */
export function diagnosticAssetsPlugin() {
    let root;
    let base;
    return {
        name: 'unlu-diagnostic-assets',
        configResolved(config) {
            root = config.root;
            base = config.base;
        },
        transformIndexHtml: {
            order: 'post',
            handler(_html, context) {
                const files = {};
                if (context.bundle) {
                    for (const output of Object.values(context.bundle)) {
                        if (output.type !== 'chunk') continue;
                        const match = output.code.match(/sentry-dbid-([a-f0-9-]{36})|debugId=([a-f0-9-]{36})/i);
                        const debugId = match?.[1] || match?.[2];
                        files[`${base}${output.fileName}`] = debugId || null;
                    }
                } else {
                    const walk = (dir) => {
                        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                            const fullPath = path.join(dir, entry.name);
                            if (entry.isDirectory()) walk(fullPath);
                            else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(test|d)\./.test(entry.name)) {
                                files[`/${path.relative(root, fullPath).replaceAll('\\', '/')}`] = null;
                            }
                        }
                    };
                    walk(path.join(root, 'src'));
                }
                return [{
                    tag: 'script',
                    attrs: { type: 'application/json', id: ASSET_TAG_ID },
                    children: JSON.stringify(files).replaceAll('<', '\\u003c'),
                    injectTo: 'head',
                }];
            },
        },
    };
}

/** Runs after upload/PWA hooks, including failed builds. Any cleanup failure fails the build. */
export function stripDistSourceMapsPlugin() {
    let targetDir;
    const cleanup = () => {
        if (!targetDir || !fs.existsSync(targetDir)) return;
        const walk = (dir) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const fullPath = path.join(dir, entry.name);
                if (entry.isSymbolicLink()) throw new Error('Unsafe symlink in build output');
                if (entry.isDirectory()) walk(fullPath);
                else if (/\.map$/i.test(entry.name)) fs.unlinkSync(fullPath);
            }
        };
        walk(targetDir);
    };
    return {
        name: 'unlu-strip-dist-sourcemaps',
        apply: 'build',
        configResolved(config) {
            targetDir = path.resolve(config.root, config.build.outDir);
            const relative = path.relative(config.root, targetDir);
            if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
                throw new Error('Source map cleanup requires an output directory inside the project');
            }
        },
        closeBundle: { order: 'post', sequential: true, handler: cleanup },
    };
}
