#!/usr/bin/env node
import { systemIo } from "../src/io.ts";
import { main } from "../src/main.ts";

process.exitCode = await main(process.argv.slice(2), systemIo());
