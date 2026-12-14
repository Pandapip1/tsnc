import { readFileSync } from 'node:fs';
import { compareResults, parseResults } from './lib/results.ts';

const [basePath, otherPath, ...extra] = process.argv.slice(2);
if (basePath === undefined || otherPath === undefined || extra.length > 0) {
  process.stderr.write('usage: node harness/compare.ts BASE_RESULTS OTHER_RESULTS\nexit 1 when a test that passes in BASE does not pass in OTHER, or is missing from OTHER\n');
  process.exit(2);
}
const comparison = compareResults(
  parseResults(readFileSync(basePath, 'utf8')),
  parseResults(readFileSync(otherPath, 'utf8')),
);
const section = (title: string, items: readonly string[]): string =>
  items.length === 0 ? '' : `${title} (${items.length})\n${items.map((item) => `  ${item}\n`).join('')}`;
process.stdout.write(
  [
    section('regressions', comparison.regressions),
    section('improvements', comparison.improvements),
    section('other changes', comparison.otherChanges),
    section('only in other', comparison.onlyInOther),
  ].join('') ||
    'identical outcomes\n',
);
process.exitCode = comparison.regressions.length > 0 ? 1 : 0;
