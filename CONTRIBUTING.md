# Contributing

Thank you for helping. A few rules keep FormCraft easy to take in and safe to publish:

- **Original work only.** No code, text, fonts or images copied from elsewhere; describe facts in your own words.
- **Apache-2.0.** Every source file starts with `// SPDX-License-Identifier: Apache-2.0` (or the comment form of its language).
- **No brands.** Skins describe a look in plain words, not whose product it resembles.
- **Both languages.** A new user-visible text goes to `src/i18n/*.en.js` and `*.fi.js`; `npm test` checks the keys.
- **The contract is the API.** A change to a route or a value shape updates `skill/formcraft-backend/contract.md`,
  both backends and `tools/conformance.mjs` in the same change.
- **Demo data is fictional.** Change `tools/demo-data.mjs`, not the generated files.

Before a pull request:

    npm test          # dictionaries + conformance test against the memory backend
    npm run build     # the app builds

Report security issues privately to the maintainers rather than in a public issue.
