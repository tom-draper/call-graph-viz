import contextlib
import io
import tempfile
import textwrap
import unittest
from pathlib import Path

from callgrapy.extract import extract


class ExtractTest(unittest.TestCase):
    def graph(self, source, files=None, entry="main.py", newline="\n", path=None, **options):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, text in {entry: source, **(files or {})}.items():
                file = root / name
                file.parent.mkdir(parents=True, exist_ok=True)
                text = textwrap.dedent(text).replace("\n", newline)
                file.write_bytes(text.encode())
            return extract(root / (path or entry), root, **options)

    def calls(self, *args, **options):
        return self.graph(*args, **options)["funcCalls"]

    def test_line_endings(self):
        source = "def a():\n    b()\n\ndef b(): pass\n"
        for newline in ("\n", "\r\n", "\r"):
            with self.subTest(newline=newline):
                calls = self.calls(source, newline=newline)
                self.assertEqual(calls, {"a": ["b"], "b": []})

    def test_scope_ends_with_function(self):
        calls = self.calls("""
            def outer():
                def inner():
                    helper()
                inner()

            def helper(): pass

            outer()
        """)
        self.assertEqual(calls["outer"], ["outer.inner"])
        self.assertEqual(calls["outer.inner"], ["helper"])
        self.assertEqual(calls["helper"], [])
        self.assertEqual(calls[""], ["outer"])

    def test_digits_one_liners_and_hash_in_string(self):
        calls = self.calls("""
            class Bar2:
                def step2(self):
                    x = "a # b"; done()
            def done(): return Bar2().step2()
        """)
        self.assertEqual(calls["Bar2.step2"], ["done"])
        self.assertCountEqual(calls["done"], ["Bar2", "Bar2.step2"])

    def test_calls_in_strings_and_comments_are_ignored(self):
        self.assertEqual(self.calls('"""foo()"""\n# bar()\n'), {})

    def test_multiline_and_async_definitions(self):
        calls = self.calls("""
            async def a(
                x=default(),
            ):
                await b(
                    x)
            async def b(x): pass
            def default(): pass
        """)
        self.assertEqual(calls["a"], ["b"])
        self.assertEqual(calls[""], ["default"])

    def test_self_and_inheritance(self):
        calls = self.calls("""
            class Base:
                def shared(self): pass
                def over(self): pass
            class Child(Base):
                def over(self):
                    super().over()
                    self.shared()
                    self.missing()
                @classmethod
                def make(cls):
                    return cls()
            def myself_go(myself):
                myself.go()
        """)
        self.assertEqual(
            calls["Child.over"], ["Base.over", "Base.shared", "Child.missing"]
        )
        self.assertEqual(calls["Child.make"], ["Child"])
        self.assertEqual(calls["myself_go"], ["myself.go"])

    def test_instance_types(self):
        calls = self.calls("""
            from typing import Optional
            class Foo:
                def go(self) -> "Foo": pass
                @property
                def twin(self) -> "Foo": pass
            class Holder:
                def __init__(self, foo: Foo):
                    self.foo = foo
                def run(self):
                    self.foo.go()
            def variable():
                foo = None
                foo = Foo()
                foo.go().go()
            def annotated(a: Foo, b: Optional[Foo], c: "Foo | None"):
                a.go(); b.go(); c.twin.go()
            def reassigned(x):
                x = Foo()
                x.go()
                x = Holder(x)
                x.run()
        """)
        self.assertEqual(calls["Holder.run"], ["Foo.go"])
        self.assertEqual(calls["variable"], ["Foo", "Foo.go", "Foo.go"])
        self.assertEqual(calls["annotated"], ["Foo.go"] * 3)
        self.assertEqual(calls["reassigned"], ["Foo", "Foo.go", "Holder", "Holder.run"])

    def test_parameter_shadowing_a_function(self):
        calls = self.calls("""
            def callback(): pass
            def run(callback): callback()
        """)
        self.assertEqual(calls["run"], ["run.callback"])

    def test_stdlib_is_excluded_by_default(self):
        source = """
            import json
            import numpy as np
            def f(items):
                print(len(str(1)))
                items.append(json.loads("1"))
                np.zeros(3)
        """
        self.assertEqual(self.calls(source)["f"], ["numpy.zeros"])
        self.assertCountEqual(
            self.calls(source, include_stdlib=True)["f"],
            ["print", "len", "str", "list.append", "json.loads", "numpy.zeros"],
        )

    def test_own_methods_named_like_builtins(self):
        calls = self.calls("""
            class Queue:
                def append(self, x): pass
            def f(unknown):
                Queue().append(1)
                [].append(1)
                unknown.append(1)
        """)
        self.assertEqual(calls["f"], ["Queue.append", "Queue", "unknown.append"])

    def test_imports(self):
        source = """
            import helper as h
            from pkg.tools import Tool
            from pkg import tools
            from star import *
            def f():
                h.assist()
                Tool().use()
                tools.make()
                shine()
        """
        files = {
            "helper.py": "def assist(): pass",
            "pkg/__init__.py": "",
            "pkg/tools.py": "class Tool:\n  def use(self): pass\ndef make(): Tool()",
            "star.py": "def shine(): pass",
        }
        calls = self.calls(source, files)
        self.assertCountEqual(
            calls["f"], ["assist", "Tool", "Tool.use", "make", "shine"]
        )
        self.assertEqual(calls["make"], ["Tool"])

        calls = self.calls(source, files, depth=0)
        self.assertEqual(list(calls), ["f"])
        self.assertIn("helper.assist", calls["f"])

    def test_relative_and_sibling_imports(self):
        files = {"pkg/a.py": "def f(): pass", "pkg/json.py": "def load(): pass"}
        source = """
            from .a import f
            import json
            def g():
                f()
                json.load()
        """
        calls = self.calls(source, files, entry="pkg/main.py")
        self.assertEqual(calls["g"], ["f", "load"])

    def test_project_inside_the_folder(self):
        for package in ({"app/src/app/__init__.py": ""}, {}):
            with self.subTest(package=package):
                calls = self.calls(
                    "def helper(): pass",
                    {
                        **package,
                        "app/tests/test_a.py": """
                            from app.core import helper
                            def test_a(): helper()
                        """,
                    },
                    entry="app/src/app/core.py",
                    path=".",
                )
                self.assertEqual(calls, {"helper": [], "test_a": ["helper"]})

    def test_folder_named_like_an_installed_package(self):
        calls = self.calls(
            """
            from flask import Flask
            import flask.views
            def create(): return Flask(flask.views.View())
            """,
            {"examples/flask/other.py": ""},
            entry="examples/flask/app.py",
            path=".",
        )
        self.assertCountEqual(calls["create"], ["flask.Flask", "flask.views.View"])

    def test_import_depth(self):
        files = {
            "a.py": "import b\ndef fa(): b.fb()",
            "b.py": "import c\nimport a\ndef fb(): c.fc()",
            "c.py": "def fc(): pass",
        }
        source = "import a\ndef f(): a.fa()"
        with contextlib.redirect_stderr(io.StringIO()) as stderr:
            for depth, expected in enumerate(("f", "f fa", "f fa fb", "f fa fb fc")):
                calls = self.calls(source, files, depth=depth)
                self.assertEqual(" ".join(calls), expected)
        self.assertEqual(stderr.getvalue().count("1 more imported files"), 2)

    def test_reexported_from_package(self):
        files = {
            "pkg/__init__.py": "from .tools import make",
            "pkg/tools.py": "import logging\ndef make(): logging.info(1)",
            "pkg/logging.py": "def info(x): pass",
        }
        calls = self.calls("from pkg import make\ndef f(): make()", files)
        self.assertEqual(calls, {"f": ["make"], "make": []})

    def test_folder(self):
        files = {
            "src/app/__init__.py": "",
            "src/app/core.py": "from .util import helper\ndef run(): helper()",
            "src/app/util.py": "import logging\ndef helper(): logging.info(1)",
            "src/app/logging.py": "",
            "src/namespace/tool.py": "def tool(): pass",
            "scripts/go.py": "import extra\ndef go(): extra.more()",
            "scripts/extra.py": "def more(): pass",
            ".venv/lib/hidden.py": "def hidden(): pass",
            "env/pyvenv.cfg": "",
            "env/hidden2.py": "def hidden2(): pass",
            "broken.py": "def (",
        }
        source = """
            from app.core import run
            from namespace.tool import tool
            def test_run():
                run()
                tool()
        """
        expected = {
            "test_run": ["run", "tool"],
            "run": ["helper"],
            "helper": [],
            "tool": [],
            "go": ["more"],
            "more": [],
        }
        with contextlib.redirect_stderr(io.StringIO()) as stderr:
            for folder in (".", "project"):
                nested = {f"{folder}/{name}": text for name, text in files.items()}
                calls = self.calls(
                    source, nested, entry=f"{folder}/tests/test_app.py", path=folder
                )
                self.assertEqual(calls, expected)
        self.assertIn("broken.py", stderr.getvalue())

    def test_folder_that_is_a_package(self):
        files = {"__init__.py": "from .a import f", "a.py": "def f(): pass"}
        calls = self.calls("from . import f\ndef g(): f()", files, path=".")
        self.assertEqual(calls, {"f": [], "g": ["f"]})

    def test_same_name_in_two_files(self):
        calls = self.calls(
            "import other\ndef f(): other.f()\ndef g(): pass",
            {"other.py": "def f(): h()\ndef h(): pass"},
        )
        self.assertEqual(
            calls, {"main.f": ["other.f"], "other.f": ["h"], "g": [], "h": []}
        )

    def test_broken_import_is_skipped(self):
        calls = self.calls("import bad\ndef f(): bad.g()", {"bad.py": "def ("})
        self.assertEqual(calls, {"f": ["bad.g"]})

    def test_circular_bindings(self):
        calls = self.calls("""
            a = b
            b = a
            class C(C): pass
            def f():
                a.go()
                C().go()
        """)
        self.assertEqual(calls["f"], ["a.go", "C.go", "C"])

    def test_counts(self):
        data = self.graph("def a():\n  b(); b()\ndef b(): pass\ndef c(): pass")
        self.assertEqual(data["funcCounts"], {"a": 2, "b": 2, "c": 0})
        self.assertEqual(data["callCounts"], {"a->b": 2})

    def test_definitions(self):
        data = self.graph(
            """
            import pkg.other
            class Foo:
                def go(self):
                    def inner(): pass
            def f(): pass
            """,
            {"pkg/other.py": "\ndef f(): pass"},
        )
        self.assertEqual(
            data["definitions"],
            {
                "Foo": {"kind": "class", "class": "Foo", "file": "main.py", "line": 3},
                "Foo.go": {
                    "kind": "function",
                    "class": "Foo",
                    "file": "main.py",
                    "line": 4,
                },
                "Foo.go.inner": {
                    "kind": "function",
                    "class": "Foo",
                    "file": "main.py",
                    "line": 5,
                },
                "main.f": {
                    "kind": "function",
                    "class": None,
                    "file": "main.py",
                    "line": 6,
                },
                "pkg.other.f": {
                    "kind": "function",
                    "class": None,
                    "file": "pkg/other.py",
                    "line": 2,
                },
            },
        )

    def test_uncalled(self):
        data = self.graph("""
            import ast
            class Visitor(ast.NodeVisitor):
                def visit_Name(self, node): pass
            class Plain:
                def __len__(self): return 1
                def unused_method(self): pass
                def dynamic(self): pass
                @property
                def size(self): return 1
            @app.route("/")
            def view(): pass
            def callback(): pass
            def called(): pass
            def unused(): pass
            def recursive(): recursive()
            def test_something(): pass
            register(callback)
            called()
            getattr(Plain(), "dynamic")()
            Plain().size
        """)
        self.assertEqual(
            data["uncalled"], ["Plain.unused_method", "unused", "recursive"]
        )

    def test_functions_called_by_frameworks_are_not_uncalled(self):
        data = self.graph("""
            def pytest_configure(config): pass
            def setup_module(): pass
            def on_get(): pass
            class Resource:
                def on_get(self, req, resp): pass
                def on_post_item(self, req, resp): pass
                def on_getting(self): pass
            class Middleware:
                def process_request(self, req, resp): pass
                def process_payment(self): pass
        """)
        self.assertEqual(
            data["uncalled"],
            ["on_get", "Resource.on_getting", "Middleware.process_payment"],
        )


if __name__ == "__main__":
    unittest.main()
