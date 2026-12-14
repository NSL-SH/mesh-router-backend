//https://firebase.google.com/docs/admin/setup/#initialize_the_sdk_in_non-google_environments
import { initializeApp, cert, type ServiceAccount } from "firebase-admin/app";
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

// Convert the module URL to a file path
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getServiceAccountPath(): string {
  // Check GOOGLE_APPLICATION_CREDENTIALS env var first
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    return process.env.GOOGLE_APPLICATION_CREDENTIALS;
  }
  // Fall back to default config path
  return path.join(__dirname, '../../config/serviceAccount.json');
}

let serviceAccount: ServiceAccount | null = null;
const filePath = getServiceAccountPath();

if (fs.existsSync(filePath)) {
  serviceAccount = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
} else {
  console.warn(`[Firebase] Service account not found at: ${filePath}`);
  console.warn('[Firebase] Set GOOGLE_APPLICATION_CREDENTIALS or place serviceAccount.json in config/');
}

let initialized = false;

/** True once Firebase is initialized (initializeFb, or initializeFbIfConfigured with credentials). */
export function firebaseReady(): boolean {
  return initialized;
}

/** Initializes Firebase; throws without a service account. Idempotent. */
export function initializeFb() {
  if (initialized) return;
  if (!serviceAccount) {
    console.error('[Firebase] Cannot initialize - no service account configured');
    throw new Error('Firebase service account not configured. See warnings above.');
  }
  initializeApp({
    credential: cert(serviceAccount)
  });
  initialized = true;
}

/**
 * Initializes Firebase when a service account is there, else leaves it off and returns
 * false. With STORE=mongo the backend runs without Firebase: no Firestore fallback copy,
 * no Firebase ID tokens, owner emails from the records only.
 */
export function initializeFbIfConfigured(): boolean {
  if (!serviceAccount) return false;
  initializeFb();
  return true;
}

/**
 * For a command that only reads and writes nsl-router through the store: Firebase is
 * required with STORE=firestore, optional with STORE=mongo.
 */
export function initializeFbForStore(): void {
  if ((process.env.STORE || "firestore").toLowerCase() === "mongo") initializeFbIfConfigured();
  else initializeFb();
}