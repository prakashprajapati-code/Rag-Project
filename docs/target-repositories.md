# Target Repositories

This document records the technology stacks of the target repositories used to
validate the indexing and retrieval pipeline.

| repoId             | Path                                                                 | Branch                                     | Stack                                                                                                                                  | Notes                                                                                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `express-project`  | `/home/naarvee/projects/test_project/Express_Project`                | `main` (HEAD `a4505d7`)                    | Node.js (CommonJS), Express 5.2.1, Sequelize 6.37.8, `pg` 8.23.1, `sequelize-cli`, `dotenv`                                            | REST API modules under `app/module/*` (controllers, routes), Sequelize models/migrations/seeders under `models`, `migrations`, `seeders`, config in `config/config.js`. Secrets live in ignored `.env`. |
| `react-project`    | `/home/naarvee/projects/test_project/React_Project`                  | `main` (directory is not a git repository) | React 19.2.7, Vite 8.1, React Router (`react-router` 8.2 / `react-router-dom` 7.18), `react-hook-form` 7.88, ESLint 10, JavaScript/JSX | Vite SPA with `src/` components, `context/`, `public/` SVG assets and `dist/` build output. Build artifacts and binaries are excluded by the indexer.                                                   |
| `nextjs-portfolio` | `/home/naarvee/projects/test_project/Skill-test-nextjs/my-portfiilo` | `main` (HEAD `c89c492`)                    | Next.js 16.4.5, React 19.3, TypeScript 5, Tailwind CSS 4, `motion` 14                                                                  | Next.js App Router project with TypeScript config and aliases. `.next/`, lockfiles and build artifacts are excluded by the indexer.                                                                     |

## Indexing Configuration

All three projects are registered in `projects.config.json` with
`autoIndexOnBoot: true`. The unified pipeline can be run with:

```bash
npm run index:all
# single project by registry id
npm run index:all -- --repo express-project
# ad-hoc path
npm run index:all -- --path /abs/path/to/project
```

## Required Secrets Handling

- `.env` and other credential files are excluded before reading.
- `.env.example`, `.env.sample`, and `.env.template` are indexed as config
  artifacts.
- Lockfiles, minified bundles, source maps, binary files, SVG/base64 blobs and
  oversized/generated files are skipped by the scanner.
