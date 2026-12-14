import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const target = process.env['TSNC_FORMAT_FILE'];
if (target === undefined) throw new Error('TSNC_FORMAT_FILE is not set');

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.startsWith('node:')) appendFileSync(target, `${url}\t${loaded.format}\n`);
    return loaded;
  },
});
