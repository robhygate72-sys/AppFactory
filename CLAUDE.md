# Working in this repo

- **Change the version number with every change.** Run `npm version patch --no-git-tag-version` (or `minor` for a new feature) so `package.json` and `package-lock.json` stay in step, and commit it with the change. The commit number is added to the end automatically when the app runs (see `src/version.js`); never write it into a file.
- Run `npm test` before pushing. Pushes to `main` are deployed by Coolify.
