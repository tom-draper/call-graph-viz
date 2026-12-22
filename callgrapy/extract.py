"""Extract a function call graph from a Python file or folder using the ast module.

Files are only parsed, never imported or executed.
"""

import argparse
import ast
import builtins
import json
import os
import re
import sys
import warnings
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

BUILTIN_TYPES = {n for n in dir(builtins) if isinstance(getattr(builtins, n), type)}
# Checked in order when guessing which type an unknown object's method is from
GUESSED_TYPES = (list, dict, str, set)
# Return types of builtin functions, so that chained calls can be followed
BUILTIN_RETURNS = {
    "sorted": "list",
    "dir": "list",
    **dict.fromkeys(("input", "repr", "format", "chr", "hex", "oct", "bin"), "str"),
    **dict.fromkeys(("str.split", "str.rsplit", "str.splitlines"), "list"),
    **{
        f"str.{method}": "str"
        for method in (
            "capitalize casefold center expandtabs format format_map join ljust lower "
            "lstrip removeprefix removesuffix replace rjust rstrip strip swapcase "
            "title translate upper zfill"
        ).split()
    },
}
# Base classes that provide no methods worth attributing a call to
MARKER_BASES = {"object", "abc.ABC", "typing.Protocol", "typing.Generic"}
# Decorators that don't affect how a function gets called
PLAIN_DECORATORS = {"staticmethod", "classmethod", "property", "override"}
# Names that frameworks look for, so nothing in the code calls them
FRAMEWORK_FUNCTIONS = re.compile(
    r"test.*|pytest_\w+|(setup|teardown)_(module|function)|lambda_handler"
)
FRAMEWORK_METHODS = re.compile(
    r"test.*|(setup|teardown)_(class|method)"
    # Falcon resources, then Django, Falcon and Scrapy middleware
    r"|on_(get|post|put|patch|delete|head|options|websocket)(_\w+)?"
    r"|process_(request|response|resource|view|exception|template_response"
    r"|startup|shutdown|item|spider_input|spider_output|spider_exception)(_async)?"
)
# How many imports to follow from the files being analysed
DEFAULT_DEPTH = 3
IGNORED_FOLDERS = {"__pycache__", "node_modules", "site-packages"}
WRAPPER_ANNOTATIONS = {
    f"typing.{n}" for n in ("Optional", "Union", "Annotated", "ClassVar", "Final")
}


# Values an expression can resolve to. An unknown value is represented by None.


@dataclass(frozen=True)
class External:
    """Anything defined outside of the analysed files, or an instance of it."""

    path: str
    stdlib: bool

    def is_class(self):
        name = self.path.rsplit(".", 1)[-1]
        return self.path in BUILTIN_TYPES or name.lstrip("_")[:1].isupper()


@dataclass(frozen=True)
class Function:
    scope: "Scope"


@dataclass(frozen=True)
class Class:
    scope: "Scope"


@dataclass(frozen=True)
class Instance:
    cls: Class


@dataclass(frozen=True)
class ModuleRef:
    module: "Module"


@dataclass(eq=False)
class Binding:
    """One of the places where a name is given a value."""

    line: int
    kind: str  # value, expr, annotation, import or unknown
    data: object = None
    scope: "Scope" = None


@dataclass(eq=False)
class Scope:
    kind: str  # module, class, function or inline (lambdas and comprehensions)
    module: "Module"
    parent: "Scope" = None
    node: ast.AST = None
    qualname: str = ""
    self_name: str = None
    names: dict = field(default_factory=dict)
    attributes: dict = field(default_factory=dict)  # Set on self, classes only
    globals: set = field(default_factory=set)
    nonlocals: set = field(default_factory=set)

    def bind(self, name, binding):
        scope = self
        if name in self.globals:
            scope = self.module.scope
        elif name in self.nonlocals:
            scope = self.parent
            while scope.parent and (scope.kind != "function" or name not in scope.names):
                scope = scope.parent
        scope.names.setdefault(name, []).append(binding)


