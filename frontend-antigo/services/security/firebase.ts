import type { FirebaseApp } from 'firebase/app';
import type { Auth, GoogleAuthProvider, User as FirebaseUser } from 'firebase/auth';
import type { Firestore, Unsubscribe } from 'firebase/firestore';
import firebaseConfig from '../../../firebase/firebase-applet-config.json';

let appPromise: Promise<FirebaseApp> | null = null;
let authPromise: Promise<Auth> | null = null;
let dbPromise: Promise<Firestore> | null = null;
let googleProviderPromise: Promise<GoogleAuthProvider> | null = null;
let cachedAuth: Auth | null = null;

async function getFirebaseApp(): Promise<FirebaseApp> {
  if (!appPromise) {
    appPromise = import('firebase/app').then(({ initializeApp, getApps, getApp }) =>
      getApps().length > 0 ? getApp() : initializeApp(firebaseConfig),
    );
  }
  return appPromise;
}

export async function getFirebaseAuth(): Promise<Auth> {
  if (!authPromise) {
    authPromise = Promise.all([getFirebaseApp(), import('firebase/auth')]).then(([app, { getAuth }]) => {
      cachedAuth = getAuth(app);
      return cachedAuth;
    });
  }
  return authPromise;
}

async function getGoogleProvider(): Promise<GoogleAuthProvider> {
  if (!googleProviderPromise) {
    googleProviderPromise = import('firebase/auth').then(({ GoogleAuthProvider }) => {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      return provider;
    });
  }
  return googleProviderPromise;
}

async function getFirestoreDb(): Promise<Firestore> {
  if (!dbPromise) {
    dbPromise = Promise.all([getFirebaseApp(), import('firebase/firestore')]).then(([app, { getFirestore }]) =>
      getFirestore(app, firebaseConfig.firestoreDatabaseId),
    );
  }
  return dbPromise;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const currentUser = cachedAuth?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export interface FirestoreUserIdentity {
  ownerId: string;
  displayName: string;
  assistantName: string;
  assistantGreeting?: string;
  experienceMode: 'simple' | 'engineering';
  avatarIcon: string;
  accentTheme?: 'orange' | 'blue' | 'purple' | 'emerald';
}

export interface FirestoreUserPrivateProfile {
  ownerId: string;
  email?: string;
  roleTitle?: string;
  seniorityLevel?: 'junior' | 'mid' | 'senior' | 'architect';
  responseStyle?: 'concise' | 'detailed' | 'educational';
  userBackground?: string;
  responseGuidelines?: string;
}

export async function signInWithGooglePopup(): Promise<FirebaseUser> {
  const [authInstance, provider, { signInWithPopup }] = await Promise.all([
    getFirebaseAuth(),
    getGoogleProvider(),
    import('firebase/auth'),
  ]);
  const result = await signInWithPopup(authInstance, provider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  if (!cachedAuth?.currentUser) return;
  const { signOut } = await import('firebase/auth');
  await signOut(cachedAuth);
}

export async function observeFirebaseAuthState(
  callback: (user: FirebaseUser | null) => void,
): Promise<Unsubscribe> {
  const [authInstance, { onAuthStateChanged }] = await Promise.all([
    getFirebaseAuth(),
    import('firebase/auth'),
  ]);
  return onAuthStateChanged(authInstance, callback);
}

export function subscribeUserIdentity(
  userId: string,
  onData: (data: FirestoreUserIdentity | null) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  let cancelled = false;
  let innerUnsub: Unsubscribe | null = null;

  void Promise.all([getFirestoreDb(), import('firebase/firestore')])
    .then(([db, { doc, onSnapshot }]) => {
      if (cancelled) return;
      const path = `users/${userId}`;
      const ref = doc(db, 'users', userId);
      innerUnsub = onSnapshot(
        ref,
        (snapshot) => {
          if (!snapshot.exists()) {
            onData(null);
            return;
          }
          onData(snapshot.data() as FirestoreUserIdentity);
        },
        (error) => {
          try {
            handleFirestoreError(error, OperationType.GET, path);
          } catch (wrapped) {
            onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
          }
        },
      );
    })
    .catch((err) => {
      onError?.(err instanceof Error ? err : new Error(String(err)));
    });

  return () => {
    cancelled = true;
    innerUnsub?.();
  };
}

export async function upsertUserIdentity(
  userId: string,
  data: Omit<FirestoreUserIdentity, 'ownerId'>,
): Promise<void> {
  const path = `users/${userId}`;
  const [db, { doc, getDoc, setDoc, updateDoc, serverTimestamp }] = await Promise.all([
    getFirestoreDb(),
    import('firebase/firestore'),
  ]);
  const ref = doc(db, 'users', userId);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: userId,
        displayName: data.displayName.slice(0, 80),
        assistantName: data.assistantName.slice(0, 40),
        assistantGreeting: (data.assistantGreeting || '').slice(0, 160),
        experienceMode: data.experienceMode,
        avatarIcon: data.avatarIcon.slice(0, 16),
        accentTheme: data.accentTheme || 'orange',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: data.displayName.slice(0, 80),
        assistantName: data.assistantName.slice(0, 40),
        assistantGreeting: (data.assistantGreeting || '').slice(0, 160),
        experienceMode: data.experienceMode,
        avatarIcon: data.avatarIcon.slice(0, 16),
        accentTheme: data.accentTheme || 'orange',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertUserPrivateProfile(
  userId: string,
  data: Omit<FirestoreUserPrivateProfile, 'ownerId'>,
): Promise<void> {
  const path = `users/${userId}/private/profile`;
  const [db, { doc, getDoc, setDoc, updateDoc, serverTimestamp }] = await Promise.all([
    getFirestoreDb(),
    import('firebase/firestore'),
  ]);
  const ref = doc(db, 'users', userId, 'private', 'profile');
  try {
    const snap = await getDoc(ref);
    const payload = {
      email: (data.email || '').slice(0, 160),
      roleTitle: (data.roleTitle || '').slice(0, 100),
      seniorityLevel: data.seniorityLevel || 'senior',
      responseStyle: data.responseStyle || 'detailed',
      userBackground: (data.userBackground || '').slice(0, 2000),
      responseGuidelines: (data.responseGuidelines || '').slice(0, 2000),
    };
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: userId,
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        ...payload,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
