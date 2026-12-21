const assert = require("node:assert");
const test = require("node:test");
const { parseArgs } = require("../main.js");

test("defaults to including imports but not the standard library", () => {
  assert.deepStrictEqual(parseArgs(["app"]), {
    file: "app.py",
    includeImports: true,
    includeStdLib: false,
  });
});

test("flags can be given with or without a filename", () => {
  const expected = { includeImports: false, includeStdLib: true };
  const flags = ["-imports", "false", "--stdlib", "True"];
  assert.deepStrictEqual(parseArgs(flags), { file: "main.py", ...expected });
  assert.deepStrictEqual(parseArgs([...flags, "app.py"]), {
    file: "app.py",
    ...expected,
  });
});

test("invalid arguments are rejected", () => {
  assert.throws(() => parseArgs(["-imports"]), /true or false/);
  assert.throws(() => parseArgs(["-stdlib", "maybe"]), /true or false/);
  assert.throws(() => parseArgs(["-unknown", "true"]), /Unknown flag/);
  assert.throws(() => parseArgs(["a.py", "b.py"]), /Unexpected argument/);
});
