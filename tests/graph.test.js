const assert = require("node:assert");
const test = require("node:test");
const {
  assignColours,
  buildGraph,
  countCalls,
  findCycles,
  findMostConnected,
  findUnconnected,
  getNeighbours,
  pickLabels,
  placeExternal,
  placeUnconnected,
  search,
} = require("../callgrapy/public/graph.js");

function graphOf(funcCalls, classes = {}) {
  // Everything that makes a call is defined, as are the given classes
  const definitions = {};
  for (const name of Object.keys(funcCalls).filter(Boolean)) {
    definitions[name] = { kind: "function", class: null, file: "a.py", line: 1 };
  }
  for (const name of Object.keys(classes)) {
    definitions[name] = { kind: "class", class: name, file: "a.py", line: 1 };
  }
  return buildGraph({ funcCalls, definitions });
}

test("calls are counted, including those outside of any function", () => {
  const { nodes, edges } = graphOf({ "": ["a.f"], "a.f": [], "a.g": ["a.f", "a.f"] });
  assert.strictEqual(countCalls(nodes.get("a.f")), 3);
  assert.strictEqual(nodes.get("a.f").topLevelCalls, 1);
  assert.deepStrictEqual(edges, [
    { from: "a.g", to: "a.f", count: 2, implicit: false },
  ]);
});

test("functions that aren't defined are external", () => {
  const { nodes } = graphOf({ "a.f": ["json._Loader.load", "_run", "constructor"] });
  assert.strictEqual(nodes.get("a.f").external, false);
  assert.strictEqual(nodes.get("json._Loader.load").external, true);
  assert.strictEqual(nodes.get("json._Loader.load").label, "_Loader.load");
  assert.strictEqual(nodes.get("json._Loader.load").class, "json._Loader");
  assert.strictEqual(nodes.get("_run").class, null);
  assert.strictEqual(nodes.get("constructor").external, true);
});

test("creating an instance leads to its __init__", () => {
  const graph = graphOf(
    { "a.f": ["a.C"], "a.C": [], "a.C.__init__": ["a.g"], "a.g": [] },
    { "a.C": true }
  );
  assert.deepStrictEqual(
    [...getNeighbours(graph, "a.C")].sort(),
    ["a.C", "a.C.__init__", "a.f"]
  );
  assert.strictEqual(countCalls(graph.nodes.get("a.C.__init__")), 1);
});

test("the closest names are found first", () => {
  const graph = graphOf({ "run.other": [], "a.rerun": [], "a.runner": [], "a.run": [] });
  const names = (found) => found.map((node) => node.name);
  assert.deepStrictEqual(names(search(graph, " RUN ")), [
    "a.run",
    "a.runner",
    "a.rerun",
    "run.other",
  ]);
  assert.deepStrictEqual(search(graph, " "), []);
});

test("circular calls are found, including recursion", () => {
  const graph = graphOf({
    a: ["b"],
    b: ["c", "d"],
    c: ["a"],
    d: ["e"],
    e: ["e"],
    f: ["a", "e"],
  });
  assert.deepStrictEqual(
    findCycles(graph).map((group) => group.sort()),
    [["a", "b", "c"], ["e"]]
  );
});

test("very long call chains can be searched for cycles", () => {
  const calls = {};
  for (let i = 0; i < 50000; i++) {
    calls[`f${i}`] = [`f${(i + 1) % 50000}`];
  }
  assert.strictEqual(findCycles(graphOf(calls))[0].length, 50000);
});

test("only defined functions are listed as most connected", () => {
  const graph = graphOf({ a: ["x", "b"], b: ["x"], c: ["x"], d: [] });
  assert.deepStrictEqual(
    findMostConnected(graph).map(({ node, connections }) => [node.name, connections]),
    [["a", 2], ["b", 2], ["c", 1]]
  );
});

test("colours are stable and not shared until they run out", () => {
  const names = Array.from({ length: 42 }, (_, i) => `Class${i}`);
  const colours = assignColours(names);
  assert.strictEqual(new Set([...colours.values()].map((c) => c.background)).size, 42);
  assert.deepStrictEqual(assignColours([...names].reverse()), colours);
  assert.strictEqual(assignColours([...names, "Extra"]).size, 43);
});

test("external functions are placed around their callers", () => {
  const graph = graphOf({ f: ["x", "y"], g: ["x"], "": ["z"] });
  const placed = placeExternal(graph, { f: { x: 100, y: 0 }, g: { x: 0, y: 900 } });
  const [x, y, z] = placed;
  assert.deepStrictEqual(placed.map(({ id }) => id), ["x", "y", "z"]);
  assert.ok(Math.hypot(x.x - 50, x.y - 450) < 100); // Between both callers
  assert.ok(Math.hypot(y.x - 100, y.y) < 100);
  assert.ok(Math.hypot(z.x, z.y) > 900);
});

test("unconnected functions are placed below the rest", () => {
  const graph = graphOf({ a: ["b"], b: [], alone: ["alone", "print"] });
  assert.deepStrictEqual([...findUnconnected(graph, true)], ["alone"]);
  assert.deepStrictEqual([...findUnconnected(graph, false)], []);
  const [placed] = placeUnconnected(["alone"], {
    a: { x: 0, y: 0 },
    b: { x: 100, y: 50 },
    alone: { x: 0, y: 9000 },
  });
  assert.deepStrictEqual(placed, { id: "alone", x: 50, y: 190 });
});

test("labels that would overlap an earlier one are left out", () => {
  const labels = [
    { name: "first", text: "first", x: 0, y: 0 },
    { name: "covered", text: "covered", x: 9, y: 9 },
    { name: "far", text: "far", x: 0, y: 99 },
  ];
  assert.deepStrictEqual([...pickLabels(labels, 14)], ["first", "far"]);
});
