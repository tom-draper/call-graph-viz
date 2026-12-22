#!/usr/bin/env node
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");
const { buildGraph, toMermaid } = require("./call_graph_viz/public/graph.js");

// Only accept connections from this machine
const HOST = "127.0.0.1";
const PUBLIC_DIR = path.join(__dirname, "call_graph_viz", "public");

const USAGE = `Usage: call-graph-viz [file or folder] [flags]

  -imports true|false  Include other local files that are imported (default: true)
  -depth <number>      How many levels of imports to follow (default: 3)
  -stdlib true|false   Include the Python Standard Library (default: false)
  -open true|false     Open the graph in the browser (default: true in a terminal)
  -export <file>       Save the graph to a .html, .mmd (Mermaid) or .json file
                       instead of starting a server

Set the PORT environment variable to use a specific port.`;

const INCLUDE_IMPORTS = { option: "includeImports", parse: parseBoolean };
const INCLUDE_STDLIB = { option: "includeStdLib", parse: parseBoolean };

const FLAGS = new Map([
  ["imports", INCLUDE_IMPORTS],
  ["import", INCLUDE_IMPORTS],
  ["stdlib", INCLUDE_STDLIB],
  ["standardlib", INCLUDE_STDLIB],
  ["standardlibrary", INCLUDE_STDLIB],
  ["open", { option: "open", parse: parseBoolean }],
  ["export", { option: "exportTo", parse: parseExport }],
  ["depth", { option: "depth", parse: parseCount }],
]);

// Ways to save the graph, by file extension
const EXPORTERS = new Map([
  [".html", toHTML],
  [".mmd", (data) => toMermaid(buildGraph(JSON.parse(data)))],
  [".json", (data) => data],
]);

function parseExport(flag, value) {
  if (!EXPORTERS.has(path.extname(value ?? "").toLowerCase())) {
    throw new Error(`${flag} must be followed by a .html, .mmd or .json file`);
  }
  return value;
}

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
    throw new Error(`${flag} must be a whole number`);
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
    open: Boolean(process.stdout.isTTY),
    exportTo: null,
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
    path.join(__dirname, "call_graph_viz", "extract.py"),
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

function toHTML(data) {
  // Return the page with everything it needs included, so it works on its own
  const read = (file) => fs.readFileSync(path.join(PUBLIC_DIR, file), "utf8");
  // A function name can't end the script early if it has no "<"
  const json = data.replace(/</g, "\\u003c");
  return read("index.html")
    .replace(
      /<link rel="stylesheet" href="([^"]+)" \/>/g,
      (_, file) => `<style>\n${read(file)}</style>`
    )
    .replace(
      /<script src="([^"]+)"><\/script>/g,
      (_, file) => `<script>\n${read(file)}</script>`
    )
    .replace(
      "<body>",
      () => `<body>\n    <script id="data" type="application/json">${json}</script>`
    );
}

function exportGraph(data, file) {
  const exporter = EXPORTERS.get(path.extname(file).toLowerCase());
  fs.writeFileSync(file, exporter(data));
  console.log("Saved to:", file);
}

function createApp(data) {
  const app = express();
  app.get("/data.json", (req, res) => {
    res.type("json").send(data);
  });
  app.use(express.static(PUBLIC_DIR));
  return app;
}

function listen(app, port) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, HOST);
    server.once("listening", () => resolve(server));
    server.once("error", reject);
  });
}

async function listenOnFreePort(app, firstPort = 8080) {
  for (let port = firstPort; port < firstPort + 20; port++) {
    try {
      return await listen(app, port);
    } catch (error) {
      if (!["EADDRINUSE", "EACCES"].includes(error.code)) {
        throw error;
      }
    }
  }
  return listen(app, 0); // Any free port
}

function browserCommands(url) {
  // Commands that may open a URL in the browser, in the order to try them
  const windows = ["cmd.exe", ["/c", "start", url]];
  if (process.platform === "win32") {
    return [windows];
  }
  if (process.platform === "darwin") {
    return [["open", [url]]];
  }
  const linux = ["xdg-open", [url]];
  const isWSL = /microsoft/i.test(os.release());
  return isWSL ? [["wslview", [url]], windows, linux] : [linux];
}

function openBrowser([next, ...rest]) {
  if (next) {
    const [command, args] = next;
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => openBrowser(rest)); // Not installed
    child.unref();
  }
}

async function serve(data, { open }) {
  const app = createApp(data);
  // Only look for another port if one wasn't asked for
  const port = process.env.PORT;
  const server = await (port
    ? listen(app, parseCount("PORT", port))
    : listenOnFreePort(app));
  const url = `http://localhost:${server.address().port}`;
  console.log("Server started at:", url);
  if (open) {
    openBrowser(browserCommands(url));
  }
}

async function main() {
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
    } else if (options.exportTo) {
      exportGraph(data, options.exportTo);
    } else {
      await serve(data, options);
    }
  } catch (error) {
    console.error("Error:", error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = { createApp, listenOnFreePort, parseArgs, toHTML };
