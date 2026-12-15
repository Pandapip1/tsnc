import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fingerprint, pinnedTest262 } from './fingerprint.ts';

const root = resolve(import.meta.dirname, '..', '..');

test('the committed test262 negative-gap record was made from the current sources and the pinned test262', async () => {
  const record: unknown = JSON.parse(await readFile(join(root, 'harness/test262/negative-gap.json'), 'utf8'));
  assert.ok(typeof record === 'object' && record !== null && 'sources' in record);
  assert.deepEqual(
    record.sources,
    await fingerprint(root, pinnedTest262(root)),
    'harness/test262/negative-gap.json is stale: rerun node harness/test262/negative-gap.ts --update',
  );
});
