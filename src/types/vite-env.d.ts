/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/react" />

interface ImportMetaEnv {
    readonly VITE_FIREBASE_API_KEY: string;
    readonly VITE_FIREBASE_AUTH_DOMAIN: string;
    readonly VITE_FIREBASE_PROJECT_ID: string;
    readonly VITE_FIREBASE_STORAGE_BUCKET: string;
    readonly VITE_FIREBASE_MESSAGING_SENDER_ID: string;
    readonly VITE_FIREBASE_APP_ID: string;
    readonly VITE_POSTHOG_KEY?: string;
    readonly VITE_POSTHOG_HOST?: string;
    readonly VITE_ANALYTICS_ENVIRONMENT?: 'local' | 'preview' | 'production' | string;
    readonly VITE_ANALYTICS_ALLOWED_HOSTS?: string;
    readonly VITE_DEPLOYMENT_BRANCH?: string;
    readonly VITE_DEPLOYMENT_COMMIT?: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}
