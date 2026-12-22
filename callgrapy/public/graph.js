// The call graph and the questions that can be asked of it. Used by both the
// page and the command line, so nothing here depends on the browser.

function getClass(name) {
  // Guess the class of a function that is defined outside of the analysed code.
  // Private functions start with an underscore, but are not classes.
  const parts = name.split(".");
  const index = parts.findIndex((part) => /^_*[A-Z]/.test(part));
  return index === -1 ? null : parts.slice(0, index + 1).join(".");
}

function getLabel(name, className) {
  // Methods keep their class name, so that each __init__ can be told apart
  if (className && name.startsWith(className)) {
    const start = className.lastIndexOf(".") + 1;
    return name.slice(start);
  }
  return name.slice(name.lastIndexOf(".") + 1) || name;
}

function buildGraph(data) {
  // Maps are used as functions can have names such as "constructor"
  const definitions = new Map(Object.entries(data.definitions ?? {}));
  const uncalled = new Set(data.uncalled ?? []);
  const nodes = new Map();
  const edges = new Map();

  const addNode = (name) => {
    if (!nodes.has(name)) {
      const definition = definitions.get(name);
      const className = definition ? definition.class : getClass(name);
      nodes.set(name, {
        name,
        label: getLabel(name, className),
        class: className,
        kind: definition?.kind ?? "external",
        external: !definition,
        file: definition?.file ?? null,
        line: definition?.line ?? null,
        uncalled: uncalled.has(name),
        topLevelCalls: 0, // Made from outside of any function
        callers: new Map(), // Names to the number of calls
        callees: new Map(),
      });
    }
    return nodes.get(name);
  };

  const addCalls = (from, to, count, implicit) => {
    from.callees.set(to.name, count);
    to.callers.set(from.name, count);
    edges.set(`${from.name}->${to.name}`, {
      from: from.name,
      to: to.name,
      count,
      implicit,
    });
  };

  for (const [caller, called] of Object.entries(data.funcCalls)) {
    const from = caller === "" ? null : addNode(caller);
    for (const name of called) {
      const to = addNode(name);
      if (from) {
        addCalls(from, to, (from.callees.get(name) ?? 0) + 1, false);
      } else {
        to.topLevelCalls += 1;
      }
    }
  }

  // Creating an instance of a class runs its __init__
  for (const node of nodes.values()) {
    const init = nodes.get(`${node.name}.__init__`);
    if (node.kind === "class" && init) {
      addCalls(node, init, countCalls(node), true);
    }
  }
  return { nodes, edges: [...edges.values()] };
}

function countCalls(node) {
  // The number of places that a function is called from
  let count = node.topLevelCalls;
  for (const calls of node.callers.values()) {
    count += calls;
  }
  return count;
}

function getNeighbours(graph, name) {
  const { callers, callees } = graph.nodes.get(name);
  return new Set([name, ...callers.keys(), ...callees.keys()]);
}

function search(graph, query, limit = 20) {
  const text = query.trim().toLowerCase();
  if (!text) {
    return [];
  }
  const rank = ({ name, label }) => {
    const last = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    if (last === text || label.toLowerCase() === text) return 0;
    if (last.startsWith(text)) return 1;
    return last.includes(text) ? 2 : 3;
  };
  return [...graph.nodes.values()]
    .filter((node) => node.name.toLowerCase().includes(text))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, limit);
}

function findMostConnected(graph, limit = 10) {
  const size = (node) => getNeighbours(graph, node.name).size - 1;
  return [...graph.nodes.values()]
    .filter((node) => !node.external)
    .map((node) => ({ node, connections: size(node) }))
    .filter(({ connections }) => connections > 0)
    .sort((a, b) => b.connections - a.connections)
    .slice(0, limit);
}

function findCycles(graph) {
  // Return groups of functions that can all end up calling each other, largest
  // first. Tarjan's algorithm, with a stack of its own as call chains can be
  // too long for recursion.
  const order = new Map();
  const lowest = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  for (const start of graph.nodes.keys()) {
    if (order.has(start)) {
      continue;
    }
    const work = [];
    const enter = (name) => {
      order.set(name, order.size);
      lowest.set(name, order.get(name));
      stack.push(name);
      onStack.add(name);
      work.push([name, graph.nodes.get(name).callees.keys()]);
    };
    const lower = (name, value) =>
      lowest.set(name, Math.min(lowest.get(name), value));

    enter(start);
    while (work.length > 0) {
      const [name, callees] = work[work.length - 1];
      const { value: callee, done } = callees.next();
      if (!done) {
        if (!order.has(callee)) {
          enter(callee);
        } else if (onStack.has(callee)) {
          lower(name, order.get(callee));
        }
        continue;
      }
      work.pop();
      if (work.length > 0) {
        lower(work[work.length - 1][0], lowest.get(name));
      }
      if (lowest.get(name) === order.get(name)) {
        const group = stack.splice(stack.lastIndexOf(name));
        group.forEach((member) => onStack.delete(member));
        if (group.length > 1 || graph.nodes.get(name).callees.has(name)) {
          cycles.push(group);
        }
      }
    }
  }
  return cycles.sort((a, b) => b.length - a.length);
}

