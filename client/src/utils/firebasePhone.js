/*
 * Phone sign-in through Firebase: Firebase sends the SMS and checks the code; the server then checks
 * Firebase's token (POST /api/auth/phone/firebase) and opens a nookdoor session. The Firebase SDK is
 * loaded only when someone uses phone sign-in, so other pages stay light. Firebase's own session is
 * signed out straight after: nookdoor keeps its own.
 */
let loaded = null;

async function firebase(config) {
  if (!loaded) {
    loaded = Promise.all([import('firebase/app'), import('firebase/auth')]).then(([app, auth]) => {
      const fbApp = app.getApps().find((a) => a.name === 'nookdoor-phone') || app.initializeApp(config, 'nookdoor-phone');
      const fbAuth = auth.getAuth(fbApp);
      fbAuth.languageCode = 'en';
      return { auth, fbAuth };
    });
  }
  return loaded;
}

let verifier = null;

/** Sends the SMS. `buttonId` is the element the invisible reCAPTCHA attaches to. Returns a confirmation. */
export async function sendPhoneCode(config, phoneE164, buttonId) {
  const { auth, fbAuth } = await firebase(config);
  if (verifier) {
    try {
      verifier.clear();
    } catch {
      /* already cleared */
    }
  }
  verifier = new auth.RecaptchaVerifier(fbAuth, buttonId, { size: 'invisible' });
  try {
    return await auth.signInWithPhoneNumber(fbAuth, phoneE164, verifier);
  } catch (err) {
    verifier.clear();
    verifier = null;
    throw new Error(firebaseMessage(err));
  }
}

/** Checks the code with Firebase and returns the ID token for the server. */
export async function confirmPhoneCode(confirmation, code) {
  try {
    const cred = await confirmation.confirm(code);
    const idToken = await cred.user.getIdToken();
    const { auth, fbAuth } = await loaded;
    auth.signOut(fbAuth).catch(() => {});
    return idToken;
  } catch (err) {
    throw new Error(firebaseMessage(err));
  }
}

function firebaseMessage(err) {
  const code = String(err?.code || '');
  if (code.includes('invalid-verification-code')) return 'Incorrect code. Check the SMS and try again.';
  if (code.includes('code-expired')) return 'This code has expired. Request a new one.';
  if (code.includes('invalid-phone-number')) return 'Enter a valid mobile number.';
  if (code.includes('too-many-requests') || code.includes('quota-exceeded')) return 'Too many attempts from this device. Please try again later.';
  if (code.includes('captcha') || code.includes('app-not-authorized') || code.includes('unauthorized-domain')) return 'Phone sign-in is not allowed on this website address yet (add it under Firebase → Authentication → Settings → Authorised domains).';
  if (code.includes('network')) return 'Network problem. Check your connection and try again.';
  if (code.includes('operation-not-allowed') || /region/i.test(err?.message || '')) return 'SMS to this country is not switched on yet (Firebase → Authentication → Settings → SMS region policy → allow India).';
  if (code.includes('billing-not-enabled')) return 'Phone sign-in needs the Firebase Blaze (pay-as-you-go) plan. Upgrade the Firebase project, or use Email OTP for now.';
  if (code.includes('invalid-app-credential')) return 'The security check failed. Reload the page and try again.';
  console.warn('[phone sign-in]', err);
  return `Could not complete phone sign-in (${code || 'unknown error'}). Please try again.`;
}
