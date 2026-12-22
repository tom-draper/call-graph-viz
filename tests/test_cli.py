import contextlib
import io
import json
import re
import threading
import unittest
import urllib.request
from pathlib import Path

from call_graph_viz.cli import create_server_on_free_port, parse_args
from call_graph_viz.export import to_html, to_mermaid


class ParseArgsTest(unittest.TestCase):
    def test_defaults(self):
        options = parse_args(["--open"])
        self.assertEqual(options.path, Path("."))
        self.assertEqual(options.depth, 3)
        self.assertFalse(options.stdlib)
        self.assertTrue(options.open)
        self.assertIsNone(options.port)
        self.assertIsNone(options.export)

    def test_flags(self):
        args = ["app.py", "--depth", "0", "--stdlib", "--no-open", "--port", "9000"]
        options = parse_args([*args, "--export", "graph.MMD"])
        self.assertEqual(options.path, Path("app.py"))
        self.assertEqual(options.depth, 0)
        self.assertTrue(options.stdlib)
        self.assertFalse(options.open)
        self.assertEqual(options.port, 9000)
        self.assertEqual(options.export, Path("graph.MMD"))

    def test_invalid_arguments(self):
        for args in (
            ["--depth", "-1"],
            ["--port", "abc"],
            ["--export", "main.py"],
            ["--unknown"],
            ["a.py", "b.py"],
        ):
            with self.subTest(args=args), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    parse_args(args)


class ServerTest(unittest.TestCase):
    def test_busy_port_is_skipped_and_only_served_locally(self):
        data = {"funcCalls": {}}
        first = create_server_on_free_port(data, 18080)
        self.addCleanup(first.server_close)
        port = first.server_address[1]
        second = create_server_on_free_port(data, port)
        self.addCleanup(second.server_close)
        self.assertNotEqual(second.server_address[1], port)
        self.assertEqual(second.server_address[0], "127.0.0.1")

        thread = threading.Thread(target=second.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(second.shutdown)
        url = f"http://127.0.0.1:{second.server_address[1]}"
        with urllib.request.urlopen(f"{url}/data.json") as response:
            self.assertEqual(json.load(response), data)
        with urllib.request.urlopen(f"{url}/graph.js") as response:
            self.assertEqual(response.headers["Content-Type"], "text/javascript")


class ExportTest(unittest.TestCase):
    def test_html_includes_everything_it_needs(self):
        data = {"funcCalls": {"</script>\\1$&": ["$'"]}}
        html = to_html(data)
        self.assertNotRegex(html, r'<script src=|<link rel="stylesheet"')
        self.assertIn("new vis.Network", html)
        [text] = re.findall(r'<script id="data"[^>]*>(.*?)</script>', html)
        self.assertEqual(json.loads(text), data)

    def test_mermaid(self):
        data = {
            "funcCalls": {"a.f": ["a.g", "a.g", 'x["end"]', "a.C"], "a.g": []},
            "definitions": {
                "a.f": {"kind": "function", "class": None},
                "a.g": {"kind": "function", "class": None},
                "a.C": {"kind": "class", "class": "a.C"},
                "a.C.__init__": {"kind": "function", "class": "a.C"},
            },
        }
        data["funcCalls"]["a.C.__init__"] = []
        self.assertEqual(
            to_mermaid(data),
            "\n".join(
                [
                    "flowchart LR",
                    '  n0["f"]',
                    '  n1["g"]',
                    '  n2(["x[#34;end#34;]"])',
                    '  n3["C"]',
                    '  n4["C.__init__"]',
                    "  n0 -->|2| n1",
                    "  n0 --> n2",
                    "  n0 --> n3",
                    "  n3 -.-> n4",
                    "",
                ]
            ),
        )


if __name__ == "__main__":
    unittest.main()
