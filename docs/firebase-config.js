// Public client configuration for In-Discord Quest Helper Website.
// Safe to commit: Firebase Web apiKey is public by design (never put private keys here).
// Security is enforced by Firebase Authorized Domains, firestore.rules, and Cloudflare Worker JWT verification.

window.IDQH_PAYMENT_API_BASE = 'https://idqh-license-worker.vuongvanan1904.workers.dev'; // Example: 'https://idqh-license-worker.<your-name>.workers.dev'

window.IDQH_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBJ4y1CstzYn35iof3jgx85vtkJQWRM2VY',
  authDomain: 'idqh-quest-helper.firebaseapp.com',
  projectId: 'idqh-quest-helper',
  storageBucket: 'idqh-quest-helper.firebasestorage.app',
  messagingSenderId: '673560684795',
  appId: '1:673560684795:web:9d3f8feee8a5a877a6285e',
};