@dataclass(eq=False)
class Module:
    name: str
    file: str = ""
    is_package: bool = False
    scope: Scope = None
    star_imports: list = field(default_factory=list)
    definitions: list = field(default_factory=list)  # Function and class scopes
    calls: list = field(default_factory=list)  # (scope, ast.Call)
    mentions: list = field(default_factory=list)  # (scope, name)


class Project:
    """Finds local modules relative to a root directory."""

    def __init__(self, path, root):
        self.path = path = path.resolve()
        self.is_folder = path.is_dir()
        folder = path if self.is_folder else path.parent
        root = root.resolve()
        if not path.is_relative_to(root):
            root = folder
        # Modules inside a package need to be named relative to its parent
        while (root / "__init__.py").is_file() and root != root.parent:
            root = root.parent
        self.root = root
        self.folder = self.module_name(folder)
        self.found = {}

    def module_name(self, path):
        parts = path.relative_to(self.root).parts
        if path.suffix == ".py":
            parts = (*parts[:-1], path.stem)
        if parts and parts[-1] == "__init__":
            parts = parts[:-1]
        return ".".join(parts)

    def find(self, name):
        if name not in self.found:
            base = self.root.joinpath(*name.split("."))
            options = (base.with_name(base.name + ".py"), base / "__init__.py")
            self.found[name] = next((p for p in options if p.is_file()), None)
        return self.found[name]

    def is_package(self, name):
        found = self.find(name) if name else None
        return found is not None and found.name == "__init__.py"

    def source_files(self):
        """Return the files to analyse, before following any imports."""
        if not self.is_folder:
            return [self.path]
        files = []
        for directory, folders, names in os.walk(self.path):
            directory = Path(directory)
            folders[:] = sorted(
                f for f in folders if not self.is_ignored(directory / f)
            )
            files += [directory / n for n in sorted(names) if n.endswith(".py")]
        return files

    def is_ignored(self, folder):
        """Whether a folder holds dependencies or generated files."""
        if folder.name.startswith(".") or folder.name in IGNORED_FOLDERS:
            return True
        if folder.name in ("build", "dist"):
            return not (folder / "__init__.py").is_file()
        return (folder / "pyvenv.cfg").is_file()

    def search_prefixes(self, module):
        """Return the packages that absolute imports may be relative to."""
        own = module.name.split(".")
        if not module.is_package:
            own.pop()
        while own and self.is_package(".".join(own)):
            own.pop()
        own = ".".join(own)
        if self.is_folder:
            return dict.fromkeys((own, self.folder, dotted(self.folder, "src"), ""))
        # A script's own directory comes first on sys.path
        return dict.fromkeys((self.folder, own, ""))

    def project_prefixes(self, module):
        """Return the packages that imports may be relative to when the module is
        part of a project nested inside the root directory, nearest first."""
        folders = module.name.split(".")[:-1]
        for length in range(len(folders), 0, -1):
            folder = ".".join(folders[:length])
            if not self.is_package(folder):
                yield folder
                yield dotted(folder, "src")

    def absolute(self, module, name, level, members=()):
        """Return the name of an imported module relative to the root directory,
        and whether it belongs to the standard library."""
        if level:
            package = module.name.split(".")
            drop = level - 1 if module.is_package else level
            package = package[: max(len(package) - drop, 0)]
            return dotted(*package, name), False
        top = name.split(".")[0]
        stdlib = top in sys.stdlib_module_names
        prefixes = self.search_prefixes(module)
        for prefix in prefixes:
            # A module inside a package doesn't replace one in the standard library
            if self.find(dotted(prefix, top)):
                if not (stdlib and self.is_package(prefix)):
                    return dotted(prefix, name), False
        if not stdlib:
            nested = list(self.project_prefixes(module))
            for prefix in nested:
                if self.find(dotted(prefix, top)):
                    return dotted(prefix, name), False
            for prefix in dict.fromkeys((*nested, *prefixes)):
                # Packages don't need an __init__.py, but a folder that only shares
                # its name with an installed package isn't what was imported
                local = dotted(prefix, name)
                if any(map(self.find, (local, *(f"{local}.{m}" for m in members)))):
                    return local, False
        return name, stdlib


def dotted(*parts):
    return ".".join(filter(None, parts))


