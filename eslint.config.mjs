// Minimal flat config so `npm run lint` works with ESLint 9.
export default [
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'script'
    },
    rules: {}
  },
  {
    ignores: ['node_modules/**', 'api/**', 'package-lock.json']
  }
];
