"""Visualise the function call graph of a Python program in the browser."""

import argparse
import functools
import json
import os
import platform
import socketserver
import subprocess
import sys
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .export import EXPORTERS, PUBLIC_DIR
from .extract import DEFAULT_DEPTH, extract

# Only accept connections from this machine
HOST = "127.0.0.1"
FIRST_PORT = 8080


def count(text):
    if not text.isdigit():
        raise argparse.ArgumentTypeError("must be a whole number")
    return int(text)


def export_file(text):
    if Path(text).suffix.lower() not in EXPORTERS:
        raise argparse.ArgumentTypeError("must be a .html, .mmd or .json file")
    return Path(text)


def parse_args(args=None):
    parser = argparse.ArgumentParser(prog="call-graph-viz", description=__doc__)
    parser.add_argument(
        "path",
        nargs="?",
        default=".",
        type=Path,
        help="Python file or folder to analyse (default: the current folder)",
    )
    parser.add_argument(
        "--depth",
        type=count,
        default=DEFAULT_DEPTH,
        help="levels of imports to follow, 0 for none (default: %(default)s)",
    )
    parser.add_argument(
        "--stdlib",
        action="store_true",
        help="include functions of the Python Standard Library",
    )
    parser.add_argument(
        "--open",
        action=argparse.BooleanOptionalAction,
        help="open the graph in the browser (default: when run in a terminal)",
    )
    parser.add_argument(
        "--port",
        type=count,
        help=f"port to serve the graph on (default: {FIRST_PORT} or the next free one)",
    )
    parser.add_argument(
        "--export",
        type=export_file,
        metavar="FILE",
        help="save the graph to a .html, .mmd (Mermaid) or .json file instead",
    )
    options = parser.parse_args(args)
    if options.open is None:
        options.open = sys.stdout.isatty()
    return options


class Handler(SimpleHTTPRequestHandler):
    # The system's file types can be wrong, such as on some Windows machines
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".css": "text/css",
        ".html": "text/html",
        ".js": "text/javascript",
    }

    def __init__(self, *args, data, **kwargs):
        self.data = data
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    def do_GET(self):
        if self.path.split("?")[0] != "/data.json":
            super().do_GET()
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(self.data)))
        self.end_headers()
        self.wfile.write(self.data)

    def log_message(self, format, *args):
        pass  # Requests are not worth reporting


class Server(ThreadingHTTPServer):
    # Otherwise Windows lets a second server use a port that is already in use
    allow_reuse_address = os.name != "nt"
    allow_reuse_port = False
    daemon_threads = True

    def server_bind(self):
        # Looking up the host name, as HTTPServer does, can take seconds
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def create_server(data, port):
    handler = functools.partial(Handler, data=json.dumps(data).encode())
    return Server((HOST, port), handler)


def create_server_on_free_port(data, first_port=FIRST_PORT):
    for port in range(first_port, first_port + 20):
        try:
            return create_server(data, port)
        except OSError:
            pass  # In use, or not allowed
    return create_server(data, 0)  # Any free port


def open_browser(url):
    # Python can't open the Windows browser from WSL by itself
    if "microsoft" in platform.release().lower():
        for command in (["wslview", url], ["cmd.exe", "/c", "start", url]):
            try:
                subprocess.Popen(
                    command,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                return
            except OSError:
                pass  # Not installed
    webbrowser.open(url)


def serve(data, options):
    # Only look for another port if one wasn't asked for
    if options.port is None:
        server = create_server_on_free_port(data)
    else:
        server = create_server(data, options.port)
    url = f"http://localhost:{server.server_address[1]}"
    print("Graph available at:", url, flush=True)
    print("Press Ctrl+C to stop", flush=True)
    if options.open:
        open_browser(url)
    with server:
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def main(args=None):
    options = parse_args(args)
    sys.setrecursionlimit(10_000)
    print("Extracting:", options.path, file=sys.stderr)
    try:
        # Imports are also looked up from the folder the command is run in
        data = extract(options.path, Path.cwd(), options.depth, options.stdlib)
    except (SyntaxError, ValueError, OSError) as error:
        sys.exit(f"Error: could not analyse {options.path}: {error}")

    if options.export:
        exporter = EXPORTERS[options.export.suffix.lower()]
        try:
            options.export.write_text(exporter(data), encoding="utf-8")
        except OSError as error:
            sys.exit(f"Error: could not save {options.export}: {error}")
        print("Saved to:", options.export)
        return

    try:
        serve(data, options)
    except OSError as error:
        sys.exit(f"Error: could not start the server: {error}")


if __name__ == "__main__":
    main()
