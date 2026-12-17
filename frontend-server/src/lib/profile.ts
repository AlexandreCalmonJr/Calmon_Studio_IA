/** Contratos do perfil do usuário (`/user/profile`). */
import { apiJson } from './api';

export interface UserProfileData {
  displayName?: string;
  avatarIcon?: string;
  developerRole?: string;
  seniorityLevel?: string;
  responseStyle?: string;
  customInstructions?: string;
  assistantName?: string;
  assistantGreeting?: string;
  experienceMode?: 'simple' | 'engineering';
}

export const fetchUserProfile = (): Promise<UserProfileData> =>
  apiJson<UserProfileData>('/user/profile');

export const saveUserProfile = (
  patch: Partial<UserProfileData>
): Promise<{ status: string; profile: UserProfileData }> =>
  apiJson<{ status: string; profile: UserProfileData }>('/user/profile', {
    method: 'POST',
    body: JSON.stringify(patch),
  });
