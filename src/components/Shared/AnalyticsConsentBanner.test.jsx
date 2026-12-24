// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockAcceptAll = vi.fn();
const mockRejectAll = vi.fn();
const mockUpdateConsent = vi.fn();

let mockConsentState = {
    version: 2,
    updatedAt: null,
    categories: {
        analytics: 'pending',
        diagnostics: 'pending',
    },
};

vi.mock('../../services/privacyConsentService', () => ({
    getPrivacyConsentState: () => mockConsentState,
    isPrivacyConsentBannerPending: () =>
        mockConsentState.categories.analytics === 'pending' ||
        mockConsentState.categories.diagnostics === 'pending',
    acceptAllPrivacyConsent: async () => {
        mockConsentState = {
            version: 2,
            updatedAt: '2026-11-28T00:00:00.000Z',
            categories: { analytics: 'accepted', diagnostics: 'accepted' },
        };
        mockAcceptAll();
        return mockConsentState;
    },
    rejectAllPrivacyConsent: async () => {
        mockConsentState = {
            version: 2,
            updatedAt: '2026-11-28T00:00:00.000Z',
            categories: { analytics: 'rejected', diagnostics: 'rejected' },
        };
        mockRejectAll();
        return mockConsentState;
    },
    updatePrivacyConsent: async (categories) => {
        mockConsentState = {
            version: 2,
            updatedAt: '2026-11-28T00:00:00.000Z',
            categories: {
                analytics: categories.analytics ?? mockConsentState.categories.analytics,
                diagnostics: categories.diagnostics ?? mockConsentState.categories.diagnostics,
            },
        };
        mockUpdateConsent(categories);
        return mockConsentState;
    },
}));

vi.mock('@heroui/react', () => ({
    Button: ({ children, onPress, isDisabled }) => (
        <button type="button" disabled={isDisabled} onClick={onPress}>
            {children}
        </button>
    ),
    Switch: ({ 'aria-label': ariaLabel, isSelected, onValueChange, isDisabled }) => (
        <input
            type="checkbox"
            aria-label={ariaLabel}
            checked={Boolean(isSelected)}
            disabled={isDisabled}
            onChange={(e) => onValueChange?.(e.target.checked)}
        />
    ),
}));

import AnalyticsConsentBanner from './AnalyticsConsentBanner';

describe('AnalyticsConsentBanner - Consentimiento modular v2.0.0 sin patrones manipulativos', () => {
    beforeEach(() => {
        mockConsentState = {
            version: 2,
            updatedAt: null,
            categories: {
                analytics: 'pending',
                diagnostics: 'pending',
            },
        };
        mockAcceptAll.mockClear();
        mockRejectAll.mockClear();
        mockUpdateConsent.mockClear();
    });

    afterEach(() => {
        cleanup();
    });

    it('permite Rechazar todo desactivando ambas categorías y ocultando el banner', async () => {
        render(
            <MemoryRouter>
                <AnalyticsConsentBanner />
            </MemoryRouter>,
        );

        expect(screen.getByText(/Preferencias de privacidad y mejoras/i)).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: /Rechazar todo/i }));

        await waitFor(() => {
            expect(mockRejectAll).toHaveBeenCalledTimes(1);
            expect(screen.queryByText(/Preferencias de privacidad y mejoras/i)).toBeNull();
        });
    });

    it('permite Aceptar todo activando ambas categorías', async () => {
        render(
            <MemoryRouter>
                <AnalyticsConsentBanner />
            </MemoryRouter>,
        );

        fireEvent.click(screen.getByRole('button', { name: /Aceptar todo/i }));

        await waitFor(() => {
            expect(mockAcceptAll).toHaveBeenCalledTimes(1);
            expect(screen.queryByText(/Preferencias de privacidad y mejoras/i)).toBeNull();
        });
    });

    it('permite Personalizar preferencias con ambas opciones desmarcadas por defecto y guardar solo la elegida', async () => {
        render(
            <MemoryRouter>
                <AnalyticsConsentBanner />
            </MemoryRouter>,
        );

        fireEvent.click(screen.getByRole('button', { name: /Personalizar preferencias/i }));

        const analyticsSwitch = screen.getByLabelText(/Activar analítica de uso/i);
        const diagnosticsSwitch = screen.getByLabelText(/Activar diagnósticos técnicos/i);

        // Ninguna opción preseleccionada sin autorización previa
        expect(analyticsSwitch.checked).toBe(false);
        expect(diagnosticsSwitch.checked).toBe(false);

        // El usuario activa solo Diagnósticos técnicos (Sentry)
        fireEvent.click(diagnosticsSwitch);
        expect(analyticsSwitch.checked).toBe(false);
        expect(diagnosticsSwitch.checked).toBe(true);

        fireEvent.click(screen.getByRole('button', { name: /Guardar selección/i }));

        await waitFor(() => {
            expect(mockUpdateConsent).toHaveBeenCalledWith({
                analytics: 'rejected',
                diagnostics: 'accepted',
            });
            expect(screen.queryByText(/Preferencias de privacidad y mejoras/i)).toBeNull();
        });
    });
});
