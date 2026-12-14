import { defineConfig } from 'vite-plus';

export default defineConfig({
  fmt: {
    singleQuote: true,
    printWidth: 100,
    embeddedLanguageFormatting: 'off',
    sortPackageJson: false,
    sortImports: false,
    // Limit formatting to owned source. Prompts and reference data are runtime inputs.
    ignorePatterns: [
      'dist/**',
      'src/lib/vendor/**',
      '**/*.md',
      '**/*.json',
      '**/*.yaml',
      '**/*.yml',
      '**/*.html',
      '**/*.owm',
      '**/__snapshots__/**',
      '**/__fixtures__/**',
    ],
  },
  lint: {
    ignorePatterns: ['dist/**', 'src/lib/vendor/**'],
    plugins: ['typescript', 'oxc'],
    categories: { correctness: 'error' },
    // Existing unused bindings are reported. The lint script caps the backlog.
    rules: { 'no-unused-vars': 'warn' },
  },
  ssr: { resolve: { conditions: ['labre-mcp-dev', 'module', 'node', 'development|production'] } },
  test: {
    include: ['scripts/**/*.test.mts'],
    environment: 'node',
  },
});