function assignColours(names) {
  // Colours depend on the name, so that they stay the same between runs. Those
  // that would clash move on to the next free colour.
  const hues = 14;
  const lightness = [52, 36, 68];
  const slots = hues * lightness.length;
  const taken = new Set();
  const colours = new Map();
  for (const name of [...names].sort()) {
    let hash = 0;
    for (const character of name) {
      hash = (hash * 31 + character.codePointAt(0)) >>> 0;
    }
    if (taken.size === slots) {
      taken.clear();
    }
    let slot = hash % slots;
    while (taken.has(slot)) {
      slot = (slot + 1) % slots;
    }
    taken.add(slot);
    const hue = Math.round(((slot % hues) * 360) / hues);
    const light = lightness[Math.floor(slot / hues)];
    colours.set(name, {
      background: `hsl(${hue}, 62%, ${light}%)`,
      border: `hsl(${hue}, 62%, ${light - 14}%)`,
    });
  }
  return colours;
}

function findUnconnected(graph, ignoreExternal) {
  // Functions without a line to any other function
  const unconnected = new Set();
  for (const node of graph.nodes.values()) {
    const others = [...node.callers.keys(), ...node.callees.keys()].filter(
      (name) => name !== node.name && !(ignoreExternal && graph.nodes.get(name).external)
    );
    if (others.length === 0 && !(ignoreExternal && node.external)) {
      unconnected.add(node.name);
    }
  }
  return unconnected;
}

function placeUnconnected(names, positions) {
  // Put these functions in rows below the rest of the graph
  const SPACING = 70;
  const ignored = new Set(names);
  const placed = Object.entries(positions).filter(([name]) => !ignored.has(name));
  const range = (axis) =>
    placed.reduce(
      ([low, high], [, position]) => [
        Math.min(low, position[axis]),
        Math.max(high, position[axis]),
      ],
      [0, 0]
    );
  const [left, right] = range("x");
  const [, bottom] = range("y");
  const columns = Math.max(
    Math.ceil(Math.sqrt(names.length)),
    Math.floor((right - left) / SPACING) + 1
  );
  const start = (left + right - (Math.min(columns, names.length) - 1) * SPACING) / 2;
  return names.map((id, i) => ({
    id,
    x: start + (i % columns) * SPACING,
    y: bottom + 2 * SPACING + Math.floor(i / columns) * SPACING,
  }));
}

function pickLabels(labels, size) {
  // Choose the labels that fit without overlapping, preferring earlier ones
  const picked = [];
  for (const { name, text, x, y } of labels) {
    const box = { name, x, y, width: text.length * size * 0.6, height: size * 1.5 };
    const overlaps = (other) =>
      Math.abs(x - other.x) < (box.width + other.width) / 2 &&
      Math.abs(y - other.y) < box.height;
    if (!picked.some(overlaps)) {
      picked.push(box);
    }
  }
  return new Set(picked.map(({ name }) => name));
}

function placeExternal(graph, positions) {
  // Put each external function in the middle of the functions that call it, or
  // around the edge of the graph if it's only called from outside of a function.
  // Those with the same callers spiral outwards.
  const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
  const nodes = [...graph.nodes.values()];
  const radius = nodes
    .filter((node) => !node.external)
    .map(({ name }) => Math.hypot(positions[name].x, positions[name].y))
    .reduce((a, b) => Math.max(a, b), 0);
  const placed = new Map(); // Callers to the number of functions around them
  return nodes
    .filter((node) => node.external)
    .map(({ name, callers }) => {
      const around = [...callers.keys()].map((caller) => positions[caller]);
      const mean = (axis) =>
        around.reduce((sum, position) => sum + position[axis], 0) / (around.length || 1);
      const key = [...callers.keys()].sort().join("\n");
      const index = placed.get(key) ?? 0;
      placed.set(key, index + 1);
      const distance = around.length > 0 ? 60 * Math.sqrt(index + 1) : radius + 150;
      const angle = index * GOLDEN_ANGLE;
      return {
        id: name,
        x: mean("x") + distance * Math.cos(angle),
        y: mean("y") + distance * Math.sin(angle),
      };
    });
}

if (typeof module !== "undefined") {
  module.exports = {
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
  };
}
