/**
 * Dicionário centralizado de strings padronizadas em Português do Brasil (PT-BR).
 */
export const PT_BR = {
  auth: {
    userLabel: 'Usuário',
    userPlaceholder: 'Ex: admin ou seu usuário',
    usernameLabel: 'Nome de usuário',
    invalidCredentials: 'Usuário ou senha inválidos.',
    usersLoadError: 'Não foi possível carregar os usuários.',
    accountCreated: 'Conta criada. Compartilhe o usuário e a senha por um canal seguro.',
    passwordMinLength: 'A senha precisa de pelo menos 12 caracteres.',
    passwordInitialLabel: 'Senha inicial (mín. 12)',
    passwordResetLabelPrefix: 'Nova senha para @',
    passwordResetError: 'Não foi possível redefinir a senha.',
    passwordResetSuccess: (username: string) =>
      `Senha de @${username} atualizada. As sessões anteriores foram encerradas.`,
    passwordResetGenericError: 'Erro ao redefinir senha.',
    devicePersonalNote:
      'Gere um token pessoal. O dispositivo ficará associado apenas à sua conta e não poderá consultar dados de outros usuários.',
  },
  common: {
    saving: 'Salvando…',
    saveEndpoint: 'Salvar Endpoint',
  },
} as const;