class Collector(ast.NodeVisitor):
    """Records the scopes, name bindings and calls of a module."""

    def __init__(self, module, tree, project):
        self.module = module
        self.project = project
        self.scope = module.scope = Scope("module", module, node=tree)
        self.generic_visit(tree)

    def visit_all(self, nodes):
        for node in nodes:
            if node is not None:
                self.visit(node)

    def visit_in(self, scope, nodes):
        outer, self.scope = self.scope, scope
        self.visit_all(nodes)
        self.scope = outer

    def child(self, kind, node, qualname=None):
        if qualname is None:
            qualname = self.scope.qualname
        return Scope(kind, self.module, self.scope, node, qualname)

    def define(self, kind, node):
        prefix = self.scope.qualname
        qualname = f"{prefix}.{node.name}" if prefix else node.name
        scope = self.child(kind, node, qualname)
        self.module.definitions.append(scope)
        return scope

    # Definitions

    def visit_FunctionDef(self, node):
        scope = self.define("function", node)
        decorators = {
            d.attr if isinstance(d, ast.Attribute) else getattr(d, "id", None)
            for d in node.decorator_list
        }
        # A property setter shares its name with the getter, which is what is
        # wanted when the name is looked up
        if not decorators & {"setter", "deleter"}:
            self.scope.bind(node.name, Binding(node.lineno, "value", Function(scope)))

        self.visit_all(node.decorator_list)
        self.visit_arguments_outer(node.args)
        self.visit_all([node.returns])

        params = self.bind_params(scope, node.args)
        if self.scope.kind == "class" and params and "staticmethod" not in decorators:
            owner = Class(self.scope)
            implicit_class = node.name in ("__new__", "__init_subclass__")
            if "classmethod" not in decorators and not implicit_class:
                owner = Instance(owner)
            scope.self_name = params[0]
            scope.names[params[0]] = [Binding(node.lineno, "value", owner)]
        self.visit_in(scope, node.body)

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_arguments_outer(self, args):
        """Defaults and annotations are evaluated outside of the function."""
        self.visit_all(args.defaults + args.kw_defaults)
        for arg in self.all_args(args):
            self.visit_all([arg.annotation])

    def all_args(self, args):
        every = args.posonlyargs + args.args + args.kwonlyargs
        return every + [a for a in (args.vararg, args.kwarg) if a]

    def bind_params(self, scope, args):
        for arg in self.all_args(args):
            if arg is args.vararg or arg is args.kwarg:
                builtin = External("tuple" if arg is args.vararg else "dict", True)
                binding = Binding(arg.lineno, "value", builtin)
            elif arg.annotation:
                binding = Binding(arg.lineno, "annotation", arg.annotation, self.scope)
            else:
                binding = Binding(arg.lineno, "unknown")
            scope.names[arg.arg] = [binding]
        return [a.arg for a in args.posonlyargs + args.args]

    def visit_Lambda(self, node):
        self.visit_arguments_outer(node.args)
        scope = self.child("inline", node)
        self.bind_params(scope, node.args)
        self.visit_in(scope, [node.body])

    def visit_ClassDef(self, node):
        scope = self.define("class", node)
        self.scope.bind(node.name, Binding(node.lineno, "value", Class(scope)))
        self.visit_all(node.decorator_list + node.bases + node.keywords)
        self.visit_in(scope, node.body)

    def visit_comprehension_scope(self, node):
        # The first iterable is evaluated in the enclosing scope
        first = node.generators[0]
        self.visit(first.iter)
        scope = self.child("inline", node)
        outer, self.scope = self.scope, scope
        for generator in node.generators:
            self.bind_target(generator.target)
            if generator is not first:
                self.visit(generator.iter)
            self.visit_all(generator.ifs)
        for name in ("elt", "key", "value"):
            self.visit_all([getattr(node, name, None)])
        self.scope = outer

    visit_ListComp = visit_SetComp = visit_DictComp = visit_comprehension_scope
    visit_GeneratorExp = visit_comprehension_scope

    # Bindings

    def bind_target(self, target, value=None, kind="expr", scope=None):
        scope = scope or self.scope
        if isinstance(target, (ast.Tuple, ast.List)):
            values = [None] * len(target.elts)
            starred = any(isinstance(e, ast.Starred) for e in target.elts)
            if isinstance(value, (ast.Tuple, ast.List)) and not starred:
                if len(value.elts) == len(target.elts):
                    values = value.elts
            for element, element_value in zip(target.elts, values):
                self.bind_target(element, element_value, kind, scope)
            return
        if isinstance(target, ast.Starred):
            return self.bind_target(target.value, None, kind, scope)

        binding = Binding(
            target.lineno, kind if value is not None else "unknown", value, self.scope
        )
        if isinstance(target, ast.Name):
            scope.bind(target.id, binding)
        elif isinstance(target, ast.Attribute) and isinstance(target.value, ast.Name):
            owner = self.scope
            while owner and target.value.id not in owner.names:
                owner = owner.parent
            if owner and owner.self_name == target.value.id:
                owner.parent.attributes.setdefault(target.attr, []).append(binding)

    def visit_Assign(self, node):
        for target in node.targets:
            self.bind_target(target, node.value)
        self.generic_visit(node)

    def visit_AnnAssign(self, node):
        self.bind_target(node.target, node.annotation, "annotation")
        self.generic_visit(node)

    def visit_NamedExpr(self, node):
        scope = self.scope
        while scope.kind == "inline" and not isinstance(scope.node, ast.Lambda):
            scope = scope.parent
        self.bind_target(node.target, node.value, scope=scope)
        self.generic_visit(node)

    def visit_For(self, node):
        self.bind_target(node.target)
        self.generic_visit(node)

    visit_AsyncFor = visit_For

    def visit_withitem(self, node):
        if node.optional_vars:
            self.bind_target(node.optional_vars, node.context_expr)
        self.generic_visit(node)

    def visit_ExceptHandler(self, node):
        if node.name:
            self.scope.bind(
                node.name, Binding(node.lineno, "annotation", node.type, self.scope)
            )
        self.generic_visit(node)

    def visit_match_capture(self, node):
        name = node.rest if isinstance(node, ast.MatchMapping) else node.name
        if name:
            self.scope.bind(name, Binding(node.lineno, "unknown"))
        self.generic_visit(node)

    visit_MatchAs = visit_MatchStar = visit_MatchMapping = visit_match_capture

    def visit_Global(self, node):
        self.scope.globals.update(node.names)

    def visit_Nonlocal(self, node):
        self.scope.nonlocals.update(node.names)

    def visit_Import(self, node):
        for alias in node.names:
            name, stdlib = self.project.absolute(self.module, alias.name, 0)
            bound = alias.asname
            if not bound:
                # "import a.b" binds "a"
                bound, *rest = alias.name.split(".")
                name = name[: len(name) - len(".".join(["", *rest]))] if rest else name
            self.scope.bind(
                bound, Binding(node.lineno, "import", (name, None, stdlib))
            )

    def visit_ImportFrom(self, node):
        members = [alias.name for alias in node.names]
        name, stdlib = self.project.absolute(
            self.module, node.module, node.level, members
        )
        for alias in node.names:
            if alias.name == "*":
                self.module.star_imports.append(name)
                continue
            self.scope.bind(
                alias.asname or alias.name,
                Binding(node.lineno, "import", (name, alias.name, stdlib)),
            )

    # Uses

    def visit_Name(self, node):
        if isinstance(node.ctx, ast.Load):
            self.module.mentions.append((self.scope, node.id))

    def visit_Attribute(self, node):
        if isinstance(node.ctx, ast.Load):
            self.module.mentions.append((self.scope, node.attr))
        self.generic_visit(node)

    def visit_Constant(self, node):
        # Functions can be looked up by name, such as with getattr or __all__
        if isinstance(node.value, str) and node.value.isidentifier():
            self.module.mentions.append((self.scope, node.value))

    def visit_Call(self, node):
        self.module.calls.append((self.scope, node))
        self.generic_visit(node)


