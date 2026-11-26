// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import storageRepository from '../services/storageRepository';
import { usePageTracking } from './usePageTracking';

const { trackActiveFeatureTime } = vi.hoisted(() => ({ trackActiveFeatureTime: vi.fn() }));

vi.mock('../services/analyticsService', async () => {
    const { default: storage } = await import('../services/storageRepository');
    return {
        getAnalyticsConsent: storage.getAnalyticsConsent,
        trackActiveFeatureTime,
        trackPageView: vi.fn(),
    };
});

afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
});

it('solo mide el tiempo desde el consentimiento vigente y descarta el intervalo al revocar', () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    window.location.href = 'http://localhost:5173/simulador';
    const { unmount } = renderHook(usePageTracking, { wrapper: BrowserRouter });

    now += 10_000;
    storageRepository.setAnalyticsConsent('accepted');
    now += 3_000;
    window.dispatchEvent(new Event('pagehide'));
    expect(trackActiveFeatureTime).toHaveBeenCalledExactlyOnceWith({
        route: '/simulador',
        feature: 'simulador',
        activeSeconds: 3,
    });

    window.dispatchEvent(new Event('pointerdown'));
    now += 6_000;
    storageRepository.setAnalyticsConsent('rejected');
    now += 10_000;
    window.dispatchEvent(new Event('pagehide'));
    expect(trackActiveFeatureTime).toHaveBeenCalledTimes(1);

    storageRepository.setAnalyticsConsent('accepted');
    now += 2_000;
    window.dispatchEvent(new Event('pagehide'));
    expect(trackActiveFeatureTime).toHaveBeenLastCalledWith({
        route: '/simulador',
        feature: 'simulador',
        activeSeconds: 2,
    });
    unmount();
});
