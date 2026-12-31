import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Inter alojada localmente', () => {
    it('no deja referencias a Google Fonts en el HTML, los estilos ni la configuración', () => {
        for (const file of ['index.html', 'src/main.css', 'vite.config.js', 'vercel.json']) {
            expect(readFileSync(file, 'utf8'), file).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
        }
    });

    it('declara los pesos 400 a 700 con archivos existentes y conserva la licencia', () => {
        const css = readFileSync('src/main.css', 'utf8');
        const urls = [...css.matchAll(/url\('(\/fonts\/inter\/[^']+)'\)/g)].map((match) => match[1]);

        expect(urls).toEqual(
            [400, 500, 600, 700].map((weight) => `/fonts/inter/inter-latin-${weight}-normal.woff2`),
        );
        urls.forEach((url) => expect(existsSync(`public${url}`), url).toBe(true));
        expect(readFileSync('public/fonts/inter/LICENSE.txt', 'utf8')).toMatch(/SIL OPEN FONT LICENSE Version 1\.1/i);
    });
});
