"""Save a call graph as a page that works on its own, a Mermaid diagram or JSON."""

import json
import re
from pathlib import Path

PUBLIC_DIR = Path(__file__).resolve().parent / "public"


def to_json(data):
    return json.dumps(data, indent=4) + "\n"


def to_html(data):
    """Return the page with its styles, scripts and data included."""

    def read(file):
        return (PUBLIC_DIR / file).read_text(encoding="utf-8")

    # A function name can't end the script early if it has no "<"
    text = json.dumps(data).replace("<", "\\u003c")
    page = read("index.html")
    page = re.sub(
        r'<link rel="stylesheet" href="([^"]+)" />',
        lambda match: f"<style>\n{read(match[1])}</style>",
        page,
    )
    page = re.sub(
        r'<script src="([^"]+)"></script>',
        lambda match: f"<script>\n{read(match[1])}</script>",
        page,
    )
    data_script = f'<script id="data" type="application/json">{text}</script>'
    return page.replace("<body>", f"<body>\n    {data_script}", 1)


def get_class(name):
    """Guess the class of a function defined outside of the analysed code."""
    parts = name.split(".")
    for index, part in enumerate(parts):
        # Private functions start with an underscore, but are not classes
        if re.match("_*[A-Z]", part):
            return ".".join(parts[: index + 1])
    return None


def get_label(name, class_name):
    # Methods keep their class name, so that each __init__ can be told apart
    if class_name and name.startswith(class_name):
        return name[class_name.rfind(".") + 1 :]
    return name.rsplit(".", 1)[-1] or name


def to_mermaid(data):
    definitions = data.get("definitions", {})
    labels = {}  # In the order functions are first seen
    calls = {}  # Number of calls between each pair of functions
    called = dict.fromkeys(data["funcCalls"], 0)  # Number of places each is called from

    for caller, called_functions in data["funcCalls"].items():
        for name in [caller] * (caller != "") + called_functions:
            if name not in labels:
                definition = definitions.get(name)
                class_name = definition["class"] if definition else get_class(name)
                labels[name] = get_label(name, class_name)
        for name in called_functions:
            called[name] = called.get(name, 0) + 1
            if caller:
                calls[caller, name] = calls.get((caller, name), 0) + 1

    # Creating an instance of a class runs its __init__
    implicit = set()
    for name in labels:
        init = f"{name}.__init__"
        if definitions.get(name, {}).get("kind") == "class" and init in labels:
            calls[name, init] = called[name]
            implicit.add((name, init))

    # Nodes are numbered, as names can include Mermaid's own syntax
    ids = {name: f"n{i}" for i, name in enumerate(labels)}
    lines = ["flowchart LR"]
    for name, label in labels.items():
        label = re.sub(r'[#"<>&]', lambda match: f"#{ord(match[0])};", label)
        shape = f'["{label}"]' if name in definitions else f'(["{label}"])'
        lines.append(f"  {ids[name]}{shape}")
    for (caller, name), count in calls.items():
        if (caller, name) in implicit:
            arrow = "-.->"
        else:
            arrow = f"-->|{count}|" if count > 1 else "-->"
        lines.append(f"  {ids[caller]} {arrow} {ids[name]}")
    return "\n".join(lines) + "\n"


# Ways to save the graph, by file extension
EXPORTERS = {".html": to_html, ".mmd": to_mermaid, ".json": to_json}
