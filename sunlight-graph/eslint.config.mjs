import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: ['dist/', 'node_modules/', 'out/', 'test/fixtures/'],
  },
  ...tseslint.configs.recommended,
  prettier,
);
