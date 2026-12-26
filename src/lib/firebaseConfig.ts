/**
 * Optional Firebase Spark configuration stub (no Cloud Functions, no paid APIs).
 * Set VITE_FIREBASE_* environment variables when connecting the live shared project
 * with the LIFELINE Android app. When absent, the control room runs in clearly labelled
 * local simulation mode so nothing pretends stale data is live.
 */
export interface FirebaseEnvConfig {
  configured: boolean;
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  appId?: string;
}

export function getFirebaseEnvConfig(): FirebaseEnvConfig {
  const env = typeof import.meta !== 'undefined' ? import.meta.env : undefined;
  const apiKey = env?.VITE_FIREBASE_API_KEY as string | undefined;
  const projectId = env?.VITE_FIREBASE_PROJECT_ID as string | undefined;
  return {
    configured: Boolean(apiKey && projectId),
    apiKey,
    authDomain: env?.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
    projectId,
    appId: env?.VITE_FIREBASE_APP_ID as string | undefined
  };
}
