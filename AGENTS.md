# Repository Guidelines

## Project Structure & Module Organization
XiaoBiaoji (标记吧) is a native WeChat Mini Program backed by WeChat Cloud. `app.js`, `app.json`, and `app.wxss` define application startup, routes, and global styles. Feature screens live in `pages/`; reusable UI lives in `components/`, `custom-tab-bar/`, and `templates/`. Shared logic and theme configuration belong in `utils/`; assets and shared styles belong in `images/` and `styles/`.

Each `cloudfunctions/<name>/` directory is an independently deployed Node.js function with its own dependencies. `tools/` contains regression tests, fixtures, asset generators, and data-seeding utilities. `douban_spyder/` and `data-raw/` hold scraping tools and source data. Consult `CLAUDE.md` for detailed architecture and `docs/` for rollout notes.

## Build, Test, and Development Commands
- Open the repository in WeChat Developer Tools using `project.config.json`; compile and run the Mini Program in its simulator.
- `node --test tools/test-*.cjs` runs the CommonJS regression suite from the repository root.
- `node --test tools/test-navigation.cjs` runs focused navigation tests; substitute the relevant test filename for other changes.
- `cd cloudfunctions/<name>` followed by `npm install` installs that function’s dependencies. Upload and deploy through Developer Tools.
- `.\preview.bat` generates a phone preview after Developer Tools login and service-port setup. Its executable path and port are machine-specific.

There is no root npm build pipeline; `tools/package.json` contains a placeholder `npm test` that intentionally fails.

## Coding Style & Naming Conventions
Follow the surrounding file’s formatting. Shared JavaScript commonly uses two-space indentation, semicolons, single quotes, and CommonJS exports. Use camelCase for functions and variables. Keep page/component `.js`, `.json`, `.wxml`, and `.wxss` files together. Prefer existing theme configurations and shared page factories when adding ranking themes. No central formatter or lint configuration is prescribed.

## Testing Guidelines
Regression tests use `node:test` and `node:assert/strict`; name new tests `tools/test-<feature>.cjs` and reuse `tools/fixtures/`. Cover changed behavior and failure cases. No numeric coverage threshold is defined. Verify affected screens, navigation, and poster rendering in Developer Tools; check sharing on a device when relevant.

## Commit & Pull Request Guidelines
Follow recent history: `feat(scope): description` or `fix(scope): description`; Chinese descriptions are common. Keep commits focused. PRs should explain behavior changes, reference related issues, list validation, and include screenshots for UI changes. Identify required cloud deployments and configuration changes.

## Cloud Data Safety
Route existing mark updates and removals through shared cloud-backed helpers such as `markSync.save`; direct client writes can silently fail for cloud-created records. Deploy dependent cloud functions before releasing their client changes. Keep credentials and user data out of commits.
