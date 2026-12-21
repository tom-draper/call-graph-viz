#!/usr/bin/env node
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const express = require("express");

// Only accept connections from this machine
const HOST = "127.0.0.1";
const PUBLIC_DIR = path.join(__dirname, "public");

const USAGE = `Usage: call-graph-viz [file or folder] [flags]

  -imports true|false  Include other local files that are imported (default: true)
  -depth <number>      How many levels of imports to follow (default: 3)
  -stdlib true|false   Include the Python Standard Library (default: false)`;

const INCLUDE_IMPORTS = { option: "includeImports", parse: parseBoolean };
const INCLUDE_STDLIB = { option: "includeStdLib", parse: parseBoolean };

const FLAGS = new Map([
  ["imports", INCLUDE_IMPORTS],
  ["import", INCLUDE_IMPORTS],
  ["stdlib", INCLUDE_STDLIB],
  ["standardlib", INCLUDE_STDLIB],
  ["standardlibrary", INCLUDE_STDLIB],
  ["depth", { option: "depth", parse: parseCount }],
]);

function parseBoolean(flag, value) {
  if (["true", "t"].includes(value?.toLowerCase())) {
    return true;
  }
  if (["false", "f"].includes(value?.toLowerCase())) {
    return false;
  }
  throw new Error(`${flag} must be followed by true or false`);
}

function parseCount(flag, value) {
  if (!/^\d+$/.test(value ?? "")) {
    throw new Error(`${flag} must be followed by a whole number`);
  }
  return Number(value);
}

function isFolder(target) {
  return fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function parseTarget(arg) {
  // The .py extension is optional
  if (arg.endsWith(".py") || (isFolder(arg) && !fs.existsSync(arg + ".py"))) {
    return arg;
  }
  return arg + ".py";
}

function parseArgs(args) {
  const options = {
    target: null,
    includeImports: true,
    includeStdLib: false,
    depth: 3,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("-")) {
      const flag = FLAGS.get(arg.replace(/^--?/, ""));
      if (flag === undefined) {
        throw new Error(`Unknown flag ${arg}`);
      }
      options[flag.option] = flag.parse(arg, args[++i]);
    } else if (options.target === null) {
      options.target = parseTarget(arg);
    } else {
      throw new Error(`Unexpected argument ${arg}`);
    }
  }

  if (options.target === null) {
    console.log("Using default main.py, run with --help for options");
    options.target = "main.py";
  }
  return options;
}

function extract({ target, includeImports, includeStdLib, depth }) {
  // Return the call graph of a file or folder as JSON, or null if it can't be analysed
  const args = [
    path.join(__dirname, "extract.py"),
    path.resolve(target),
    "--root",
    process.cwd(),
    "--depth",
    includeImports ? depth : 0,
  ];
  if (includeStdLib) {
    args.push("--stdlib");
  }

  console.log("Extracting:", target);
  const commands =
    process.platform === "win32" ? ["py", "python"] : ["python3", "python"];
  for (const command of commands) {
    const result = spawnSync(command, args, {
      stdio: ["ignore", "pipe", "inherit"],
      encoding: "utf8",
      maxBuffer: Infinity,
    });
    if (result.error?.code === "ENOENT") {
      continue; // Not installed under this name
    }
    if (result.error) {
      throw result.error;
    }
    return result.status === 0 ? result.stdout : null;
  }
  throw new Error("Python 3.10 or newer is required, but was not found");
}

function serve(data) {
  const port = process.env.PORT || 8080;
  const app = express();
  app.get("/data.json", (req, res) => {
    res.type("json").send(data);
  });
  app.use(express.static(PUBLIC_DIR));

  const server = app.listen(port, HOST);
  server.on("listening", () => {
    console.log("Server started at: http://localhost:" + port);
  });
  server.on("error", (error) => {
    console.error("Error: could not start server:", error.message);
    process.exitCode = 1;
  });
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    console.log(USAGE);
    return;
  }

  let options;
  try {
    options = parseArgs(args);
  } catch (error) {
    console.error(`Error: ${error.message}\n${USAGE}`);
    process.exitCode = 1;
    return;
  }

  try {
    const data = extract(options);
    if (data === null) {
      process.exitCode = 1;
    } else {
      serve(data);
    }
  } catch (error) {
    console.error("Error:", error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { parseArgs };
