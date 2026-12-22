const FUNCTION_COLOUR = { background: "#94a3b8", border: "#64748b" };
const EXTERNAL_COLOUR = { background: "#f8fafc", border: "#94a3b8" };

const LARGE_GRAPH = 300; // Nodes
const LABEL_SIZE = 14;

const byId = (id) => document.getElementById(id);

function element(tag, className, text) {
  const created = document.createElement(tag);
  created.className = className;
  created.textContent = text;
  return created;
}

function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function fillList(list, items) {
  // Each item is a button, with an optional colour and count
  list.replaceChildren(
    ...items.map(({ text, title, colour, count, onClick }) => {
      const button = element("button", "", "");
      button.type = "button";
      button.title = title ?? text;
      if (colour) {
        const swatch = element("span", "swatch", "");
        swatch.style.background = colour.background;
        swatch.style.border = `1px solid ${colour.border}`;
        button.append(swatch);
      }
      button.append(element("span", "name", text));
      if (count !== undefined) {
        button.append(element("span", "count", count));
      }
      button.addEventListener("click", onClick);
      const item = document.createElement("li");
      item.append(button);
      return item;
    })
  );
}

function describeLocation(node) {
  return node.external
    ? "Defined outside of the analysed code"
    : `${node.file}:${node.line}`;
}

function describeNode(node) {
  return [
    node.name,
    describeLocation(node),
    `Called from ${plural(countCalls(node), "place")}`,
  ].join("\n");
}

function connections(node) {
  return countCalls(node) + node.callees.size;
}

