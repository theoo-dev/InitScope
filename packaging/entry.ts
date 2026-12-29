import { runCli } from '../src/cli/program.js';
import { getSeaModule, setPortableAppDirectory } from '../src/runtime/assets.js';

const sea = getSeaModule();
if (sea === undefined || !sea.isSea()) {
  if (typeof __dirname === 'string' && __dirname.length > 0) {
    setPortableAppDirectory(__dirname);
  }
}

void runCli(process.argv.slice(2))
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error [INTERNAL_ERROR]: ${message}\n`);
    process.exitCode = 2;
  });
