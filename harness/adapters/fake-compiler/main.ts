import { runBuildCli } from '../node-standin/build-cli.ts';

runBuildCli(process.argv.slice(2), 'fake-compiler');
