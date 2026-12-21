const assert = require("node:assert");
const test = require("node:test");
const { createApp, listenOnFreePort, parseArgs, toHTML } = require("../main.js");

test("defaults to including imports but not the standard library", () => {
  assert.deepStrictEqual(parseArgs(["app", "-open", "true"]), {
    target: "app.py",
    includeImports: true,
    includeStdLib: false,
    depth: 3,
    open: true,
    exportTo: null,
  });
});

test("flags can be given with or without a filename", () => {
  const expected = {
    includeImports: false,
    includeStdLib: true,
    depth: 3,
    open: false,
    exportTo: null,
  };
  const flags = ["-imports", "false", "--stdlib", "True", "-open", "false"];
  assert.deepStrictEqual(parseArgs(flags), { target: "main.py", ...expected });
  assert.deepStrictEqual(parseArgs([...flags, "app.py"]), {
    target: "app.py",
    ...expected,
  });
});

test("folders can be given", () => {
  assert.strictEqual(parseArgs([__dirname]).target, __dirname);
  assert.strictEqual(parseArgs([__filename]).target, __filename + ".py");
});

test("invalid arguments are rejected", () => {
  assert.throws(() => parseArgs(["-imports"]), /true or false/);
  assert.throws(() => parseArgs(["-stdlib", "maybe"]), /true or false/);
  assert.throws(() => parseArgs(["-depth", "-1"]), /whole number/);
  assert.throws(() => parseArgs(["-export"]), /.html, .mmd or .json/);
  assert.throws(() => parseArgs(["-export", "main.py"]), /.html, .mmd or .json/);
  assert.throws(() => parseArgs(["-constructor", "true"]), /Unknown flag/);
  assert.throws(() => parseArgs(["-unknown", "true"]), /Unknown flag/);
  assert.throws(() => parseArgs(["a.py", "b.py"]), /Unexpected argument/);
});

test("a busy port is skipped, and the graph is only served locally", async () => {
  const app = createApp('{"funcCalls": {}}');
  const servers = [];
  try {
    servers.push(await listenOnFreePort(app, 18080));
    servers.push(await listenOnFreePort(app, servers[0].address().port));
    const [first, second] = servers.map((server) => server.address());
    assert.notStrictEqual(first.port, second.port);
    assert.strictEqual(second.address, "127.0.0.1");

    const response = await fetch(`http://127.0.0.1:${second.port}/data.json`);
    assert.deepStrictEqual(await response.json(), { funcCalls: {} });
  } finally {
    servers.forEach((server) => server.close());
    servers.forEach((server) => server.closeAllConnections?.());
  }
});

test("exported pages include everything they need", () => {
  const data = { funcCalls: { "</script>$&": ["$'"] } };
  const html = toHTML(JSON.stringify(data));
  assert.doesNotMatch(html, /<script src=|<link rel="stylesheet"/);
  const [, json] = html.match(/<script id="data"[^>]*>(.*?)<\/script>/);
  assert.deepStrictEqual(JSON.parse(json), data);
});
