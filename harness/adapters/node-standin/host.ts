import { writeSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import vm from 'node:vm';
import type { Phase } from '../../lib/error-report.ts';
import { readSource, reportText } from './source.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    kind: { type: 'string' },
    'module-root': { type: 'string' },
    prelude: { type: 'string', multiple: true, default: [] },
  },
});
const [entry = '', ...programArgs] = positionals;
const moduleRoot = values['module-root'] ?? dirname(entry);
process.argv = [process.execPath, entry, ...programArgs];

const emit = (fd: number, text: string): void => {
  writeSync(fd, text);
};

const fatal = (phase: Phase, error: unknown): never => {
  emit(2, reportText(phase, error));
  return process.exit(1);
};

const hide = (target: object, name: string, value: unknown): void => {
  Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
};

const modules = new Map<string, vm.Module>();

const isBuiltin = (specifier: string): boolean =>
  specifier.startsWith('node:') || builtinModules.includes(specifier);

const builtinModule = async (specifier: string): Promise<vm.Module> => {
  const namespace = (await import(specifier)) as Record<string, unknown>;
  const names = Object.keys(namespace);
  return new vm.SyntheticModule(names, function () {
    names.forEach((name) => this.setExport(name, namespace[name]));
  });
};

const loadFile = (path: string): vm.Module => {
  const cached = modules.get(path);
  if (cached !== undefined) return cached;
  const made: vm.Module = path.endsWith('.json')
    ? new vm.SyntheticModule(['default'], function () {
        this.setExport('default', JSON.parse(readSource(path)));
      }, { identifier: path })
    : new vm.SourceTextModule(readSource(path), {
        identifier: path,
        importModuleDynamically,
        initializeImportMeta: (meta) => {
          meta['url'] = pathToFileURL(path).href;
          meta['filename'] = path;
          meta['dirname'] = dirname(path);
        },
      });
  modules.set(path, made);
  return made;
};

const resolveSpecifier = async (specifier: string, directory: string): Promise<vm.Module> =>
  isBuiltin(specifier) ? builtinModule(specifier) : loadFile(resolve(directory, specifier));

const linker = (specifier: string, referencing: vm.Module): Promise<vm.Module> =>
  resolveSpecifier(specifier, dirname(referencing.identifier));

async function importModuleDynamically(specifier: string, referrer: vm.Script | vm.Module | vm.Context): Promise<vm.Module> {
  const directory = referrer instanceof vm.SourceTextModule ? dirname(referrer.identifier) : moduleRoot;
  const loaded = await resolveSpecifier(specifier, directory);
  if (loaded.status === 'unlinked') await loaded.link(linker);
  if (loaded.status === 'linked' || loaded.status === 'errored') await loaded.evaluate();
  return loaded;
}

const print = (value: unknown): void => emit(1, `${String(value)}\n`);

const installHost = (global: object, evalScript: (code: string) => unknown, createRealm: () => object): object => {
  const dollar262 = {};
  hide(dollar262, 'global', global);
  hide(dollar262, 'createRealm', createRealm);
  hide(dollar262, 'evalScript', evalScript);
  hide(dollar262, 'IsHTMLDDA', evalScript('%GetUndetectable()'));
  hide(dollar262, 'detachArrayBuffer', (buffer: ArrayBuffer) => {
    structuredClone(buffer, { transfer: [buffer] });
  });
  hide(dollar262, 'gc', () => {
    const collect = (globalThis as { gc?: () => void }).gc;
    if (collect === undefined) throw new Error('gc is not available');
    collect();
  });
  hide(global, 'print', print);
  hide(global, '$262', dollar262);
  return dollar262;
};

const newRealm = (): object => {
  const context = vm.createContext({});
  const global = vm.runInContext('this', context) as object;
  return installHost(
    global,
    (code) => new vm.Script(code, { importModuleDynamically }).runInContext(context),
    newRealm,
  );
};

installHost(globalThis, (code) => new vm.Script(code, { importModuleDynamically }).runInThisContext(), newRealm);

process.on('uncaughtException', (error) => fatal('runtime', error));
process.on('unhandledRejection', (reason) => fatal('runtime', reason));

const runScript = (path: string): void => {
  const script = (() => {
    try {
      return new vm.Script(readSource(path), { filename: path, importModuleDynamically });
    } catch (error) {
      return fatal('parse', error);
    }
  })();
  try {
    script.runInThisContext();
  } catch (error) {
    fatal('runtime', error);
  }
};

const runCommonjs = (path: string): void => {
  try {
    createRequire(path)(path);
  } catch (error) {
    fatal('runtime', error);
  }
};

const runModule = async (path: string): Promise<void> => {
  const main = (() => {
    try {
      return loadFile(path);
    } catch (error) {
      return fatal('parse', error);
    }
  })();
  try {
    await main.link(linker);
  } catch (error) {
    fatal('resolution', error);
  }
  try {
    await main.evaluate();
  } catch (error) {
    fatal('runtime', error);
  }
};

values.prelude.forEach(runScript);
if (values.kind === 'module') await runModule(entry);
else if (values.kind === 'commonjs') runCommonjs(entry);
else runScript(entry);
