export type LocalSecurityMethod = 'none' | 'password' | 'biometric' | 'face';

export interface LocalSecurityStatus {
  enabled: boolean;
  method: LocalSecurityMethod;
  hasCredential: boolean;
}

export const isWebAuthnSupported = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.PublicKeyCredential !== 'undefined' &&
  typeof navigator?.credentials?.create === 'function';

function toBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export async function registerBiometric(): Promise<{ credentialId: string; publicKey: string }> {
  if (!isWebAuthnSupported()) throw new Error('Biometria não suportada neste navegador.');
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userId = crypto.getRandomValues(new Uint8Array(16));
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Calmon Studio', id: window.location.hostname },
      user: { id: userId, name: 'local-user', displayName: 'Usuário local' },
      challenge,
      pubKeyCredParams: [{ alg: -7, type: 'public-key' }, { alg: -257, type: 'public-key' }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
      timeout: 60000,
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('Registro biométrico cancelado.');
  const response = credential.response as AuthenticatorAttestationResponse;
  return {
    credentialId: toBase64Url(credential.rawId),
    publicKey: toBase64Url(response.getPublicKey?.() || new ArrayBuffer(0)),
  };
}

export async function authenticateBiometric(credentialId: string, challenge: string): Promise<{
  credentialId: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}> {
  if (!isWebAuthnSupported()) throw new Error('Biometria não suportada neste navegador.');
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: fromBase64Url(challenge),
      rpId: window.location.hostname,
      allowCredentials: [{ id: fromBase64Url(credentialId), type: 'public-key' }],
      userVerification: 'required',
      timeout: 60000,
    },
  })) as PublicKeyCredential | null;
  if (!assertion) throw new Error('Autenticação biométrica cancelada.');
  const response = assertion.response as AuthenticatorAssertionResponse;
  return {
    credentialId: toBase64Url(assertion.rawId),
    authenticatorData: toBase64Url(response.authenticatorData),
    clientDataJSON: toBase64Url(response.clientDataJSON),
    signature: toBase64Url(response.signature),
  };
}