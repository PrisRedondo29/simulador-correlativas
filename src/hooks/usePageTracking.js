/**
 * Hook que actualiza metadatos SEO por ruta, trackea cada vista única (`$pageview`)
 * y mide tiempo activo estimado por pantalla descontando inactividad y pestaña oculta.
 */
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { applyRouteSeo } from '../config/routeSeo';
import { getAnalyticsConsent, trackActiveFeatureTime, trackPageView } from '../services/analyticsService';
import { initializeConsentedProviders } from '../services/privacyConsentService';
import { subscribeStorageChanges } from '../services/storageRepository';
import { createActiveTimeTracker } from '../utils/analyticsActiveTime';

const INTERACTION_THROTTLE_MS = 2000;

export function usePageTracking() {
    const location = useLocation();
    const trackerRef = useRef(
        /** @type {ReturnType<typeof createActiveTimeTracker> | null} */ (null),
    );

    useEffect(() => {
        if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
        let lastRecordedInteraction = 0;
        const syncTrackerConsent = () => {
            if (getAnalyticsConsent() !== 'accepted') {
                trackerRef.current = null;
                return;
            }
            if (trackerRef.current) return;

            const tracker = createActiveTimeTracker({
                onFlush: ({ route, feature, activeSeconds }) => {
                    trackActiveFeatureTime({ route, feature, activeSeconds });
                },
                initialVisible: document.visibilityState !== 'hidden',
            });
            trackerRef.current = tracker;
            tracker.startRoute(window.location.pathname || '/');
            lastRecordedInteraction = 0;
        };
        syncTrackerConsent();
        void initializeConsentedProviders();
        const unsubscribeConsent = subscribeStorageChanges(syncTrackerConsent);

        const handleInteraction = () => {
            if (!trackerRef.current) return;
            const now = Date.now();
            if (now - lastRecordedInteraction < INTERACTION_THROTTLE_MS) return;
            lastRecordedInteraction = now;
            trackerRef.current.recordInteraction();
        };

        const handleVisibilityChange = () => {
            trackerRef.current?.setVisible(document.visibilityState !== 'hidden');
        };

        const handlePageHide = () => {
            trackerRef.current?.flush();
        };

        const interactionEvents = ['pointerdown', 'keydown', 'scroll', 'touchstart'];
        interactionEvents.forEach((ev) =>
            window.addEventListener(ev, handleInteraction, { passive: true }),
        );
        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('pagehide', handlePageHide);

        return () => {
            interactionEvents.forEach((ev) => window.removeEventListener(ev, handleInteraction));
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('pagehide', handlePageHide);
            unsubscribeConsent();
            trackerRef.current?.flush();
            trackerRef.current = null;
        };
    }, []);

    useEffect(() => {
        applyRouteSeo(location.pathname);
        trackPageView({ path: location.pathname });
        trackerRef.current?.startRoute(location.pathname);
    }, [location.pathname]);
}
