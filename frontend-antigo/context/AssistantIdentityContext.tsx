import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import {
  DEFAULT_ASSISTANT_NAME,
  WorkspaceExperienceMode,
  normalizeAssistantName,
  normalizeExperienceMode,
} from '../services/assistant/core/assistantIdentity';
import { getAccountStorageKey } from '../services/security/accountScope';
import { fetchUserProfileApi, saveUserProfileApi } from '../services/api/profile';
// Importa direto do storage do perfil: importar do UserProfileModal puxaria o
// modal inteiro (e suas dependências) para o entry, anulando o lazy() em App.tsx.
import {
  getUserProfile,
  saveUserProfile,
  type UserProfileData,
} from '../services/security/userProfile';

export interface AssistantIdentityContextValue {
  assistantName: string;
  experienceMode: WorkspaceExperienceMode;
  profile: UserProfileData;
  setAssistantName: (nextName: string) => Promise<void>;
  setExperienceMode: (nextMode: WorkspaceExperienceMode) => Promise<void>;
  updateIdentityProfile: (patch: Partial<UserProfileData>) => Promise<void>;
  refreshIdentity: () => Promise<void>;
}

const AssistantIdentityContext = createContext<AssistantIdentityContextValue | null>(null);

function readStoredMode(): WorkspaceExperienceMode {
  try {
    const raw = localStorage.getItem(getAccountStorageKey('calmon_experience_mode'));
    return normalizeExperienceMode(raw);
  } catch {
    return 'engineering';
  }
}

function persistStoredMode(mode: WorkspaceExperienceMode): void {
  try {
    localStorage.setItem(getAccountStorageKey('calmon_experience_mode'), mode);
  } catch {}
}

export const AssistantIdentityProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [profile, setProfile] = useState<UserProfileData>(() => getUserProfile());
  const [assistantName, setAssistantNameState] = useState<string>(() =>
    normalizeAssistantName(getUserProfile().assistantName)
  );
  const [experienceMode, setExperienceModeState] = useState<WorkspaceExperienceMode>(() =>
    normalizeExperienceMode(getUserProfile().experienceMode || readStoredMode())
  );

  const applyMergedProfile = useCallback((next: UserProfileData) => {
    const normalizedName = normalizeAssistantName(next.assistantName);
    const normalizedMode = normalizeExperienceMode(next.experienceMode || readStoredMode());
    const finalProfile: UserProfileData = {
      ...next,
      assistantName: normalizedName,
      experienceMode: normalizedMode,
    };
    setProfile(finalProfile);
    setAssistantNameState(normalizedName);
    setExperienceModeState(normalizedMode);
    saveUserProfile(finalProfile);
    persistStoredMode(normalizedMode);
  }, []);

  const refreshIdentity = useCallback(async () => {
    const local = getUserProfile();
    setProfile(local);
    setAssistantNameState(normalizeAssistantName(local.assistantName));
    setExperienceModeState(normalizeExperienceMode(local.experienceMode || readStoredMode()));

    try {
      const apiProfile = await fetchUserProfileApi();
      if (apiProfile) {
        applyMergedProfile({
          ...local,
          ...apiProfile,
          assistantName: normalizeAssistantName(apiProfile.assistantName || local.assistantName),
          experienceMode: normalizeExperienceMode(
            apiProfile.experienceMode || local.experienceMode || readStoredMode()
          ),
        });
      }
    } catch {
      // Fall back silently to local scoped storage when backend profile is unavailable
    }
  }, [applyMergedProfile]);

  useEffect(() => {
    void refreshIdentity();
  }, [refreshIdentity]);

  const persistEverywhere = useCallback(
    async (nextProfile: UserProfileData) => {
      applyMergedProfile(nextProfile);

      // Persist to backend API (best-effort)
      try {
        await saveUserProfileApi({
          displayName: nextProfile.displayName,
          roleTitle: nextProfile.roleTitle,
          avatarIcon: nextProfile.avatarIcon,
          seniorityLevel: nextProfile.seniorityLevel,
          responseStyle: nextProfile.responseStyle,
          userBackground: nextProfile.userBackground,
          responseGuidelines: nextProfile.responseGuidelines,
          assistantName: normalizeAssistantName(nextProfile.assistantName),
          assistantGreeting: nextProfile.assistantGreeting || '',
          experienceMode: normalizeExperienceMode(nextProfile.experienceMode),
        });
      } catch {}

    },
    [applyMergedProfile]
  );

  const setAssistantName = useCallback(
    async (nextName: string) => {
      const normalized = normalizeAssistantName(nextName);
      await persistEverywhere({
        ...profile,
        assistantName: normalized,
        experienceMode,
      });
    },
    [experienceMode, persistEverywhere, profile]
  );

  const setExperienceMode = useCallback(
    async (nextMode: WorkspaceExperienceMode) => {
      const normalized = normalizeExperienceMode(nextMode);
      await persistEverywhere({
        ...profile,
        assistantName,
        experienceMode: normalized,
      });
    },
    [assistantName, persistEverywhere, profile]
  );

  const updateIdentityProfile = useCallback(
    async (patch: Partial<UserProfileData>) => {
      const merged: UserProfileData = {
        ...profile,
        ...patch,
        assistantName: normalizeAssistantName(patch.assistantName ?? profile.assistantName ?? assistantName),
        experienceMode: normalizeExperienceMode(patch.experienceMode ?? profile.experienceMode ?? experienceMode),
      };
      await persistEverywhere(merged);
    },
    [assistantName, experienceMode, persistEverywhere, profile]
  );

  const value = useMemo<AssistantIdentityContextValue>(
    () => ({
      assistantName,
      experienceMode,
      profile,
      setAssistantName,
      setExperienceMode,
      updateIdentityProfile,
      refreshIdentity,
    }),
    [
      assistantName,
      experienceMode,
      profile,
      setAssistantName,
      setExperienceMode,
      updateIdentityProfile,
      refreshIdentity,
    ]
  );

  return (
    <AssistantIdentityContext.Provider value={value}>
      {children}
    </AssistantIdentityContext.Provider>
  );
};

export function useAssistantIdentity(): AssistantIdentityContextValue {
  const ctx = useContext(AssistantIdentityContext);
  if (ctx) return ctx;
  const fallbackProfile = getUserProfile();
  return {
    assistantName: normalizeAssistantName(fallbackProfile.assistantName || DEFAULT_ASSISTANT_NAME),
    experienceMode: normalizeExperienceMode(fallbackProfile.experienceMode),
    profile: fallbackProfile,
    setAssistantName: async () => {},
    setExperienceMode: async () => {},
    updateIdentityProfile: async () => {},
    refreshIdentity: async () => {},
  };
}
