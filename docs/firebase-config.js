// Public client configuration for In-Discord Quest Helper Website.
// Safe to commit: Firebase Web apiKey is public by design (never put private keys here).
// Security is enforced by Firebase Authorized Domains, firestore.rules, and Cloudflare Worker JWT verification.

window.IDQH_PAYMENT_API_BASE = ''; // Example: 'https://idqh-license-worker.<your-name>.workers.dev'

window.IDQH_FIREBASE_CONFIG = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
};
