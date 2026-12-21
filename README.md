# Call Graph Visualiser

A Python function call graph visualiser tool to help you visualise the complexity and structure of your Python programs.

Each node is a Python function and the directed connections drawn between them represent function calls. The thickness of the connection represents the number of times the function call is made. Nodes are colour coded by the class they belong to.

![Example2](https://user-images.githubusercontent.com/41476809/139538596-ed31f372-2c31-4e9a-9bb1-871411bb8a8a.png)

## Usage

Requires Node.js and Python 3.10 or newer. Your code is only parsed, never run.

Install npm dependencies:

```bash
npm install
```

Run the <code>main.js</code> file using node, followed by the path of the Python file to visualise:

```bash
node main path/to/file.py
```

Then open http://localhost:8080. Set the `PORT` environment variable to use a different port.

Imports are looked up from the directory you run the command in, and from the file's own directory.

### Command Line Arguments

#### imports flag (Boolean)
If available, include other Python files imported by the specified Python file. Defaults to true.

```bash
node main path/to/file.py -imports false
```

#### stdlib flag (Boolean)
Include functions of the Python Standard Library. Defaults to false.

```bash
node main path/to/file.py -stdlib true
```

## Tests

```bash
npm test
```