function visualise(data) {
  const graph = buildGraph(data);
  const allNodes = [...graph.nodes.values()];
  const classes = groupByClass(allNodes);
  const colours = assignColours(classes.keys());

  const colourOf = (node) => {
    const colour = colours.get(node.class) ?? FUNCTION_COLOUR;
    return node.external && node.class
      ? { ...EXTERNAL_COLOUR, border: colour.border }
      : node.external
        ? EXTERNAL_COLOUR
        : colour;
  };

  // External functions start hidden in large graphs. They are left out of the
  // layout too, which makes it quicker and groups the program's own functions.
  const external = allNodes.filter((node) => node.external);
  const internalCount = allNodes.length - external.length;
  const isLarge = allNodes.length > LARGE_GRAPH;
  const startHidden = isLarge && external.length > 0 && internalCount > 0;
  byId("hide-external").checked = startHidden;
  const isLeftOut = (node) => startHidden && node.external;
  const unconnected = isLarge ? findUnconnected(graph, startHidden) : new Set();
  const isLaidOut = (node) => !isLeftOut(node) && !unconnected.has(node.name);
  const laidOutCount = allNodes.filter(isLaidOut).length;

  // The square root stops one very common function from dwarfing the rest
  const mostConnections = Math.max(1, ...allNodes.map(connections));
  const sizeOf = (node) => 8 + 26 * Math.sqrt(connections(node) / mostConnections);

  const nodes = new vis.DataSet(
    allNodes.map((node) => ({
      id: node.name,
      label: node.label,
      title: describeNode(node),
      size: sizeOf(node),
      color: { ...colourOf(node), highlight: colourOf(node) },
      shapeProperties: { borderDashes: node.external ? [3, 3] : false },
      hidden: isLeftOut(node),
      physics: isLaidOut(node),
    }))
  );
  const edges = new vis.DataSet(
    graph.edges.map((edge, id) => ({
      id,
      hidden: isLeftOut(graph.nodes.get(edge.to)),
      physics: !isLeftOut(graph.nodes.get(edge.to)),
      from: edge.from,
      to: edge.to,
      value: edge.count,
      dashes: edge.implicit,
      title: edge.implicit
        ? `${edge.from} runs its __init__`
        : `${edge.from} calls ${edge.to} from ${plural(edge.count, "place")}`,
      color: {
        color: colourOf(graph.nodes.get(edge.from)).border,
        inherit: false,
        opacity: 0.6,
      },
    }))
  );

  const network = new vis.Network(
    byId("network"),
    { nodes, edges },
    {
      layout: { improvedLayout: false, randomSeed: 1 },
      nodes: {
        shape: "dot",
        borderWidth: 1.5,
        // Labels too small to read are not drawn
        scaling: { label: { enabled: false, drawThreshold: 7, maxVisible: 26 } },
        font: { size: LABEL_SIZE, color: "#1e293b", strokeWidth: 3, strokeColor: "#ffffff" },
      },
      edges: {
        arrows: { to: { enabled: true, scaleFactor: 0.5 } },
        scaling: { min: 1, max: 7 },
        smooth: { type: "curvedCW", roundness: 0.12 },
      },
      interaction: {
        hover: true,
        tooltipDelay: 150,
        hideEdgesOnDrag: graph.edges.length > 1500,
      },
      physics: {
        barnesHut: { springLength: 110, avoidOverlap: 0.2, centralGravity: isLarge ? 0.6 : 0.3 },
        stabilization: {
          iterations: Math.max(100, Math.min(500, Math.round(100_000 / Math.max(1, laidOutCount)))),
        },
      },
    }
  );

  // Only part of the graph is shown while something is in focus
  let focus = null; // The names to show, and the selected function if any

  const byConnections = [...allNodes].sort((a, b) => connections(b) - connections(a));

  function fittedScale(names) {
    // Roughly how far the view zooms out to fit these nodes
    const positions = Object.values(network.getPositions(names));
    const { clientWidth, clientHeight } = byId("network");
    const extent = (axis) => {
      const values = positions.map((position) => position[axis]);
      return Math.max(...values) - Math.min(...values) + 100;
    };
    return positions.length > 0
      ? Math.min(clientWidth / extent("x"), clientHeight / extent("y"))
      : 1;
  }

  function updateVisible() {
    const hideExternal = byId("hide-external").checked;
    // What was asked for is shown, even if it's external
    const isChosen = (name) => focus && (focus.selected ?? name) === name;
    const isVisible = (node) =>
      (!focus || focus.names.has(node.name)) &&
      (!hideExternal || !node.external || isChosen(node.name));
    const visible = new Set(allNodes.filter(isVisible).map((node) => node.name));

    const readableSize = Math.max(LABEL_SIZE, 11 / fittedScale([...visible]));
    const positions = network.getPositions([...visible]);
    const readable = pickLabels(
      byConnections
        .filter(({ name }) => visible.has(name))
        .map((node) => ({
          name: node.name,
          text: node.label,
          x: positions[node.name].x,
          y: positions[node.name].y + sizeOf(node), // Labels are below their node
        })),
      readableSize
    );
    nodes.update(
      allNodes.map((node) => ({
        id: node.name,
        hidden: !visible.has(node.name),
        font: { size: readable.has(node.name) ? readableSize : LABEL_SIZE },
      }))
    );
    edges.update(
      graph.edges.map(({ from, to }, id) => {
        const selected = focus?.selected;
        const inFocus = !selected || from === selected || to === selected;
        return { id, hidden: !(inFocus && visible.has(from) && visible.has(to)) };
      })
    );
    byId("show-all").hidden = !focus;
    network.setSize("100%", "100%"); // The details panel may have opened or closed
    if (visible.size > 0) {
      network.fit({ nodes: [...visible], maxZoomLevel: 1.4, animation: { duration: 350 } });
    }
  }

  function showAll() {
    focus = null;
    network.unselectAll();
    byId("selected").hidden = true;
    updateVisible();
  }

  function showGroup(names) {
    focus = { names: new Set(names), selected: null };
    network.unselectAll();
    byId("selected").hidden = true;
    updateVisible();
  }

  function select(name) {
    focus = { names: getNeighbours(graph, name), selected: name };
    showDetails(graph.nodes.get(name));
    updateVisible();
    network.selectNodes([name], false);
  }

  const nodeItem = (name, count) => ({
    text: graph.nodes.get(name).label,
    title: name,
    colour: colourOf(graph.nodes.get(name)),
    count,
    onClick: () => select(name),
  });

  function showDetails(node) {
    const panel = byId("selected");
    const kind = { class: "Class", function: "Function", external: "External" };
    panel.replaceChildren(
      element("h2", "", node.name),
      element("p", "", `${kind[node.kind]}. ${describeLocation(node)}`),
      element("p", "", `Called from ${plural(countCalls(node), "place")}`)
    );
    if (node.topLevelCalls > 0) {
      panel.append(
        element("p", "", `${node.topLevelCalls} of those outside of any function`)
      );
    }
    for (const [heading, related] of [
      ["Called by", node.callers],
      ["Calls", node.callees],
    ]) {
      if (related.size > 0) {
        const list = element("ul", "names", "");
        fillList(list, [...related].map(([name, count]) => nodeItem(name, count)));
        panel.append(element("h3", "", heading), list);
      }
    }
    panel.scrollTop = 0;
    panel.hidden = false;
  }

  function addSection(id, items) {
    const section = byId(id);
    fillList(section.querySelector("ul"), items);
    section.hidden = items.length === 0;
  }

  function addFindings() {
    addSection(
      "connected",
      findMostConnected(graph).map(({ node, connections }) =>
        nodeItem(node.name, connections)
      )
    );
    addSection(
      "cycles",
      findCycles(graph).map((group) => {
        const labels = group.map((name) => graph.nodes.get(name).label);
        const more = labels.length > 3 ? ", ..." : "";
        return {
          text: labels.slice(0, 3).join(", ") + more,
          title: group.slice(0, 30).join("\n"),
          count: group.length,
          onClick: () => (group.length === 1 ? select(group[0]) : showGroup(group)),
        };
      })
    );
    addSection(
      "uncalled",
      allNodes.filter((node) => node.uncalled).map((node) => nodeItem(node.name))
    );
  }

  function addClasses() {
    const members = [...classes]
      .map(([name, group]) => ({ name, group, label: getLabel(name, name) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    addSection(
      "classes",
      members.map(({ name, group, label }) => ({
        text: label,
        title: name,
        colour: colours.get(name),
        count: group.length,
        onClick: () => showGroup(group.map((node) => node.name)),
      }))
    );
  }

  function addSearch() {
    const input = byId("search");
    const update = () => {
      const found = search(graph, input.value);
      fillList(byId("results"), found.map((node) => ({
        ...nodeItem(node.name),
        text: node.name,
      })));
      if (input.value.trim() && found.length === 0) {
        byId("results").append(element("li", "hint", "No functions found"));
      }
      return found;
    };
    input.addEventListener("input", update);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        const [first] = update();
        if (first) {
          select(first.name);
        }
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "/" && document.activeElement !== input) {
        event.preventDefault();
        input.focus();
      } else if (event.key === "Escape") {
        input.value = "";
        update();
        showAll();
      }
    });
  }

  addFindings();
  addClasses();
  addSearch();
  byId("summary").textContent =
    plural(internalCount, "function") +
    (external.length ? ` and ${external.length} external` : "");
  byId("hide-external").addEventListener("change", updateVisible);
  byId("show-all").addEventListener("click", showAll);
  network.on("click", ({ nodes: [name] }) => {
    if (name !== undefined) {
      select(name);
    } else if (focus) {
      showAll();
    }
  });

  // Nodes stay where they are once laid out, so that hiding some of them
  // doesn't move the rest
  const status = byId("status");
  status.textContent = allNodes.length > 0 ? "Arranging" : "No functions found";
  const finish = () => {
    network.setOptions({ physics: false });
    status.hidden = allNodes.length > 0;
    nodes.update(placeUnconnected([...unconnected], network.getPositions()));
    if (startHidden) {
      nodes.update(placeExternal(graph, network.getPositions()));
    }
    updateVisible();
  };
  network.once("stabilizationIterationsDone", finish);
}

function groupByClass(nodes) {
  const classes = new Map();
  for (const node of nodes) {
    if (node.class) {
      classes.set(node.class, [...(classes.get(node.class) ?? []), node]);
    }
  }
  return classes;
}

async function load() {
  // Exported pages contain their data
  const exported = byId("data");
  if (exported) {
    return JSON.parse(exported.textContent);
  }
  const response = await fetch("data.json");
  if (!response.ok) {
    throw new Error(`the server responded with ${response.status}`);
  }
  return response.json();
}

load()
  .then(visualise)
  .catch((error) => {
    byId("status").hidden = false;
    byId("status").textContent = `Could not show the graph: ${error.message}`;
  });
