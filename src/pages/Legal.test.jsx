// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PlanProvider } from '../context/PlanContext';
import Legal from './Legal';

describe('Legal - Transparencia de datos y consentimiento modular', () => {
    afterEach(() => {
        cleanup();
    });

    it('describe PostHog US, el UID pseudónimo, Sentry y las opciones de EmailJS', () => {
        render(
            <MemoryRouter>
                <PlanProvider>
                    <Legal />
                </PlanProvider>
            </MemoryRouter>,
        );

        expect(screen.getAllByText(/PostHog Cloud US/i).length).toBeGreaterThanOrEqual(2);
        expect(screen.queryByText(/PostHog Cloud EU/i)).toBeNull();
        expect(screen.getAllByText(/No se informa aquí el plazo de conservación configurado por el proveedor/i)).toHaveLength(2);
        expect(screen.getByText(/UID de Firebase como identificador pseudónimo/i)).toBeTruthy();
        expect(screen.getByText(/Diagnóstico opcional de errores \(Sentry\)/i)).toBeTruthy();
        expect(screen.getByText(/UID de Firebase para relacionar la consulta/i)).toBeTruthy();
        expect(screen.getByText(/Respaldos exportados manualmente/i)).toBeTruthy();
        expect(
            screen.getByText(
                (_, el) =>
                    el?.tagName === 'P' &&
                    /no elimina los datos ya enviados.*tampoco elimina automáticamente eventos históricos de PostHog/i.test(
                        el.textContent || '',
                    ),
            ),
        ).toBeTruthy();
    });
});
