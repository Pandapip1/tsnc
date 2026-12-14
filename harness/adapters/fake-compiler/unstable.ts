import { runBuildCli } from '../node-standin/build-cli.ts';

runBuildCli(process.argv.slice(2), String(process.execArgv.length));
