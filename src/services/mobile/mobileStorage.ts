interface CapacitorPreferencesPlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      Preferences?: CapacitorPreferencesPlugin;
    };
  };
}

function getCapacitorPreferences(): CapacitorPreferencesPlugin | null {
  if (typeof window === 'undefined') return null;
  const capWindow = window as CapacitorWindow;
  return capWindow.Capacitor?.Plugins?.Preferences || null;
}

export function isCapacitorNativePlatform(): boolean {
  if (typeof window === 'undefined') return false;
  const capWindow = window as CapacitorWindow;
  return Boolean(capWindow.Capacitor?.isNativePlatform?.());
}

export function readMobileStorageSync(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export async function hydrateMobileStorageKey(key: string): Promise<string | null> {
  const prefs = getCapacitorPreferences();
  if (prefs) {
    try {
      const { value } = await prefs.get({ key });
      if (value !== null) {
        try {
          localStorage.setItem(key, value);
        } catch {
          // ignora erro de quota
        }
        return value;
      }
    } catch {
      // fallback para localStorage
    }
  }
  return readMobileStorageSync(key);
}

export async function writeMobileStorage(key: string, value: string): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // ignora erro de localStorage
  }

  const prefs = getCapacitorPreferences();
  if (prefs) {
    try {
      await prefs.set({ key, value });
    } catch {
      // ignora erro nativo
    }
  }
}

export async function removeMobileStorage(key: string): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // ignora erro de localStorage
  }

  const prefs = getCapacitorPreferences();
  if (prefs) {
    try {
      await prefs.remove({ key });
    } catch {
      // ignora erro nativo
    }
  }
}
