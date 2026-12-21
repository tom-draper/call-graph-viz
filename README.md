# Call Graph Visualiser

A Python function call graph visualiser tool to help you visualise the complexity and structure of your Python programs.

Each node is a Python function and the directed connections drawn between them represent function calls. The thickness of the connection represents the number of times the function call is made. Nodes are colour coded by the class they belong to.

![Example2](https://user-images.githubusercontent.com/41476809/139538596-ed31f372-2c31-4e9a-9bb1-871411bb8a8a.png)

## Usage

Requires Node.js and Python 3.10 or newer. Your code is only parsed, never run.

```bash
npx call-graph-viz path/to/file.py
npx call-graph-viz path/to/folder
```

The graph opens in your browser at http://localhost:8080, or the next free port. Set the `PORT` environment variable to use a specific port. It works offline and can only be reached from your own machine.

Imports are looked up from the directory you run the command in, and from the file's own directory.

### Exploring the graph

- Click a function to show only its callers and the functions it calls. Press Esc to show everything again.
- Press `/` to search by name.
- Hover over a function to see its full name, location and number of calls.
- Functions with a dashed outline are external, meaning they are defined outside of the analysed code. They can be hidden.
- The sidebar lists the most connected functions, circular calls, possibly unused functions and classes.

Possibly unused functions are only a hint. Python can call functions in ways that can't be seen without running the code.

### Command Line Arguments

#### imports flag (Boolean)
If available, include other Python files imported by the specified Python file. Defaults to true.

```bash
npx call-graph-viz path/to/file.py -imports false
```

#### depth flag (Number)
How many levels of imports to follow. Defaults to 3.

```bash
npx call-graph-viz path/to/file.py -depth 1
```

#### stdlib flag (Boolean)
Include functions of the Python Standard Library. Defaults to false.

```bash
npx call-graph-viz path/to/file.py -stdlib true
```

#### open flag (Boolean)
Open the graph in the browser. Defaults to true when run in a terminal.

```bash
npx call-graph-viz path/to/file.py -open false
```

#### export flag (File)
Save the graph to a file instead of starting a server. The format depends on the extension: `.html` for a page that works on its own, `.mmd` for [Mermaid](https://mermaid.js.org), or `.json`.

```bash
npx call-graph-viz path/to/file.py -export graph.html
```

## Development

```bash
npm install
node main path/to/file.py
npm test
```
