# SPDX-License-Identifier: MIT
"""Read the installed dependency graph from the local APT cache, offline."""
import json
import sys

import apt_pkg


def installed():
    apt_pkg.init()
    apt_pkg.config.set("Dir::Cache::pkgcache", "")
    apt_pkg.config.set("Dir::Cache::srcpkgcache", "")
    cache = apt_pkg.Cache(None)
    marks = apt_pkg.DepCache(cache)
    for package in cache.packages:
        version = package.current_ver
        if not version:
            continue
        # APT resolves version constraints, virtual provides and multiarch.
        # Keep each currently installed satisfier, including alternatives.
        dependencies = set()
        groups = version.depends_list
        for relation in ("PreDepends", "Depends"):
            for alternatives in groups.get(relation, []):
                for dep in alternatives:
                    for target in dep.all_targets():
                        other = target.parent_pkg
                        if other != package and other.current_ver and other.current_ver.id == target.id:
                            dependencies.add(other.get_fullname(True))
        yield dict(key=package.get_fullname(True), version=version.ver_str,
                   arch=version.arch, section=version.section, size=version.installed_size,
                   auto=marks.is_auto_installed(package), dependencies=sorted(dependencies))


if __name__ == "__main__":
    json.dump(sorted(installed(), key=lambda p: p["key"]), sys.stdout, separators=(",", ":"))
