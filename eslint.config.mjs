import tseslint from "typescript-eslint";

export default [
  {
    ignores: [
      "**/dist/**",
      ".local/**",
      "test-results/**",
      "playwright-report/**",
    ],
  },
  ...tseslint.configs.recommended,
];
