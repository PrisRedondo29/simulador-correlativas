// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, waitFor, fireEvent, cleanup } from '@testing-library/react';
import storageRepository, { STORAGE_KEYS } from '../services/storageRepository';
import { auth } from '../services/firebase';
import {
    SYNC_STATUS,
    buildExportBackupPayload,
    computeBundleHash,
} from '../utils/Sync/syncStateMachine';

// ─── Mocks exclusivos del borde Firebase / red / toast ────────────────────────
let authObserverCallback = null;

const mockFetchCloudBundle = vi.fn();
const mockUploadAcademicSnapshot = vi.fn();
const mockGetUserData = vi.fn();
const mockGetUserRole = vi.fn();
const mockDeleteUserCloudData = vi.fn();
const mockLogout = vi.fn();
const mockReauthenticateWithGoogle = vi.fn();
const mockDeleteCurrentAuthUser = vi.fn();
const mockAddToast = vi.fn();

vi.mock('firebase/auth', () => ({
    onAuthStateChanged: (_auth, cb) => {
        authObserverCallback = cb;
        return () => {
            authObserverCallback = null;
        };
    },
}));

vi.mock('../services/firebase', () => ({
    auth: {},
    db: {},
}));

vi.mock('../services/authService', () => ({
    loginConGoogle: vi.fn(),
    logout: (...args) => mockLogout(...args),
    reauthenticateWithGoogle: (...args) => mockReauthenticateWithGoogle(...args),
    deleteCurrentAuthUser: (...args) => mockDeleteCurrentAuthUser(...args),
}));

vi.mock('../services/logService', () => ({
    logError: vi.fn(),
}));

vi.mock('../services/analyticsService', () => ({
    syncAnalyticsAuthUser: vi.fn(),
    trackAccountDeleted: vi.fn(),
    trackCloudSyncResult: vi.fn(),
    trackLogin: vi.fn(),
    trackLogout: vi.fn(),
}));

vi.mock('../services/dbService', () => ({
    getUserData: (...args) => mockGetUserData(...args),
    getUserRole: (...args) => mockGetUserRole(...args),
    deleteUserCloudData: (...args) => mockDeleteUserCloudData(...args),
}));

// Mantenemos adoptRemoteSnapshot real para verificar efectos locales de sincronización.
vi.mock('../services/syncService', async () => {
    const actual = await vi.importActual('../services/syncService');
    return {
        ...actual,
        fetchCloudBundle: (...args) => mockFetchCloudBundle(...args),
        uploadAcademicSnapshot: (...args) => mockUploadAcademicSnapshot(...args),
    };
});

// Mock liviano de @heroui/react para probar el comportamiento real de SyncModal y SyncStatusMenu en happy-dom
vi.mock('@heroui/react', () => ({
    addToast: (...args) => mockAddToast(...args),
    Spinner: () => <span data-testid="spinner" />,
    Popover: ({ children }) => <div>{children}</div>,
    PopoverTrigger: ({ children }) => <div>{children}</div>,
    PopoverContent: ({ children }) => <div>{children}</div>,
    Modal: ({ isOpen, children }) => (isOpen ? <div role="dialog">{children}</div> : null),
    ModalContent: ({ children }) => <div>{children}</div>,
    ModalHeader: ({ children }) => <div>{children}</div>,
    ModalBody: ({ children }) => <div>{children}</div>,
    ModalFooter: ({ children }) => <div>{children}</div>,
    Button: ({ children, onPress, isDisabled, className, 'aria-label': ariaLabel }) => (
        <button
            type="button"
            disabled={isDisabled}
            onClick={onPress}
            className={className}
            aria-label={ariaLabel}
        >
            {children}
        </button>
    ),
}));

import { AuthProvider, useAuth } from './AuthContext';
import { createSessionClearSignal, parseSessionClearSignal, getSessionClearSignalStorageKey } from '../utils/sessionClearSignal';
import SyncModal from '../components/SyncModal';
import SyncStatusMenu from '../components/Sync/SyncStatusMenu';

function createActiveSession() {
    window.localStorage.setItem(
        'auth_session',
        JSON.stringify({ expiry: Date.now() + 60 * 60 * 1000, rememberMe: true }),
    );
}

function emitSessionClearSignal({ reason, previousUid, targetUid = null }) {
    const emitted = storageRepository.clearLocalUserData({ reason, previousUid, targetUid });
    window.dispatchEvent(
        new StorageEvent('storage', {
            key: emitted.key,
            newValue: emitted.value,
        }),
    );
}

function makeCloudResponse(bundle, syncRevision = 1, rawDoc = null) {
    return {
        exists: true,
        syncRevision,
        bundle,
        hash: computeBundleHash(bundle),
        isEmpty:
            Object.keys(bundle.progreso || {}).length === 0 &&
            Object.keys(bundle.cursada || {}).length === 0 &&
            Object.keys(bundle.simulaciones || {}).length === 0,
        config: rawDoc?.config ?? null,
        rawDoc: rawDoc ?? { uid: 'uid-1', syncRevision, progreso: bundle.progreso },
    };
}

function AuthHarness({ onAuth }) {
    const ctx = useAuth();
    React.useEffect(() => {
        onAuth(ctx);
    }, [ctx, onAuth]);

    return (
        <div>
            <span data-testid="sync-status">{ctx.syncState.status}</span>
            <span data-testid="sync-online">{String(ctx.syncState.isOnline)}</span>
            <span data-testid="sync-revision">{String(ctx.syncState.syncRevision)}</span>
            <span data-testid="show-modal">{String(ctx.showSyncModal)}</span>
            <span data-testid="loading">{String(ctx.loading)}</span>
            <span data-testid="has-backup">{String(Boolean(ctx.recoveryBackup))}</span>
            <span data-testid="alias">{ctx.userData?.config?.alias || ''}</span>
        </div>
    );
}

function renderWithAuth({ includeStatusMenu = false } = {}) {
    const authBox = { current: null };
    const handleAuth = (ctx) => {
        authBox.current = ctx;
    };
    render(
        <AuthProvider>
            <SyncModal />
            {includeStatusMenu && <SyncStatusMenu plan="17.14" variant="light-bar" />}
            <AuthHarness onAuth={handleAuth} />
        </AuthProvider>,
    );
    return authBox;
}