class Resolver:
    """Works out what is being called, given every analysed module."""

    def __init__(self, modules):
        self.modules = modules
        self.resolved = {}
        definitions = [d for m in modules.values() for d in m.definitions]

        # Prefix names with their module when several modules define them
        owners = {}
        for scope in definitions:
            top = scope.qualname.split(".")[0]
            owners.setdefault(top, set()).add(scope.module.name)
        self.shared = {top for top, names in owners.items() if len(names) > 1}

        self.defined = {self.name(scope) for scope in definitions}
        self.methods = {
            d.node.name
            for d in definitions
            if d.kind == "function" and d.parent.kind == "class"
        }

    def name(self, scope):
        if scope.qualname.split(".")[0] in self.shared:
            return f"{scope.module.name}.{scope.qualname}"
        return scope.qualname

    # Names

    def lookup(self, name, scope, line):
        start = scope
        while scope:
            # Class variables are not visible from within its methods
            if name in scope.names and (scope is start or scope.kind != "class"):
                before = line if scope is start else None
                return self.pick(scope.names[name], before)
            scope = scope.parent
        for imported in start.module.star_imports:
            module = self.modules.get(imported)
            if module and module is not start.module and name in module.scope.names:
                return self.pick(module.scope.names[name])
        if hasattr(builtins, name):
            return External(name, True)
        return None

    def pick(self, bindings, line=None):
        """Use the latest binding with a known value, preferring those that come
        before the line that the name is used on."""
        ordered = bindings[::-1]
        if line is not None:
            ordered.sort(key=lambda binding: binding.line > line)
        for binding in ordered:
            value = self.resolve_binding(binding)
            if value:
                return value
        return None

    def resolve_binding(self, binding):
        if binding not in self.resolved:
            self.resolved[binding] = None  # Guards against circular bindings
            self.resolved[binding] = self.evaluate_binding(binding)
        return self.resolved[binding]

    def evaluate_binding(self, binding):
        if binding.kind == "value":
            return binding.data
        if binding.kind == "expr":
            return self.resolve(binding.data, binding.scope)
        if binding.kind == "annotation":
            return self.resolve_annotation(binding.data, binding.scope)
        if binding.kind == "import":
            module, attribute, stdlib = binding.data
            value = self.external(module, stdlib)
            return self.attribute(value, attribute) if attribute else value
        return None

    def external(self, path, stdlib):
        if path in self.modules:
            return ModuleRef(self.modules[path])
        return External(path, stdlib)

    # Expressions

    def resolve(self, node, scope):
        """Return the value of an expression, or None when unknown."""
        match node:
            case ast.Name():
                return self.lookup(node.id, scope, node.lineno)
            case ast.Attribute():
                return self.attribute(self.resolve(node.value, scope), node.attr)
            case ast.Call():
                return self.result(node, scope)
            case ast.Constant(value=value):
                if value is None or value is ...:
                    return None
                return External(type(value).__name__, True)
            case ast.JoinedStr():
                return External("str", True)
            case ast.List() | ast.ListComp():
                return External("list", True)
            case ast.Dict() | ast.DictComp():
                return External("dict", True)
            case ast.Set() | ast.SetComp():
                return External("set", True)
            case ast.Tuple():
                return External("tuple", True)
            case ast.Await() | ast.NamedExpr():
                return self.resolve(node.value, scope)
            case ast.BoolOp():
                return self.first(node.values, scope)
            case ast.IfExp():
                return self.first([node.body, node.orelse], scope)
            case ast.BinOp():
                left = self.resolve(node.left, scope)
                return left if isinstance(left, External) else None
            case ast.Subscript():
                value = self.resolve(node.value, scope)
                is_slice = isinstance(node.slice, ast.Slice)
                if value == External("str", True) or (
                    is_slice and value == External("list", True)
                ):
                    return value
        return None

    def first(self, nodes, scope):
        return next(filter(None, (self.resolve(n, scope) for n in nodes)), None)

    def attribute(self, value, name):
        match value:
            case ModuleRef(module):
                if name in module.scope.names:
                    return self.pick(module.scope.names[name])
                return self.external(f"{module.name}.{name}".lstrip("."), False)
            case External(path, stdlib):
                # What a library function returns may be one of our own objects
                if stdlib and path.endswith("()") and name in self.methods:
                    return None
                return self.external(f"{path}.{name}" if path else name, stdlib)
            case Instance(cls) if name == "__class__":
                return cls
            case Class(scope) | Instance(Class(scope)):
                member = self.member(scope, name)
                if isinstance(member, Function) and isinstance(value, Instance):
                    if self.is_property(member):
                        return self.returned(member)
                return member
        return None

    def member(self, scope, name, seen=(), inherited_only=False):
        """Find a class member, following the base classes."""
        if scope in seen:
            return None
        if not inherited_only:
            for members in (scope.names, scope.attributes):
                if name in members:
                    return self.pick(members[name])
        externals = []
        for node in scope.node.bases:
            base = self.resolve_annotation(node, scope.parent)
            if isinstance(base, Instance):
                value = self.member(base.cls.scope, name, (*seen, scope))
                if value:
                    return value
            elif isinstance(base, External) and base.path not in MARKER_BASES:
                externals.append(base)
            elif base is None:
                externals.append(External("", False))
        # Only the first external base is certain enough to use
        if externals and externals[0].stdlib:
            return External(f"{externals[0].path}.{name}", True)
        return None

    def is_property(self, function):
        names = {
            d.attr if isinstance(d, ast.Attribute) else getattr(d, "id", "")
            for d in function.scope.node.decorator_list
        }
        return any(name.endswith("property") for name in names)

    def returned(self, function):
        node = function.scope.node
        if node.returns is None:
            return None
        return self.resolve_annotation(node.returns, function.scope.parent)

    def result(self, node, scope):
        """Return the value that a call evaluates to."""
        if self.is_super(node, scope):
            return None
        called = self.resolve_called(node, scope)
        match called:
            case Class():
                return Instance(called)
            case Function():
                return self.returned(called)
            case External(path, stdlib):
                if called.is_class():
                    return called
                if stdlib and path in BUILTIN_RETURNS:
                    return External(BUILTIN_RETURNS[path], True)
                if stdlib and (hasattr(builtins, path.split(".")[0])):
                    return None
                return External(f"{path}()", stdlib)
        return None

    def resolve_annotation(self, node, scope):
        """Return an instance of the annotated type."""
        match node:
            case ast.Constant(value=str(text)):
                try:
                    parsed = ast.parse(text.strip(), mode="eval").body
                except SyntaxError:
                    return None
                ast.increment_lineno(parsed, node.lineno - 1)
                return self.resolve_annotation(parsed, scope)
            case ast.Subscript():
                value = self.resolve_annotation(node.value, scope)
                if isinstance(value, External) and value.path in WRAPPER_ANNOTATIONS:
                    inner = node.slice
                    options = inner.elts if isinstance(inner, ast.Tuple) else [inner]
                    found = (self.resolve_annotation(o, scope) for o in options)
                    return next(filter(None, found), None)
                return value
            case ast.BinOp(op=ast.BitOr()):
                return self.resolve_annotation(
                    node.left, scope
                ) or self.resolve_annotation(node.right, scope)
            case ast.Name() | ast.Attribute():
                value = self.resolve(node, scope)
                if isinstance(value, Class):
                    return Instance(value)
                if isinstance(value, External) and value.path != "typing.Any":
                    return value
        return None

    def has_external_base(self, scope, seen=()):
        """Whether a class inherits from anything outside of the analysed files."""
        for node in scope.node.bases:
            base = self.resolve_annotation(node, scope.parent)
            if isinstance(base, Instance):
                parent = base.cls.scope
                if parent not in seen:
                    if self.has_external_base(parent, (*seen, scope)):
                        return True
            elif not (isinstance(base, External) and base.path in MARKER_BASES):
                return True
        return False

    # Calls

    def is_super(self, node, scope):
        return (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "super"
            and self.lookup("super", scope, node.lineno) == External("super", True)
        )

    def enclosing_class(self, scope):
        while scope and scope.kind != "class":
            scope = scope.parent
        return scope

    def resolve_called(self, node, scope):
        """Return the function or class being called, or None when unknown."""
        func = node.func
        if not isinstance(func, ast.Attribute):
            return self.resolve(func, scope)
        if self.is_super(func.value, scope):
            cls = self.enclosing_class(scope)
            if not cls:
                return None
            member = self.member(cls, func.attr, inherited_only=True)
            if not member and hasattr(object, func.attr):
                known = [self.resolve_annotation(b, cls.parent) for b in cls.node.bases]
                if all(isinstance(b, Instance) for b in known):
                    return External(f"object.{func.attr}", True)
            return member
        value = self.resolve(func.value, scope)
        if value is None and func.attr not in self.methods:
            # The type of the object is unknown, but the method looks builtin
            for guess in GUESSED_TYPES:
                if hasattr(guess, func.attr):
                    return External(f"{guess.__name__}.{func.attr}", True)
        return self.attribute(value, func.attr)

    def describe(self, node, scope):
        """Return the name of the called function, and whether it is part of the
        standard library."""
        called = self.resolve_called(node, scope)
        match called:
            case Function(target) | Class(target):
                return self.name(target), False
            case Instance(Class(target)):
                method = self.member(target, "__call__")
                if isinstance(method, Function):
                    return self.name(method.scope), False
                return f"{self.name(target)}.__call__", False
            case External(path, stdlib):
                return (f"builtins.{path}" if path in self.defined else path), stdlib
        text = self.text(node.func, scope)
        if text in self.defined:
            # A variable that happens to share the name of a function
            text = f"{scope.qualname or scope.module.name}.{text}"
        return text, False

    def text(self, node, scope):
        """Describe an expression that could not be resolved."""
        match self.resolve(node, scope):
            case Class(target) | Instance(Class(target)):
                return self.name(target)
            case External(path, _):
                return path
        match node:
            case ast.Name():
                return node.id
            case ast.Attribute():
                return f"{self.text(node.value, scope)}.{node.attr}"
            case ast.Call():
                if self.is_super(node, scope):
                    cls = self.enclosing_class(scope)
                    return f"{self.name(cls)}.super()" if cls else "super()"
                return f"{self.text(node.func, scope)}()"
            case ast.Subscript():
                return f"{self.text(node.value, scope)}[]"
            case ast.Await():
                return self.text(node.value, scope)
        return "<expression>"


