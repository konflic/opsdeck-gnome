# SPDX-License-Identifier: MIT
"""Read installed packages, tree edges or one package's links from local APT."""
import json
import sys
from urllib.parse import urlsplit

import apt_pkg


def dependencies(package):
    # APT resolves version constraints, virtual provides and multiarch.
    found = set()
    groups = package.current_ver.depends_list
    for relation in ("PreDepends", "Depends"):
        for alternatives in groups.get(relation, []):
            for dep in alternatives:
                for target in dep.all_targets():
                    other = target.parent_pkg
                    if other != package and other.current_ver and other.current_ver.id == target.id:
                        found.add(other.get_fullname(True))
    return sorted(found)


def repositories(cache):
    # libapt reads both .list and deb822 .sources, including enabled suites
    # without local package indexes. Never expose URI credentials or tokens.
    sources = apt_pkg.SourceList()
    sources.read_main_list()
    rows, indexes, files = [], {}, {}
    for source in sources.list:
        uri = urlsplit(source.uri)
        site = uri.hostname or uri.scheme
        if uri.port:
            site += f":{uri.port}"
        row = dict(site=site, suite=source.dist, labels=set(), components=set(),
                   architectures=set(), packages=[])
        rows.append(row)
        for index in source.index_files:
            indexes[index.describe] = row
    for file in cache.file_list:
        if file.not_source or file.index_type != "Debian Package Index":
            continue
        index = sources.find_index(file)
        row = indexes.get(index.describe) if index else None
        if row is None:
            continue
        files[file.id] = row
        for key, value in (("labels", file.label or file.origin), ("components", file.component),
                           ("architectures", file.architecture)):
            if value:
                row[key].add(value)
    for row in rows:
        for key in ("labels", "components", "architectures"):
            row[key] = sorted(row[key])
    return rows, files


def version_sources(version, files):
    # Multiple enabled repositories may offer exactly the installed version.
    seen = set()
    for file, _ in version.file_list:
        if file.id in files and id(files[file.id]) not in seen:
            seen.add(id(files[file.id]))
            yield files[file.id], file.component


def source_inventory(cache):
    rows, files = repositories(cache)
    missing = dict(site="No matching source", suite="", labels=[], components=[],
                   architectures=[], packages=[], unmatched=True)
    for package in cache.packages:
        if not package.current_ver:
            continue
        matches = list(version_sources(package.current_ver, files))
        for row, _ in matches or [(missing, None)]:
            row["packages"].append(package.get_fullname(True))
    if missing["packages"]:
        rows.append(missing)
    return rows


def links(cache, key):
    package = cache[key]
    version = package.current_ver
    if not version or package.get_fullname(True) != key:
        raise ValueError("Package no longer installed")
    # Include dependencies satisfied by virtual packages and foreign arches.
    targets = {package}
    names = {package.name, *(name for name, _, _ in version.provides_list)}
    for name in names:
        for arch in [*apt_pkg.get_architectures(), "any"]:
            candidate = f"{name.split(':')[0]}:{arch}"
            if candidate in cache:
                targets.add(cache[candidate])
    parents = set()
    for target in targets:
        for dep in target.rev_depends_list:
            parent = dep.parent_pkg
            current = parent.current_ver
            if parent == package or not current or current.id != dep.parent_ver.id:
                continue
            if dep.dep_type_untranslated not in ("PreDepends", "Depends"):
                continue
            if any(v.id == version.id for v in dep.all_targets()):
                parents.add(parent.get_fullname(True))
    _, files = repositories(cache)
    sources = [" · ".join(filter(None, (row["site"], row["suite"], component)))
               for row, component in version_sources(version, files)]
    return dict(version=version.ver_str, dependencies=dependencies(package),
                requiredBy=sorted(parents), sources=sorted(sources))


def installed(cache, tree):
    marks = apt_pkg.DepCache(cache)
    for package in cache.packages:
        version = package.current_ver
        if not version:
            continue
        row = dict(key=package.get_fullname(True), version=version.ver_str,
                   arch=version.arch, section=version.section, size=version.installed_size,
                   auto=marks.is_auto_installed(package))
        if tree:
            row["dependencies"] = dependencies(package)
        yield row


if __name__ == "__main__":
    apt_pkg.init()
    apt_pkg.config.set("Dir::Cache::pkgcache", "")
    apt_pkg.config.set("Dir::Cache::srcpkgcache", "")
    cache = apt_pkg.Cache(None)
    if sys.argv[1:2] == ["--sources"]:
        result = source_inventory(cache)
    elif sys.argv[1:2] == ["--links"]:
        result = links(cache, sys.argv[2])
    else:
        result = sorted(installed(cache, "--flat" not in sys.argv), key=lambda p: p["key"])
    json.dump(result, sys.stdout, separators=(",", ":"))
