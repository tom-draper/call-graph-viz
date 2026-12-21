const { spawnSync } = require("child_process");
const path = require("path");
const express = require("express");

const CODE_DIR = path.join(__dirname, "code");
const PUBLIC_DIR = path.join(__dirname, "public");

const USAGE =
  "Usage: node main [filename].py [-imports true|false] [-stdlib true|false]";

const FLAGS = {
  imports: "includeImports",
  import: "includeImports",
  stdlib: "includeStdLib",
  standardlib: "includeStdLib",
  standardlibrary: "includeStdLib",
};

function parseBoolean(flag, value) {
  if (["true", "t"].includes(value?.toLowerCase())) {
    return true;
  }
  if (["false", "f"].includes(value?.toLowerCase())) {
    return false;
  }
  throw new Error(`${flag} must be followed by true or false`);
}

function parseArgs(args) {
  const options = { file: null, includeImports: true, includeStdLib: false };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("-")) {
      const option = FLAGS[arg.replace(/^--?/, "")];
      if (option === undefined) {
        throw new Error(`Unknown flag ${arg}`);
      }
      options[option] = parseBoolean(arg, args[++i]);
    } else if (options.file === null) {
      options.file = arg.endsWith(".py") ? arg : arg + ".py";
    } else {
      throw new Error(`Unexpected argument ${arg}`);
    }
  }

  if (options.file === null) {
    console.log(
      'Using default main.py\nRun "node main [filename].py" to specify a file within the code directory'
    );
    options.file = "main.py";
  }
  return options;
}

function extract({ file, includeImports, includeStdLib }) {
  // Write the call graph of a file to public/data.json
  const args = [
    path.join(__dirname, "extract.py"),
    path.join(CODE_DIR, file),
    "--root",
    CODE_DIR,
    "--output",
    path.join(PUBLIC_DIR, "data.json"),
  ];
  if (!includeImports) {
    args.push("--no-imports");
  }
  if (includeStdLib) {
    args.push("--stdlib");
  }

  console.log("Extracting:", file);
  const commands =
    process.platform === "win32" ? ["py", "python"] : ["python3", "python"];
  for (const command of commands) {
    const result = spawnSync(command, args, { stdio: "inherit" });
    if (result.error?.code === "ENOENT") {
      continue; // Not installed under this name
    }
    if (result.error) {
      throw result.error;
    }
    return result.status === 0;
  }
  throw new Error("Python 3.10 or newer is required, but was not found");
}

function serve() {
  const port = process.env.PORT || 8080;
  const app = express();
  app.use(express.static(PUBLIC_DIR));

  const server = app.listen(port);
  server.on("listening", () => {
    console.log("Server started at: http://localhost:" + port);
  });
  server.on("error", (error) => {
    console.error("Error: could not start server:", error.message);
    process.exitCode = 1;
  });
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`Error: ${error.message}\n${USAGE}`);
    process.exitCode = 1;
    return;
  }

  try {
    if (extract(options)) {
      serve();
    } else {
      process.exitCode = 1;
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