describe('AuthContext + SyncModal - Integración React completa (Etapa 6A.2)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.clear();
        auth.currentUser = null;
        authObserverCallback = null;
        mockGetUserRole.mockResolvedValue('user');
        mockLogout.mockResolvedValue(undefined);
        Object.defineProperty(window.navigator, 'onLine', {
            configurable: true,
            value: true,
        });
    });

    afterEach(() => {
        cleanup();
    });

    it('al iniciar sesión con datos divergentes NO sobrescribe localStorage, abre SyncModal y al elegir nube crea backup de recuperación', async () => {
        createActiveSession();
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        storageRepository.setSyncMeta({
            syncRevision: 5,
            lastSyncedHash: null,
            lastSyncedUid: 'uid-1',
            lastSyncedAt: null,
        }, { silent: true });

        const remoteBundle = {
            progreso: { '17.14': { '11071': 'Aprobado', '11072': 'Promocionado' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        mockFetchCloudBundle.mockResolvedValue(makeCloudResponse(remoteBundle, 5));

        renderWithAuth();

        await act(async () => {
            await authObserverCallback({ uid: 'uid-1', email: 'estudiante@unlu.edu.ar' });
        });

        // 1. Se abre el modal de conflicto y localStorage sigue 100% intacto
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.CONFLICT);
        expect(screen.getByTestId('show-modal').textContent).toBe('true');
        expect(
            screen.getByText('Diferencias entre este dispositivo y la nube'),
        ).toBeTruthy();
        expect(storageRepository.getProgreso('17.14')).toEqual({ '11071': 'Aprobado' });

        // 2. El estudiante hace clic en "Usar datos de la nube"
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Usar datos de la nube/i }));
        });

        await waitFor(() => {
            expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.SYNCED);
        });
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
        expect(screen.getByTestId('has-backup').textContent).toBe('true');
        expect(storageRepository.getProgreso('17.14')).toEqual({
            '11071': 'Aprobado',
            '11072': 'Promocionado',
        });
        expect(storageRepository.getRecoveryBackup()?.bundle.progreso['17.14']).toEqual({
            '11071': 'Aprobado',
        });
    });

    it('al iniciar otra cuenta descarta los datos locales y carga únicamente los datos remotos de la cuenta nueva', async () => {
        createActiveSession();
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        storageRepository.setPlanActivo('17.14', { silent: true });
        storageRepository.setSyncMeta(
            {
                syncRevision: 3,
                lastSyncedHash: computeBundleHash(storageRepository.readAcademicBundle()),
                lastSyncedUid: 'uid-cuenta-A',
                lastSyncedAt: '2026-11-19T12:00:00Z',
            },
            { silent: true },
        );

        const cloudB = {
            progreso: { '17.14': { '11074': 'Regular' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(cloudB, 2, {
                uid: 'uid-cuenta-B',
                syncRevision: 2,
                config: { planActivo: '20.08' },
            }),
        );

        renderWithAuth();

        await act(async () => {
            await authObserverCallback({ uid: 'uid-cuenta-B', email: 'cuentab@unlu.edu.ar' });
        });

        await waitFor(() => {
            expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.SYNCED);
        });
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
        expect(storageRepository.getSyncMeta()?.lastSyncedUid).toBe('uid-cuenta-B');
        expect(storageRepository.getSyncMeta()?.syncRevision).toBe(2);
        expect(storageRepository.getProgreso('17.14')).toEqual({ '11074': 'Regular' });
        expect(storageRepository.getPlanActivo()).toBe('20.08');
        expect(storageRepository.getRecoveryBackup()).toBeNull();
    });

    it('una señal de limpieza A→B no invalida B aunque llegue antes de finalizar su consulta', async () => {
        const oldBundle = {
            progreso: { '17.14': { '11071': 'Aprobado' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        const newBundle = {
            progreso: { '20.08': { '21001': 'Regular' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        storageRepository.setProgreso('17.14', oldBundle.progreso['17.14'], { silent: true });
        storageRepository.setPlanActivo('17.14', { silent: true });
        storageRepository.setSyncMeta({
            syncRevision: 4,
            lastSyncedHash: computeBundleHash(oldBundle),
            lastSyncedUid: 'uid-A',
            lastSyncedAt: null,
        }, { silent: true });
        mockFetchCloudBundle.mockResolvedValueOnce(makeCloudResponse(oldBundle, 4));
        const authBox = renderWithAuth();
        const userA = { uid: 'uid-A', email: 'a@unlu.edu.ar' };
        auth.currentUser = userA;
        await act(async () => { await authObserverCallback(userA); });

        let resolveB;
        mockFetchCloudBundle.mockReturnValueOnce(
            new Promise((resolve) => { resolveB = resolve; }),
        );
        const userB = { uid: 'uid-B', email: 'b@unlu.edu.ar' };
        auth.currentUser = userB;
        let switchRequest;
        act(() => { switchRequest = authObserverCallback(userB); });
        const identitySignal = createSessionClearSignal({
            reason: 'identity-change', previousUid: 'uid-A', targetUid: 'uid-B',
        });
        const parsedIdentitySignal = parseSessionClearSignal(identitySignal);
        expect(parsedIdentitySignal.reason).toBe('identity-change');

        await act(async () => {
            window.dispatchEvent(new StorageEvent('storage', {
                key: getSessionClearSignalStorageKey(parsedIdentitySignal.signalId),
                newValue: identitySignal,
            }));
        });
        expect(authBox.current.user?.uid).toBe('uid-B');
        expect(authBox.current.isAuthenticated).toBe(true);
        expect(authBox.current.loading).toBe(true);
        expect(storageRepository.readAcademicBundle().progreso).toEqual({});
        expect(storageRepository.getPlanActivo()).toBeNull();

        resolveB(makeCloudResponse(newBundle, 1, {
            uid: 'uid-B',
            syncRevision: 1,
            config: { planActivo: '20.08' },
        }));
        await act(async () => { await switchRequest; });
        expect(authBox.current.user?.uid).toBe('uid-B');
        expect(authBox.current.loading).toBe(false);
        expect(storageRepository.getProgreso('20.08')).toEqual({ '21001': 'Regular' });
        expect(storageRepository.getProgreso('17.14')).toBeNull();
    });

    it('logout borra datos académicos, respaldo y metadatos, conserva preferencias y no permite que una consulta pendiente los restaure', async () => {
        const oldBundle = {
            progreso: { '17.14': { '11071': 'Aprobado' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        storageRepository.setProgreso('17.14', oldBundle.progreso['17.14'], { silent: true });
        storageRepository.setSyncMeta({
            syncRevision: 4,
            lastSyncedHash: computeBundleHash(oldBundle),
            lastSyncedUid: 'uid-cuenta-A',
            lastSyncedAt: '2026-11-19T12:00:00Z',
        }, { silent: true });
        storageRepository.saveRecoveryBackup(oldBundle, { sourceUid: 'uid-cuenta-A' });
        storageRepository.setPlanActivo('17.14', { silent: true });
        storageRepository.setRaw(STORAGE_KEYS.THEME, 'dark', { silent: true });

        let resolveCloud;
        mockFetchCloudBundle.mockReturnValue(new Promise((resolve) => { resolveCloud = resolve; }));
        const authBox = renderWithAuth();
        const authPending = authObserverCallback({ uid: 'uid-cuenta-A', email: 'a@unlu.edu.ar' });

        await act(async () => {
            await authBox.current.signOut();
        });
        expect(storageRepository.readAcademicBundle().progreso).toEqual({});
        expect(storageRepository.getSyncMeta()).toBeNull();
        expect(storageRepository.getRecoveryBackup()).toBeNull();
        expect(storageRepository.getPlanActivo()).toBeNull();
        expect(storageRepository.getRaw(STORAGE_KEYS.THEME)).toBe('dark');

        resolveCloud(makeCloudResponse(oldBundle, 4));
        await act(async () => { await authPending; });
        expect(storageRepository.readAcademicBundle().progreso).toEqual({});
        expect(storageRepository.getSyncMeta()).toBeNull();
    });

    it('logout limpia datos locales aunque Firebase Auth rechace cerrar la sesión', async () => {
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        storageRepository.setPlanActivo('17.14', { silent: true });
        storageRepository.setSyncMeta({
            syncRevision: 2,
            lastSyncedHash: 'hash',
            lastSyncedUid: 'uid-A',
            lastSyncedAt: null,
        }, { silent: true });
        storageRepository.saveRecoveryBackup({ progreso: { '17.14': { '11071': 'Aprobado' } } });
        mockLogout.mockRejectedValueOnce(new Error('auth/network-request-failed'));
        const authBox = renderWithAuth();

        await act(async () => { await authBox.current.signOut({ discardUnsynced: true }); });

        expect(authBox.current.isAuthenticated).toBe(false);
        expect(storageRepository.readAcademicBundle().progreso).toEqual({});
        expect(storageRepository.getPlanActivo()).toBeNull();
        expect(storageRepository.getSyncMeta()).toBeNull();
        expect(storageRepository.getRecoveryBackup()).toBeNull();
    });

    it('la señal de otra pestaña libera loading y una consulta antigua no afecta la sesión nueva', async () => {
        const oldBundle = {
            progreso: { '17.14': { '11071': 'Aprobado' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        const newBundle = {
            progreso: { '20.08': { '21001': 'Regular' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        storageRepository.setProgreso('17.14', oldBundle.progreso['17.14'], { silent: true });
        storageRepository.setPlanActivo('17.14', { silent: true });
        storageRepository.setSyncMeta({
            syncRevision: 4,
            lastSyncedHash: computeBundleHash(oldBundle),
            lastSyncedUid: 'uid-A',
            lastSyncedAt: null,
        }, { silent: true });

        let resolveOldQuery;
        let resolveNewQuery;
        mockFetchCloudBundle.mockImplementation((uid) => new Promise((resolve) => {
            if (uid === 'uid-A') resolveOldQuery = resolve;
            else resolveNewQuery = resolve;
        }));
        const authBox = renderWithAuth();

        let oldRequest;
        act(() => { oldRequest = authObserverCallback({ uid: 'uid-A', email: 'a@unlu.edu.ar' }); });
        expect(authBox.current.loading).toBe(true);

        await act(async () => emitSessionClearSignal({ reason: 'logout', previousUid: 'uid-cuenta-A' }));
        expect(authBox.current.isAuthenticated).toBe(false);
        expect(authBox.current.loading).toBe(false);
        expect(storageRepository.readAcademicBundle().progreso).toEqual({});

        let newRequest;
        act(() => { newRequest = authObserverCallback({ uid: 'uid-B', email: 'b@unlu.edu.ar' }); });
        expect(authBox.current.isAuthenticated).toBe(true);
        expect(authBox.current.loading).toBe(true);

        resolveOldQuery(makeCloudResponse(oldBundle, 4));
        await act(async () => { await oldRequest; });
        expect(authBox.current.user?.uid).toBe('uid-B');
        expect(authBox.current.loading).toBe(true);
        expect(storageRepository.readAcademicBundle().progreso).toEqual({});

        resolveNewQuery(makeCloudResponse(newBundle, 1, {
            uid: 'uid-B',
            syncRevision: 1,
            config: { planActivo: '20.08' },
        }));
        await act(async () => { await newRequest; });
        expect(authBox.current.loading).toBe(false);
        expect(storageRepository.getProgreso('20.08')).toEqual({ '21001': 'Regular' });
        expect(storageRepository.getProgreso('17.14')).toBeNull();
        expect(storageRepository.getPlanActivo()).toBe('20.08');
    });

    it('el visitante conserva sus datos locales y, al iniciar sesión, elige sin que se mezclen con la cuenta', async () => {
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        storageRepository.setPlanActivo('17.14', { silent: true });
        const remote = {
            progreso: { '17.14': { '11072': 'Regular' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(remote, 1, {
                uid: 'uid-cuenta-B',
                syncRevision: 1,
                config: { planActivo: '20.08' },
            }),
        );
        const authBox = renderWithAuth();

        await act(async () => { await authObserverCallback(null); });
        expect(storageRepository.getProgreso('17.14')).toEqual({ '11071': 'Aprobado' });
        expect(storageRepository.getPlanActivo()).toBe('17.14');

        await act(async () => {
            await authObserverCallback({ uid: 'uid-cuenta-B', email: 'b@unlu.edu.ar' });
        });
        // Nada cambia hasta que la persona elige.
        expect(screen.getByText('¿Con qué avance querés seguir?')).toBeTruthy();
        expect(storageRepository.getProgreso('17.14')).toEqual({ '11071': 'Aprobado' });
        expect(storageRepository.getPlanActivo()).toBe('17.14');
        expect(mockUploadAcademicSnapshot).not.toHaveBeenCalled();

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Usar el de mi cuenta' }));
        });
        expect(storageRepository.getProgreso('17.14')).toEqual({ '11072': 'Regular' });
        expect(storageRepository.getPlanActivo()).toBe('20.08');
        expect(storageRepository.getRecoveryBackup()?.bundle.progreso['17.14']).toEqual({
            '11071': 'Aprobado',
        });
        expect(authBox.current.isAuthenticated).toBe(true);
    });

    it('una señal de cierre en otra pestaña descarta la copia local y el estado autenticado', async () => {
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        storageRepository.setSyncMeta({
            syncRevision: 1,
            lastSyncedHash: null,
            lastSyncedUid: 'uid-cuenta-A',
            lastSyncedAt: null,
        }, { silent: true });
        const authBox = renderWithAuth();
        await act(async () => {
            await authObserverCallback({ uid: 'uid-cuenta-A', email: 'a@unlu.edu.ar' });
        });

        await act(async () => emitSessionClearSignal({ reason: 'logout', previousUid: 'uid-A' }));
        expect(authBox.current.isAuthenticated).toBe(false);
        expect(storageRepository.readAcademicBundle().progreso).toEqual({});
        expect(storageRepository.getSyncMeta()).toBeNull();
    });

    it('regresiones 6A.2: setSimulacionLocal guarda solo local (pasa a pending sin escribir Firestore) y refetchUserData refresca alias sin borrar progreso local', async () => {
        createActiveSession();
        const syncedBundle = {
            progreso: { '17.14': { '11071': 'Aprobado' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(syncedBundle, 4, {
                uid: 'uid-1',
                syncRevision: 4,
                config: { alias: 'Pris' },
            }),
        );

        const authBox = renderWithAuth();

        await act(async () => {
            await authObserverCallback({ uid: 'uid-1', email: 'estudiante@unlu.edu.ar' });
        });
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.SYNCED);
        expect(screen.getByTestId('alias').textContent).toBe('Pris');

        // 1. Guardar simulación local NO dispara subida inmediata a la nube y marca pending automáticamente
        act(() => {
            authBox.current.setSimulacionLocal('17.14', { anioFinal: 2029, historial: [] });
        });

        expect(mockUploadAcademicSnapshot).not.toHaveBeenCalled();
        expect(storageRepository.getSimulacion('17.14')).toEqual({ anioFinal: 2029, historial: [] });
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.PENDING);

        // 2. refetchUserData (como hace SettingsPage tras guardar alias) actualiza alias SIN pisar local
        mockGetUserData.mockResolvedValue({
            uid: 'uid-1',
            syncRevision: 4,
            config: { alias: 'Priscila UNLu' },
            progreso: { '17.14': { '11071': 'Aprobado' } },
        });

        await act(async () => {
            await authBox.current.refetchUserData();
        });

        expect(screen.getByTestId('alias').textContent).toBe('Priscila UNLu');
        expect(storageRepository.getSimulacion('17.14')).toEqual({ anioFinal: 2029, historial: [] });
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.PENDING);
    });

    it('conectividad ortogonal (offline/online) conserva estado pending y bloquea intentos de subida sin red', async () => {
        createActiveSession();
        const syncedBundle = {
            progreso: { '17.14': { '11071': 'Aprobado' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        mockFetchCloudBundle.mockResolvedValue(makeCloudResponse(syncedBundle, 2));

        const authBox = renderWithAuth({ includeStatusMenu: true });
        await act(async () => {
            await authObserverCallback({ uid: 'uid-1', email: 'estudiante@unlu.edu.ar' });
        });

        // Editamos localmente -> pending y SyncStatusMenu refleja "Cambios locales sin subir"
        act(() => {
            authBox.current.updateAuthProgreso('17.14', { '11071': 'Aprobado', '11072': 'Cursando' });
        });
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.PENDING);
        expect(screen.getByText('Cambios locales sin subir')).toBeTruthy();

        // Se corta internet -> sigue siendo pending con isOnline: false y SyncStatusMenu muestra "Offline" + pendiente
        act(() => {
            window.dispatchEvent(new Event('offline'));
        });
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.PENDING);
        expect(screen.getByTestId('sync-online').textContent).toBe('false');
        expect(screen.getByText('Cambios pendientes (sin conexión)')).toBeTruthy();
        expect(screen.getByText('Offline')).toBeTruthy();

        // Intentar subir offline no llama a Firestore ni cambia el estado a error/synced
        let offlineRes;
        await act(async () => {
            offlineRes = await authBox.current.saveToCloud();
        });
        expect(offlineRes.code).toBe('sync/offline');
        expect(mockUploadAcademicSnapshot).not.toHaveBeenCalled();
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.PENDING);

        // Vuelve internet -> sigue pending listo para subir
        act(() => {
            window.dispatchEvent(new Event('online'));
        });
        expect(screen.getByTestId('sync-online').textContent).toBe('true');
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.PENDING);
    });

    it('saveToCloud ante conflicto de revisión remota abre SyncModal v11 y al confirmar sube usando baseRevision 11', async () => {
        createActiveSession();
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(
                {
                    progreso: { '17.14': { '11071': 'Aprobado' } },
                    progresoDetalles: {},
                    cursada: {},
                    simulaciones: {},
                },
                10,
            ),
        );

        const authBox = renderWithAuth();
        await act(async () => {
            await authObserverCallback({ uid: 'uid-1', email: 'estudiante@unlu.edu.ar' });
        });

        act(() => {
            authBox.current.updateAuthProgreso('17.14', { '11071': 'Aprobado', '11073': 'Aprobado' });
        });

        // Primer intento recibe conflicto optimista (otro dispositivo publicó v11)
        const remoteV11 = {
            progreso: { '17.14': { '11071': 'Aprobado', '11074': 'Aprobado' } },
            progresoDetalles: {},
            cursada: {},
            simulaciones: {},
        };
        mockUploadAcademicSnapshot.mockResolvedValueOnce({
            status: 'conflict',
            reason: 'revision_conflict',
            remoteRevision: 11,
            remoteBundle: remoteV11,
            remoteHash: computeBundleHash(remoteV11),
            nextStatus: SYNC_STATUS.CONFLICT,
        });

        await act(async () => {
            await authBox.current.saveToCloud();
        });

        expect(screen.getByTestId('show-modal').textContent).toBe('true');
        expect(screen.getByText('Hay una versión más reciente en la nube')).toBeTruthy();

        // Usuario elige "Conservar este dispositivo y subir" -> reintenta con expectedRevision: 11
        const localHashNow = computeBundleHash(storageRepository.readAcademicBundle());
        mockUploadAcademicSnapshot.mockResolvedValueOnce({
            status: 'synced',
            syncRevision: 12,
            uploadedHash: localHashNow,
            currentLocalHash: localHashNow,
            hasConcurrentLocalEdits: false,
            syncedAt: '2026-11-20T16:00:00Z',
            nextStatus: SYNC_STATUS.SYNCED,
        });

        await act(async () => {
            fireEvent.click(
                screen.getByRole('button', { name: /Conservar este dispositivo y subir$/i }),
            );
        });

        await waitFor(() => {
            expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.SYNCED);
        });
        expect(mockUploadAcademicSnapshot).toHaveBeenLastCalledWith(
            'uid-1',
            expect.objectContaining({ expectedRevision: 11 }),
        );
        expect(screen.getByTestId('sync-revision').textContent).toBe('12');
    });

    it('reacciona a eventos nativos storage de otra pestaña actualizando revisión y estado sin recargar', async () => {
        createActiveSession();
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(
                {
                    progreso: { '17.14': { '11071': 'Aprobado' } },
                    progresoDetalles: {},
                    cursada: {},
                    simulaciones: {},
                },
                2,
            ),
        );

        renderWithAuth();
        await act(async () => {
            await authObserverCallback({ uid: 'uid-1', email: 'estudiante@unlu.edu.ar' });
        });
        expect(screen.getByTestId('sync-revision').textContent).toBe('2');

        // Otra pestaña guarda progreso nuevo y actualiza SYNC_META a v3
        const tab2Progreso = { '11071': 'Aprobado', '11072': 'Aprobado' };
        window.localStorage.setItem(STORAGE_KEYS.progreso('17.14'), JSON.stringify(tab2Progreso));
        const newHash = computeBundleHash(storageRepository.readAcademicBundle());
        window.localStorage.setItem(
            STORAGE_KEYS.SYNC_META,
            JSON.stringify({
                syncRevision: 3,
                lastSyncedHash: newHash,
                lastSyncedUid: 'uid-1',
                lastSyncedAt: '2026-11-20T16:10:00Z',
            }),
        );

        act(() => {
            window.dispatchEvent(
                new StorageEvent('storage', { key: STORAGE_KEYS.SYNC_META }),
            );
        });

        expect(screen.getByTestId('sync-revision').textContent).toBe('3');
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.SYNCED);
    });

    it('importBackupJson respalda el estado actual, importa los 4 módulos y permite restaurar desde SyncStatusMenu', async () => {
        createActiveSession();
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        storageRepository.setSyncMeta({
            syncRevision: 1,
            lastSyncedHash: null,
            lastSyncedUid: 'uid-1',
            lastSyncedAt: null,
        }, { silent: true });
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(
                {
                    progreso: { '17.14': { '11071': 'Aprobado' } },
                    progresoDetalles: {},
                    cursada: {},
                    simulaciones: {},
                },
                1,
            ),
        );

        const authBox = renderWithAuth({ includeStatusMenu: true });
        await act(async () => {
            await authObserverCallback({ uid: 'uid-1', email: 'estudiante@unlu.edu.ar' });
        });

        // Rechaza JSON corrupto sin tocar datos locales
        let badRes;
        act(() => {
            badRes = authBox.current.importBackupJson('{corrupto');
        });
        expect(badRes.ok).toBe(false);
        expect(storageRepository.getProgreso('17.14')).toEqual({ '11071': 'Aprobado' });

        // Importa respaldo válido
        const importedPayload = buildExportBackupPayload(
            {
                progreso: { '17.14': { '11071': 'Aprobado', '11075': 'Regular' } },
                progresoDetalles: { '17.14': { '11071': { notaFinal: 10 } } },
                cursada: {
                    '17.14': {
                        horarios: [],
                        eventos: [{ id: 'e1', titulo: 'Parcial', tipo: 'parcial', fecha: '2026-12-01' }],
                        bitacora: [],
                    },
                },
                simulaciones: { '17.14': { anioFinal: 2028 } },
            },
            { planActivo: '17.14', sourceUid: 'uid-1' },
        );

        let importRes;
        act(() => {
            importRes = authBox.current.importBackupJson(JSON.stringify(importedPayload));
        });
        expect(importRes.ok).toBe(true);
        expect(importRes.backedUp).toBe(true);
        expect(storageRepository.getProgreso('17.14')).toEqual({
            '11071': 'Aprobado',
            '11075': 'Regular',
        });
        const unownedPayload = buildExportBackupPayload({
            progreso: { '17.14': { '11100': 'Aprobado' } },
        });
        let unownedImport;
        act(() => {
            unownedImport = authBox.current.importBackupJson(JSON.stringify(unownedPayload));
        });
        expect(unownedImport).toMatchObject({ ok: false, requiresConfirmation: true });
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.PENDING);

        const foreignPayload = buildExportBackupPayload(
            { progreso: { '17.14': { '11099': 'Aprobado' } } },
            { sourceUid: 'uid-cuenta-A' },
        );
        let foreignImport;
        act(() => {
            foreignImport = authBox.current.importBackupJson(JSON.stringify(foreignPayload));
        });
        expect(foreignImport.ok).toBe(false);
        expect(storageRepository.getProgreso('17.14')).toEqual({
            '11071': 'Aprobado',
            '11075': 'Regular',
        });

        // Restaurar la copia previa haciendo clic directo en "Restaurar copia anterior" del SyncStatusMenu
        act(() => {
            fireEvent.click(screen.getByRole('button', { name: /Restaurar copia anterior/i }));
        });
        expect(storageRepository.getProgreso('17.14')).toEqual({ '11071': 'Aprobado' });
    });

    it('deleteAccount (flujo feliz): reautentica, borra Firestore y Auth conservando o limpiando localStorage según opción', async () => {
        createActiveSession();
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(
                {
                    progreso: { '17.14': { '11071': 'Aprobado' } },
                    progresoDetalles: {},
                    cursada: {},
                    simulaciones: {},
                },
                2,
            ),
        );
        mockReauthenticateWithGoogle.mockResolvedValue({ user: { uid: 'uid-1' } });
        mockDeleteUserCloudData.mockResolvedValue(undefined);
        mockDeleteCurrentAuthUser.mockResolvedValue(undefined);

        const authBox = renderWithAuth();
        await act(async () => {
            await authObserverCallback({ uid: 'uid-1', email: 'estudiante@unlu.edu.ar' });
        });

        let resKeepLocal;
        await act(async () => {
            resKeepLocal = await authBox.current.deleteAccount({ clearLocalData: false });
        });

        expect(resKeepLocal).toEqual({
            ok: true,
            status: 'completed',
            firestoreDeleted: true,
            authDeleted: true,
            localCleared: false,
        });
        expect(mockReauthenticateWithGoogle).toHaveBeenCalledTimes(1);
        expect(mockDeleteUserCloudData).toHaveBeenCalledWith('uid-1');
        expect(mockDeleteCurrentAuthUser).toHaveBeenCalledTimes(1);
        expect(storageRepository.getPendingAccountDeletion()).toBeNull();
        expect(storageRepository.getSyncMeta()).toBeNull();
        expect(storageRepository.getProgreso('17.14')).toEqual({ '11071': 'Aprobado' });
        expect(authBox.current.isAuthenticated).toBe(false);

        // Segunda sesión eligiendo clearLocalData: true -> también limpia progreso local y backup
        createActiveSession();
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(
                {
                    progreso: { '17.14': { '11071': 'Aprobado' } },
                    progresoDetalles: {},
                    cursada: {},
                    simulaciones: {},
                },
                3,
            ),
        );
        await act(async () => {
            await authObserverCallback({ uid: 'uid-2', email: 'dos@unlu.edu.ar' });
        });

        let resClearAll;
        await act(async () => {
            resClearAll = await authBox.current.deleteAccount({ clearLocalData: true });
        });

        expect(resClearAll?.localCleared).toBe(true);
        expect(storageRepository.getProgreso('17.14')).toBeNull();
        expect(storageRepository.getRecoveryBackup()).toBeNull();
    });

    it('deleteAccount cancelado en reautenticación o ante error de Firestore aborta sin tocar Auth', async () => {
        createActiveSession();
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(
                {
                    progreso: { '17.14': { '11071': 'Aprobado' } },
                    progresoDetalles: {},
                    cursada: {},
                    simulaciones: {},
                },
                1,
            ),
        );

        const authBox = renderWithAuth();
        await act(async () => {
            await authObserverCallback({ uid: 'uid-1', email: 'estudiante@unlu.edu.ar' });
        });

        mockReauthenticateWithGoogle.mockRejectedValueOnce({
            code: 'auth/popup-closed-by-user',
            message: null,
        });
        let cancelRes;
        await act(async () => {
            cancelRes = await authBox.current.deleteAccount({ clearLocalData: true });
        });
        expect(cancelRes.status).toBe('cancelled');
        expect(mockDeleteUserCloudData).not.toHaveBeenCalled();
        expect(mockDeleteCurrentAuthUser).not.toHaveBeenCalled();

        mockReauthenticateWithGoogle.mockResolvedValueOnce({ user: { uid: 'uid-1' } });
        mockDeleteUserCloudData.mockRejectedValueOnce(new Error('permission-denied'));
        let fsFailRes;
        await act(async () => {
            fsFailRes = await authBox.current.deleteAccount({ clearLocalData: true });
        });
        expect(fsFailRes.status).toBe('failed_firestore');
        expect(fsFailRes.firestoreDeleted).toBe(false);
        expect(mockDeleteCurrentAuthUser).not.toHaveBeenCalled();
        expect(storageRepository.getPendingAccountDeletion()).toBeNull();
        expect(authBox.current.isAuthenticated).toBe(true);
    });

    it('deleteAccount ante fallo parcial (Firestore OK pero falla Auth) persiste estado recuperable y completa en reintento sin re-borrar Firestore', async () => {
        createActiveSession();
        storageRepository.setProgreso('17.14', { '11071': 'Aprobado' }, { silent: true });
        mockFetchCloudBundle.mockResolvedValue(
            makeCloudResponse(
                {
                    progreso: { '17.14': { '11071': 'Aprobado' } },
                    progresoDetalles: {},
                    cursada: {},
                    simulaciones: {},
                },
                4,
            ),
        );

        const authBox = renderWithAuth();
        await act(async () => {
            await authObserverCallback({ uid: 'uid-partial', email: 'parcial@unlu.edu.ar' });
        });

        // Primer intento: Firestore OK, Auth deleteUser falla -> partial_auth_pending
        mockReauthenticateWithGoogle.mockResolvedValueOnce({ user: { uid: 'uid-partial' } });
        mockDeleteUserCloudData.mockResolvedValueOnce(undefined);
        mockDeleteCurrentAuthUser.mockRejectedValueOnce({
            code: 'auth/requires-recent-login',
            message: 'Necesitás volver a confirmar tu identidad con Google.',
        });

        let partialRes;
        await act(async () => {
            partialRes = await authBox.current.deleteAccount({ clearLocalData: false });
        });

        expect(partialRes).toMatchObject({
            ok: false,
            status: 'partial_auth_pending',
            firestoreDeleted: true,
            authDeleted: false,
            recoverable: true,
        });
        expect(authBox.current.pendingAccountDeletion?.stage).toBe('firestore_deleted_auth_pending');
        expect(storageRepository.getPendingAccountDeletion()?.uid).toBe('uid-partial');
        expect(mockDeleteUserCloudData).toHaveBeenCalledTimes(1);

        // Segundo intento (reintento): reautentica, NO vuelve a llamar a deleteUserCloudData y completa deleteUser
        mockReauthenticateWithGoogle.mockResolvedValueOnce({ user: { uid: 'uid-partial' } });
        mockDeleteCurrentAuthUser.mockResolvedValueOnce(undefined);

        let retryRes;
        await act(async () => {
            retryRes = await authBox.current.deleteAccount({ clearLocalData: false });
        });

        expect(retryRes).toEqual({
            ok: true,
            status: 'completed',
            firestoreDeleted: true,
            authDeleted: true,
            localCleared: false,
        });
        expect(mockDeleteUserCloudData).toHaveBeenCalledTimes(1);
        expect(mockDeleteCurrentAuthUser).toHaveBeenCalledTimes(2);
        expect(storageRepository.getPendingAccountDeletion()).toBeNull();
        expect(authBox.current.pendingAccountDeletion).toBeNull();
        expect(authBox.current.isAuthenticated).toBe(false);
    });

    it('tras recargar con eliminación parcial pendiente no reconcilia ni recrea perfil y permite reintentar deleteAccount', async () => {
        storageRepository.setPendingAccountDeletion({
            uid: 'uid-reload-partial',
            email: 'reload@unlu.edu.ar',
            stage: 'firestore_deleted_auth_pending',
            clearLocalData: false,
            firestoreDeletedAt: '2026-11-23T15:00:00.000Z',
            lastErrorCode: 'auth/requires-recent-login',
            lastErrorMessage: 'Reintentar',
        });

        const authBox = renderWithAuth();
        await act(async () => {
            await authObserverCallback({ uid: 'uid-reload-partial', email: 'reload@unlu.edu.ar' });
        });

        expect(mockFetchCloudBundle).not.toHaveBeenCalled();
        expect(authBox.current.pendingAccountDeletion?.uid).toBe('uid-reload-partial');

        mockReauthenticateWithGoogle.mockResolvedValueOnce({ user: { uid: 'uid-reload-partial' } });
        mockDeleteCurrentAuthUser.mockResolvedValueOnce(undefined);

        let res;
        await act(async () => {
            res = await authBox.current.deleteAccount();
        });

        expect(res).toMatchObject({ ok: true, status: 'completed', firestoreDeleted: true, authDeleted: true });
        expect(mockDeleteUserCloudData).not.toHaveBeenCalled();
        expect(storageRepository.getPendingAccountDeletion()).toBeNull();
    });
});

describe('AuthContext - Avance local sin dueño (TRA-5)', () => {
    const VISITOR = { '11071': 'Aprobado', '11072': 'Regular' };
    const USER = { uid: 'uid-1', email: 'uno@example.test' };
    const EMPTY_CLOUD = {
        exists: false,
        syncRevision: 0,
        bundle: { progreso: {}, progresoDetalles: {}, cursada: {}, simulaciones: {} },
        hash: null,
        isEmpty: true,
        config: null,
        rawDoc: null,
    };
    const cloudWith = (progreso, revision = 3, config = null) =>
        makeCloudResponse(
            { progreso: { '17.14': progreso }, progresoDetalles: {}, cursada: {}, simulaciones: {} },
            revision,
            { uid: USER.uid, syncRevision: revision, config },
        );
    const seedVisitor = () => {
        storageRepository.setProgreso('17.14', VISITOR, { silent: true });
        storageRepository.setPlanActivo('17.14', { silent: true });
    };
    const seedOwned = (uid, { synced = true } = {}) => {
        seedVisitor();
        storageRepository.setSyncMeta({
            syncRevision: 3,
            lastSyncedHash: synced ? computeBundleHash(storageRepository.readAcademicBundle()) : null,
            lastSyncedUid: uid,
            lastSyncedAt: null,
        }, { silent: true });
    };
    const login = async (user = USER) => {
        auth.currentUser = user;
        await act(async () => { await authObserverCallback(user); });
    };
    const click = async (name) => {
        await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    };
    const expectVisitorIntact = () => {
        expect(storageRepository.getProgreso('17.14')).toEqual(VISITOR);
        expect(storageRepository.getPlanActivo()).toBe('17.14');
    };
    // Reproduce el efecto real de una subida confirmada (metadatos incluidos).
    const mockUploadOk = (revision = 1) => {
        mockUploadAcademicSnapshot.mockImplementation(async (uid) => {
            const hash = computeBundleHash(storageRepository.readAcademicBundle());
            storageRepository.setSyncMeta({
                syncRevision: revision,
                lastSyncedHash: hash,
                lastSyncedUid: uid,
                lastSyncedAt: '2026-12-28T12:00:00Z',
            }, { silent: true });
            return {
                status: 'synced',
                syncRevision: revision,
                uploadedHash: hash,
                currentLocalHash: hash,
                hasConcurrentLocalEdits: false,
                syncedAt: '2026-12-28T12:00:00Z',
            };
        });
    };

    beforeEach(() => {
        vi.resetAllMocks();
        window.localStorage.clear();
        auth.currentUser = null;
        authObserverCallback = null;
        mockGetUserRole.mockResolvedValue('user');
        mockLogout.mockResolvedValue(undefined);
        Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    });

    afterEach(() => cleanup());

    it('caso A: con la nube vacía pregunta antes de tocar nada y sube solo si la persona acepta', async () => {
        seedVisitor();
        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        renderWithAuth();
        await act(async () => { await authObserverCallback(null); });
        await login();

        expect(screen.getByText('¿Pasamos este avance a tu cuenta?')).toBeTruthy();
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.CONFLICT);
        expectVisitorIntact();
        expect(storageRepository.getSyncMeta()?.lastSyncedUid ?? null).toBeNull();
        expect(mockUploadAcademicSnapshot).not.toHaveBeenCalled();

        mockUploadOk(1);
        await click('Pasar a mi cuenta');

        expect(mockUploadAcademicSnapshot).toHaveBeenCalledWith(
            USER.uid,
            expect.objectContaining({ expectedRevision: 0 }),
        );
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.SYNCED);
        expect(storageRepository.getSyncMeta()?.lastSyncedUid).toBe(USER.uid);
        expectVisitorIntact();
    });

    it('caso B: una sesión de v1 ya abierta (sin metadatos) también pregunta y conserva el avance', async () => {
        createActiveSession();
        seedVisitor();
        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        renderWithAuth();
        await login();

        expect(screen.getByText('¿Pasamos este avance a tu cuenta?')).toBeTruthy();
        expectVisitorIntact();
        expect(mockUploadAcademicSnapshot).not.toHaveBeenCalled();
    });

    it('cancelar cierra la sesión sin borrar ni subir, y la pregunta vuelve en el próximo ingreso', async () => {
        seedVisitor();
        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        const authBox = renderWithAuth();
        await login();
        await click('Cancelar y cerrar sesión');

        expect(mockLogout).toHaveBeenCalledTimes(1);
        expect(authBox.current.isAuthenticated).toBe(false);
        auth.currentUser = null;
        await act(async () => { await authObserverCallback(null); });
        expectVisitorIntact();
        expect(mockUploadAcademicSnapshot).not.toHaveBeenCalled();

        await login();
        expect(screen.getByText('¿Pasamos este avance a tu cuenta?')).toBeTruthy();
    });

    it('el cierre de sesión hecho en otra pestaña no borra el avance sin dueño', async () => {
        seedVisitor();
        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        renderWithAuth();
        await login();
        auth.currentUser = null;
        await act(async () => { await authObserverCallback(null); });
        expectVisitorIntact();
    });

    it('si la nube tiene otro avance, puede elegir el del dispositivo y se sube sobre la revisión vista', async () => {
        seedVisitor();
        mockFetchCloudBundle.mockResolvedValue(cloudWith({ '11099': 'Aprobado' }, 7));
        renderWithAuth();
        await login();
        mockUploadOk(8);
        await click('Usar el de este dispositivo');

        expect(mockUploadAcademicSnapshot).toHaveBeenCalledWith(
            USER.uid,
            expect.objectContaining({ expectedRevision: 7 }),
        );
        expectVisitorIntact();
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.SYNCED);
    });

    it('si la subida elegida falla, el avance queda en el dispositivo como pendiente de la cuenta', async () => {
        seedVisitor();
        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        renderWithAuth();
        await login();
        mockUploadAcademicSnapshot.mockResolvedValue({ status: 'error', code: 'x', message: 'falló' });
        await click('Pasar a mi cuenta');

        expectVisitorIntact();
        expect(storageRepository.getSyncMeta()?.lastSyncedUid).toBe(USER.uid);
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.ERROR);
    });

    it('si el avance es idéntico al de la nube no pregunta', async () => {
        seedVisitor();
        mockFetchCloudBundle.mockResolvedValue(cloudWith(VISITOR));
        renderWithAuth();
        await login();
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.SYNCED);
        expectVisitorIntact();
    });

    it('si solo hay un plan elegido no pregunta ni lo borra', async () => {
        storageRepository.setPlanActivo('17.14', { silent: true });
        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        renderWithAuth();
        await login();
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
        expect(storageRepository.getPlanActivo()).toBe('17.14');
    });

    it('caso C: con la nube caída conserva todo, no deja subir sin preguntar y pregunta al reintentar', async () => {
        seedVisitor();
        mockFetchCloudBundle.mockRejectedValue(new Error('unavailable'));
        const authBox = renderWithAuth();
        await login();

        expectVisitorIntact();
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.ERROR);
        expect(authBox.current.syncState.errorMessage).toMatch(/sigue intacto/);

        await act(async () => { await authBox.current.saveToCloud(); });
        expect(mockUploadAcademicSnapshot).not.toHaveBeenCalled();
        expectVisitorIntact();

        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        let res;
        await act(async () => { res = await authBox.current.saveToCloud(); });
        expect(res.status).toBe('conflict');
        expect(mockUploadAcademicSnapshot).not.toHaveBeenCalled();
        expect(screen.getByText('¿Pasamos este avance a tu cuenta?')).toBeTruthy();
    });

    it('caso C: «Cargar desde la nube» también pregunta, aunque la nube esté vacía', async () => {
        seedVisitor();
        mockFetchCloudBundle.mockRejectedValueOnce(new Error('unavailable'));
        const authBox = renderWithAuth();
        await login();
        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        let res;
        await act(async () => { res = await authBox.current.loadFromCloud(); });
        expect(res.requiresResolution).toBe(true);
        expect(screen.getByText('¿Pasamos este avance a tu cuenta?')).toBeTruthy();
        expectVisitorIntact();
    });

    it('caso C: al volver internet pregunta sin que haga falta recargar', async () => {
        Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
        seedVisitor();
        mockFetchCloudBundle.mockRejectedValueOnce(new Error('offline'));
        renderWithAuth();
        await login();
        expect(screen.getByTestId('show-modal').textContent).toBe('false');

        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        await act(async () => { window.dispatchEvent(new Event('online')); });
        await waitFor(() =>
            expect(screen.getByText('¿Pasamos este avance a tu cuenta?')).toBeTruthy(),
        );
        expectVisitorIntact();
    });

    it('lo que se carga con sesión y la nube caída queda a nombre de esa cuenta, no sin dueño', async () => {
        mockFetchCloudBundle.mockRejectedValueOnce(new Error('unavailable'));
        const authBox = renderWithAuth();
        await login({ uid: 'uid-A', email: 'a@example.test' });
        act(() => { authBox.current.updateAuthProgreso('17.14', VISITOR); });

        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        await login({ uid: 'uid-B', email: 'b@example.test' });
        expect(storageRepository.getProgreso('17.14')).toBeNull();
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
    });

    it('aislamiento: los datos de otro UID no se muestran ni se ofrecen, aunque la nube falle', async () => {
        seedOwned('uid-A');
        mockFetchCloudBundle.mockRejectedValue(new Error('unavailable'));
        renderWithAuth();
        await login({ uid: 'uid-B', email: 'b@example.test' });
        expect(storageRepository.getProgreso('17.14')).toBeNull();
        expect(storageRepository.getPlanActivo()).toBeNull();
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
    });

    it('aislamiento: una copia de recuperación de otro UID no pasa a la cuenta nueva', async () => {
        seedVisitor();
        storageRepository.saveRecoveryBackup(
            { progreso: { '17.14': { '11099': 'Aprobado' } } },
            { sourceUid: 'uid-A' },
        );
        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        renderWithAuth();
        await login({ uid: 'uid-B', email: 'b@example.test' });
        expect(storageRepository.getRecoveryBackup()).toBeNull();
        expectVisitorIntact();
    });

    it('aislamiento: con una baja de cuenta a medias, los datos siguen siendo de esa cuenta', async () => {
        const userA = { uid: 'uid-A', email: 'a@example.test' };
        seedOwned(userA.uid);
        mockFetchCloudBundle.mockResolvedValueOnce(cloudWith(VISITOR));
        const authBox = renderWithAuth();
        await login(userA);
        mockReauthenticateWithGoogle.mockResolvedValue({ user: userA });
        mockDeleteUserCloudData.mockResolvedValue(undefined);
        mockDeleteCurrentAuthUser.mockRejectedValue({ code: 'auth/requires-recent-login' });
        await act(async () => { await authBox.current.deleteAccount({ clearLocalData: true }); });
        expectVisitorIntact();

        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        await login({ uid: 'uid-B', email: 'b@example.test' });
        expect(storageRepository.getProgreso('17.14')).toBeNull();
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
    });

    it.each([
        [false, VISITOR],
        [true, null],
    ])('al eliminar la cuenta (borrar datos locales: %s) respeta la elección aunque Firebase avise antes', async (clearLocalData, expected) => {
        seedOwned(USER.uid);
        mockFetchCloudBundle.mockResolvedValue(cloudWith(VISITOR));
        const authBox = renderWithAuth();
        await login();
        mockReauthenticateWithGoogle.mockResolvedValue({ user: USER });
        mockDeleteUserCloudData.mockResolvedValue(undefined);
        mockDeleteCurrentAuthUser.mockImplementation(async () => {
            auth.currentUser = null;
            await authObserverCallback(null);
        });
        let res;
        await act(async () => { res = await authBox.current.deleteAccount({ clearLocalData }); });
        expect(res.ok).toBe(true);
        expect(storageRepository.getProgreso('17.14')).toEqual(expected);
        expect(storageRepository.getSyncMeta()).toBeNull();
    });

    it('caso D: un JSON sin cuenta pide confirmación, respalda e importa; el de otro UID se rechaza siempre', async () => {
        seedOwned(USER.uid);
        mockFetchCloudBundle.mockResolvedValue(cloudWith(VISITOR));
        const authBox = renderWithAuth();
        await login();
        const imported = { progreso: { '17.14': { '11100': 'Aprobado' } } };
        const run = (payload, options) => {
            let res;
            act(() => { res = authBox.current.importBackupJson(JSON.stringify(payload), options); });
            return res;
        };

        const legacy = buildExportBackupPayload(imported);
        delete legacy.sourceUid;
        for (const payload of [buildExportBackupPayload(imported), legacy]) {
            expect(run(payload)).toMatchObject({ ok: false, requiresConfirmation: true });
            expectVisitorIntact();
        }

        const foreign = buildExportBackupPayload(imported, { sourceUid: 'uid-A' });
        const foreignRes = run(foreign, { confirmUnowned: true });
        expect(foreignRes.ok).toBe(false);
        expect(foreignRes.requiresConfirmation).toBeUndefined();
        expect(foreignRes.error).toMatch(/otra cuenta/);
        expectVisitorIntact();

        expect(run(legacy, { confirmUnowned: true })).toMatchObject({ ok: true, backedUp: true });
        expect(storageRepository.getProgreso('17.14')).toEqual({ '11100': 'Aprobado' });
        expect(storageRepository.getRecoveryBackup()?.bundle.progreso['17.14']).toEqual(VISITOR);
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.PENDING);
        expect(mockUploadAcademicSnapshot).not.toHaveBeenCalled();
    });

    it('cerrar sesión con cambios sin subir no borra nada hasta confirmar', async () => {
        seedOwned(USER.uid);
        mockFetchCloudBundle.mockResolvedValue(cloudWith(VISITOR));
        const authBox = renderWithAuth();
        await login();
        const edited = { ...VISITOR, '11073': 'Cursando' };
        act(() => { authBox.current.updateAuthProgreso('17.14', edited); });

        let res;
        await act(async () => { res = await authBox.current.signOut(); });
        expect(res).toMatchObject({ ok: false, requiresConfirmation: true });
        expect(mockLogout).not.toHaveBeenCalled();
        expect(authBox.current.isAuthenticated).toBe(true);
        expect(storageRepository.getProgreso('17.14')).toEqual(edited);

        await act(async () => { res = await authBox.current.signOut({ discardUnsynced: true }); });
        expect(res.ok).toBe(true);
        expect(mockLogout).toHaveBeenCalledTimes(1);
        expect(storageRepository.getProgreso('17.14')).toBeNull();
        expect(storageRepository.getPlanActivo()).toBeNull();
    });

    it('cerrar sesión con todo subido no pide confirmación', async () => {
        seedOwned(USER.uid);
        mockFetchCloudBundle.mockResolvedValue(cloudWith(VISITOR));
        const authBox = renderWithAuth();
        await login();
        await act(async () => { await authBox.current.signOut(); });
        expect(authBox.current.isAuthenticated).toBe(false);
        expect(storageRepository.getProgreso('17.14')).toBeNull();
    });

    it('si otra pestaña ya resolvió la pregunta, esta la cierra', async () => {
        seedVisitor();
        mockFetchCloudBundle.mockResolvedValue(EMPTY_CLOUD);
        renderWithAuth();
        await login();
        storageRepository.setSyncMeta({
            syncRevision: 0, lastSyncedHash: null, lastSyncedUid: USER.uid, lastSyncedAt: null,
        }, { silent: true });
        act(() => {
            window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.SYNC_META }));
        });
        expect(screen.getByTestId('show-modal').textContent).toBe('false');
        expect(screen.getByTestId('sync-status').textContent).toBe(SYNC_STATUS.PENDING);
    });
});