def load_module(project, name, path):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")  # Such as invalid escape sequences
        tree = ast.parse(path.read_bytes(), filename=str(path))
    file = path.relative_to(project.root).as_posix()
    module = Module(name, file, is_package=path.name == "__init__.py")
    Collector(module, tree, project)
    return module, tree


def imported_names(project, module, tree):
    """Yield the name of each module that may be imported by a file."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield project.absolute(module, alias.name, 0)[0]
        elif isinstance(node, ast.ImportFrom):
            members = [alias.name for alias in node.names]
            name, _ = project.absolute(module, node.module, node.level, members)
            if name:
                yield name
            for alias in node.names:
                yield f"{name}.{alias.name}".lstrip(".")


def load_modules(path, root, depth):
    """Parse the given file or folder, then the local modules it imports, those
    that they import, and so on until reaching the depth."""
    project = Project(path, root)
    modules = {}
    failed = set()

    def load(name, file):
        try:
            modules[name], tree = load_module(project, name, file)
            return [(modules[name], tree)]
        except (SyntaxError, ValueError, OSError) as error:
            if file == project.path:
                raise
            failed.add(name)
            print(f"Skipping {file}: {error}", file=sys.stderr)
            return []

    def imports(loaded):
        for module, tree in loaded:
            for name in imported_names(project, module, tree):
                if name in modules or name in failed or name.endswith("*"):
                    continue
                file = project.find(name)
                if file:
                    yield name, file

    loaded = []
    for file in project.source_files():
        loaded += load(project.module_name(file), file)
    if not modules:
        raise ValueError("no Python files found")
    for _ in range(depth):
        loaded = [entry for name, file in imports(loaded) for entry in load(name, file)]
    remaining = {name for name, _ in imports(loaded)} if depth else ()
    if remaining:
        print(
            f"Reached import depth {depth}, {len(remaining)} more imported files "
            "were not included",
            file=sys.stderr,
        )
    return modules


def describe_definitions(modules, resolver):
    """Return where each function and class is defined."""
    details = {}
    for module in modules.values():
        for scope in module.definitions:
            owner = resolver.enclosing_class(scope)
            details.setdefault(
                resolver.name(scope),
                {
                    "kind": scope.kind,
                    "class": resolver.name(owner) if owner else None,
                    "file": module.file,
                    "line": scope.node.lineno,
                },
            )
    return details


def find_uncalled(modules, resolver, calls):
    """Return the functions that nothing appears to use. This is only a hint, so
    leaves out any that could plausibly be used by something out of sight."""
    called = {
        name
        for caller, called_functions in calls.items()
        for name in called_functions
        if name != caller
    }
    mentions = {}
    for module in modules.values():
        for scope, name in module.mentions:
            mentions.setdefault(name, []).append(scope)

    def is_within(scope, outer):
        while scope and scope is not outer:
            scope = scope.parent
        return scope is outer

    uncalled = []
    for module in modules.values():
        for scope in module.definitions:
            if scope.kind != "function" or resolver.name(scope) in called:
                continue
            name = scope.node.name
            is_special = name.startswith("__") and name.endswith("__")
            is_method = scope.parent.kind == "class"
            expected = FRAMEWORK_METHODS if is_method else FRAMEWORK_FUNCTIONS
            if is_special or expected.fullmatch(name):
                continue
            # Decorators often register a function to be called elsewhere
            decorators = {getattr(d, "id", None) for d in scope.node.decorator_list}
            if decorators - PLAIN_DECORATORS:
                continue
            if any(not is_within(user, scope) for user in mentions.get(name, ())):
                continue
            if is_method and resolver.has_external_base(scope.parent):
                continue
            uncalled.append(resolver.name(scope))
    return list(dict.fromkeys(uncalled))


def extract(path, root=None, depth=DEFAULT_DEPTH, include_stdlib=False):
    path = Path(path)
    modules = load_modules(path, Path(root or path.parent), depth)
    resolver = Resolver(modules)

    calls = {}
    for module in modules.values():
        for scope in module.definitions:
            if scope.kind == "function":
                calls.setdefault(resolver.name(scope), [])
        for scope, node in module.calls:
            called, stdlib = resolver.describe(node, scope)
            if include_stdlib or not stdlib:
                # Calls made outside of any function or class belong to ""
                caller = resolver.name(scope) if scope.qualname else ""
                calls.setdefault(caller, []).append(called)

    # Number of calls each function is involved in, for the size of its node
    func_counts = Counter(dict.fromkeys(calls, 0))
    # Number of calls between each pair of functions, for the edge thickness
    call_counts = Counter()
    for caller, called_functions in calls.items():
        func_counts[caller] += len(called_functions)
        func_counts.update(called_functions)
        call_counts.update(f"{caller}->{called}" for called in called_functions)

    return {
        "funcCalls": calls,
        "funcCounts": func_counts,
        "callCounts": call_counts,
        "definitions": describe_definitions(modules, resolver),
        "uncalled": find_uncalled(modules, resolver, calls),
    }


def main():
    if sys.version_info < (3, 10):
        sys.exit("Error: Python 3.10 or newer is required")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, help="Python file or folder to analyse")
    parser.add_argument("--root", type=Path, help="directory to find imports in")
    parser.add_argument("--output", type=Path, help="defaults to stdout")
    parser.add_argument(
        "--depth",
        type=int,
        default=DEFAULT_DEPTH,
        help="levels of imports to follow, 0 for none (default: %(default)s)",
    )
    parser.add_argument("--stdlib", action="store_true")
    args = parser.parse_args()

    sys.setrecursionlimit(10_000)
    try:
        data = extract(args.path, args.root, args.depth, args.stdlib)
    except (SyntaxError, ValueError, OSError) as error:
        sys.exit(f"Error: could not analyse {args.path}: {error}")

    text = json.dumps(data, indent=4)
    if args.output:
        args.output.write_text(text + "\n", encoding="utf-8")
    else:
        print(text)


if __name__ == "__main__":
    main()
