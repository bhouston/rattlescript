#!/usr/bin/env node
import { hideBin } from 'yargs/helpers';
import { runCli } from './index.js';

await runCli(hideBin(process.argv));
