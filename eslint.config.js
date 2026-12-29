import jsxA11y from 'eslint-plugin-jsx-a11y';
import tseslint from 'typescript-eslint';

export default [
  {
    ignores: ['dist/**/*', 'dist-server/**/*', 'node_modules/**/*', 'server.ts'],
  },
  {
    files: ['frontend-antigo/**/*.tsx'],
    ...jsxA11y.flatConfigs.recommended,
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
    plugins: {
      ...jsxA11y.flatConfigs.recommended.plugins,
      'react-hooks': {
        rules: {
          'exhaustive-deps': { create: () => ({}) },
        },
      },
    },
    languageOptions: {
      ...jsxA11y.flatConfigs.recommended.languageOptions,
      parser: tseslint.parser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      ...jsxA11y.flatConfigs.recommended.rules,
      'jsx-a11y/no-noninteractive-tabindex': ['error', { roles: ['tabpanel', 'region'] }],
      'jsx-a11y/label-has-associated-control': ['error', { depth: 3 }],
    },
  },
];
