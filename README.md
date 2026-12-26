# InitScope

InitScope is an open-source, CLI-first repository readiness validator. It is designed to statically and read-only inspect software repositories for configuration consistency and onboarding readiness.

## Initial Runtime Requirements

- **Operating System:** Windows (initial target platform; Linux support is planned for a later phase)
- **Node.js:** `24.x` or `26.x` (`^24.0.0 || ^26.0.0`); Node.js `26` is the primary development runtime
- **Package Manager:** `npm` (with committed `package-lock.json`)
- **External Services:** None required (no database server, Docker, or `.env` file is needed for development)

## Installing Development Dependencies

```powershell
npm ci
```

## Available Development Commands

| Command                | Description                                                                   |
| ---------------------- | ----------------------------------------------------------------------------- |
| `npm run build:dev`    | Compile `src/` to `dist/` with source maps and inline sources for development |
| `npm run build`        | Clean `dist/` and run the production TypeScript build                         |
| `npm run lint`         | Run ESLint across project source, test, and config files                      |
| `npm run format:check` | Verify formatting with Prettier                                               |
| `npm run format`       | Format project files with Prettier                                            |
| `npm run typecheck`    | Run TypeScript strict type checking (`tsc --noEmit`)                          |
| `npm run test:unit`    | Run Vitest unit tests (`tests/unit`)                                          |
| `npm test`             | Run the full Vitest test suite                                                |
| `npm run clean`        | Remove the generated `dist/` directory                                        |

## License

Licensed under the [Apache License 2.0](LICENSE).
