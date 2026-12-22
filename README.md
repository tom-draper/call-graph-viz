# Call Graph Visualiser

A Python function call graph visualiser tool to help you visualise the complexity and structure of your Python programs.

Each node is a Python function and the directed connections drawn between them represent function calls. The thickness of the connection represents the number of times the function call is made. Nodes are colour coded by the class they belong to.

![Example2](https://user-images.githubusercontent.com/41476809/139538596-ed31f372-2c31-4e9a-9bb1-871411bb8a8a.png)

## Usage

Requires Python 3.10 or newer, with nothing else to install. Your code is only parsed, never run.

```bash
uvx call-graph-viz path/to/file.py
uvx call-graph-viz path/to/folder
```

Without a path it analyses the current folder. `pipx run call-graph-viz` works the same way, or install it with `pip install call-graph-viz`.

The graph opens in your browser at http://localhost:8080, or the next free port. It works offline and can only be reached from your own machine.

Imports are looked up from the directory you run the command in, and from the file's own directory.

### Exploring the graph

- Click a function to show only its callers and the functions it calls. Press Esc to show everything again.
- Press `/` to search by name.
- Hover over a function to see its full name, location and number of calls.
- Functions with a dashed outline are external, meaning they are defined outside of the analysed code. They can be hidden.
- The sidebar lists the most connected functions, circular calls, possibly unused functions and classes.

Possibly unused functions are only a hint. Python can call functions in ways that can't be seen without running the code.

### Options

| Option | Description |
| --- | --- |
| `--depth N` | Levels of imports to follow. `0` analyses only the given files. Defaults to 3. |
| `--stdlib` | Include functions of the Python Standard Library. |
| `--no-open` | Don't open the browser. It only opens by default when run in a terminal. |
| `--port N` | Serve on this port instead of 8080 or the next free one. |
| `--export FILE` | Save the graph to a file instead of starting a server. The extension sets the format: `.html` for a page that works on its own, `.mmd` for [Mermaid](https://mermaid.js.org), or `.json`. |

```bash
uvx call-graph-viz path/to/file.py --depth 1 --export graph.html
```

## Development

```bash
python3 -m call_graph_viz path/to/file.py
python3 -m unittest discover tests
node --test tests/graph.test.js
```

The page's JavaScript tests need Node.js. Nothing else does.
