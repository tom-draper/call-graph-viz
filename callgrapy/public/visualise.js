const FUNCTION_COLOUR = { background: "#94a3b8", border: "#64748b" };
const EXTERNAL_COLOUR = { background: "#f8fafc", border: "#94a3b8" };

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

  const nodes = new vis.DataSet(
    allNodes.map((node) => ({
      id: node.name,
      label: node.label,
      title: describeNode(node),
      value: countCalls(node) + node.callees.size,
      color: { ...colourOf(node), highlight: colourOf(node) },
      shapeProperties: { borderDashes: node.external ? [3, 3] : false },
    }))
  );
  const edges = new vis.DataSet(
    graph.edges.map((edge, id) => ({
      id,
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
        scaling: { min: 8, max: 34, label: { min: 13, max: 22 } },
        font: { color: "#1e293b", strokeWidth: 3, strokeColor: "#ffffff" },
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
        barnesHut: { springLength: 110, avoidOverlap: 0.2 },
        stabilization: { iterations: allNodes.length > 1000 ? 150 : 500 },
      },
    }
  );

  // Only part of the graph is shown while something is in focus
  let focus = null; // The names to show, and the selected function if any

  function updateVisible() {
    const hideExternal = byId("hide-external").checked;
    const isVisible = (node) =>
      (!focus || focus.names.has(node.name)) &&
      (!hideExternal || !node.external || node.name === focus?.selected);
    const visible = new Set(allNodes.filter(isVisible).map((node) => node.name));

    nodes.update(
      allNodes.map(({ name }) => ({ id: name, hidden: !visible.has(name) }))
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
  const external = allNodes.filter((node) => node.external).length;
  byId("summary").textContent =
    plural(allNodes.length - external, "function") +
    (external ? ` and ${external} external` : "");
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
    if (focus) {
      updateVisible();
    } else {
      network.fit();
    }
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
