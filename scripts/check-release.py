"""Check release archives against the current checkout before distribution."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tomllib
import zipfile
from email.parser import BytesParser


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def wildcard_targets(specifier, target, expected, label, field):
    """Map a wildcard export entry onto the concrete payload files it covers.

    Returns {star: 'package/<concrete file>'} for every payload file matching the
    target pattern. A wildcard export must have exactly one '*' in both the
    specifier and target, and must cover at least one concrete payload file.
    """
    require(target.count('*') == 1 and specifier.count('*') == 1,
            f'Invalid wildcard {field} export for {label} {specifier}: {target}')
    target_prefix, target_suffix = target.split('*')
    target_prefix = target_prefix[2:]
    matches = {}
    for name in expected:
        if not name.startswith('package/'):
            continue
        rel = name[len('package/'):]
        if not rel.startswith(target_prefix) or not rel.endswith(target_suffix):
            continue
        end = len(rel) - len(target_suffix) if target_suffix else len(rel)
        star = rel[len(target_prefix):end]
        if star:
            matches[star] = name
    require(matches, f'Missing {field} files for wildcard export {label} {specifier}: {target}')
    return matches


def verify_exports(package, expected, label):
    exports = package.get('exports')
    require(isinstance(exports, dict) and exports, f'Missing {label} exports')
    for specifier, entry in exports.items():
        if isinstance(entry, str):
            require(entry.startswith('./'), f'Invalid {label} export target for {specifier}: {entry}')
            require('package/' + entry[2:] in expected, f'Missing {label} export target for {specifier}: {entry}')
            continue
        require(isinstance(entry, dict), f'Invalid {label} export entry for {specifier}')
        wildcard = {}
        for field in ('types', 'import'):
            target = entry.get(field)
            require(isinstance(target, str) and target.startswith('./dist/'),
                    f'Missing {field} for {label} {specifier}: {target}')
            if '*' in target:
                # Wildcard subpaths (for example ./internal/*.js) map onto emitted dist files.
                # Every concrete payload file the pattern matches must be a valid export
                # target, and import/types targets must agree on the concrete stars.
                wildcard[field] = wildcard_targets(specifier, target, expected, label, field)
            else:
                require('package/' + target[2:] in expected,
                        f'Missing {field} for {label} {specifier}: {target}')
        if 'import' in wildcard and 'types' in wildcard:
            types_target = entry['types']
            import_target = entry['import']
            for star in sorted(wildcard['import']):
                concrete = 'package/' + types_target[2:].replace('*', star)
                require(concrete in expected,
                        f'Missing types target for wildcard export {label} {specifier}: '
                        f'{types_target} (concrete {concrete[8:]})')
            for star in sorted(wildcard['types']):
                concrete = 'package/' + import_target[2:].replace('*', star)
                require(concrete in expected,
                        f'Missing import target for wildcard export {label} {specifier}: '
                        f'{import_target} (concrete {concrete[8:]})')


def packlist(base):
    """Return the payload file list npm pack would emit for a package checkout."""
    npm = shutil.which('npm')
    require(npm is not None, 'npm is required to inspect the package payload')
    result = subprocess.run([npm, 'pack', '--dry-run', '--json', '--ignore-scripts'],
                            cwd=base, capture_output=True, text=True)
    require(result.returncode == 0,
            f'npm pack --dry-run failed for {base}: {result.stderr.strip()}')
    start, end = result.stdout.find('['), result.stdout.rfind(']')
    require(start != -1 and end != -1, f'Unexpected npm pack --dry-run output for {base}')
    report = json.loads(result.stdout[start:end + 1])[0]
    return [entry['path'] for entry in report['files']]


def verify_npm(archive, package, base=Path('.'), required=(), label='npm'):
    # Derive the expected payload from npm's own dry-run packlist (it also covers
    # automatic README*/LICENSE/package.json entries and package.json "files" rules),
    # then require every archive member to match the checkout byte for byte.
    expected = {}
    for name in packlist(base):
        path = base / name
        require('package/' + name not in expected, f'Duplicate {label} packlist entry: {name}')
        require(path.is_file(), f'Missing {label} package input: {path}')
        expected['package/' + name] = path
    for name in ['README.md', 'LICENSE', 'package.json']:
        require('package/' + name in expected, f'Missing {label} package input: {base / name}')
    for item in required:
        require('package/' + item in expected, f'Missing required {label} package file: {item}')
    verify_exports(package, expected, label)
    exported = set(expected)
    for member in archive.getmembers():
        path = expected.pop(member.name, None)
        require(path is not None and member.isfile(), 'Unexpected or duplicate npm entry: ' + member.name)
        require(archive.extractfile(member).read() == path.read_bytes(), 'Content mismatch in ' + str(path))
    require(not expected, 'Missing npm entries: ' + ', '.join(sorted(expected)))
    return exported


def resolve_sdk_import(specifier, core_package):
    name = core_package['name']
    if specifier == name:
        subpath = '.'
    else:
        require(specifier.startswith(name + '/'), 'Unexpected SDK specifier: ' + specifier)
        subpath = './' + specifier[len(name) + 1:]
    exports = core_package['exports']
    entry = exports.get(subpath)
    if entry is None:
        for pattern, value in exports.items():
            if isinstance(value, dict) and '*' in pattern:
                prefix, suffix = pattern.split('*', 1)
                if (subpath.startswith(prefix) and subpath.endswith(suffix)
                        and len(subpath) >= len(prefix) + len(suffix)):
                    star = subpath[len(prefix):len(subpath) - len(suffix) if suffix else None]
                    target = value.get('import', '')
                    if '*' in target:
                        return target.replace('*', star)
        raise SystemExit('Package imports SDK subpath without an export: ' + specifier)
    if isinstance(entry, str):
        return entry
    target = entry.get('import')
    require(isinstance(target, str), 'Missing SDK import target for ' + specifier)
    return target


NODE_BUILTINS = {
    'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console', 'constants',
    'crypto', 'dgram', 'diagnostics_channel', 'dns', 'domain', 'events', 'fs', 'http',
    'http2', 'https', 'inspector', 'module', 'net', 'os', 'path', 'perf_hooks', 'process',
    'punycode', 'querystring', 'readline', 'repl', 'stream', 'string_decoder', 'sys',
    'timers', 'tls', 'trace_events', 'tty', 'url', 'util', 'v8', 'vm', 'wasi',
    'worker_threads', 'zlib', 'test', 'sqlite', 'sea',
}


def bare_package_name(specifier):
    if specifier.startswith('@'):
        return '/'.join(specifier.split('/')[:2])
    return specifier.split('/')[0]


def verify_package_imports(archive, core_package, package, core_exported, label):
    pattern = re.compile(
        r"""(?:from\s+|import\s*\(\s*|require(?:\.resolve)?\s*\(\s*|\.resolve\s*\(\s*|"""
        r"""createRequire\s*\([^)]*\)\s*(?:\.resolve)?\s*\(\s*|import\s+)"""
        r"""['"]([^'"]+)['"]""")
    sdk_specifiers = set()
    bare = {}
    for member in archive.getmembers():
        # Only the compiled package code resolves dependencies at runtime; scaffold
        # build inputs (enterprise-web/build.mjs) and browser assets are not scanned.
        if (not member.isfile() or not member.name.startswith('package/dist/')
                or not member.name.endswith(('.js', '.mjs', '.cjs', '.d.ts'))):
            continue
        text = archive.extractfile(member).read().decode('utf-8', 'replace')
        for match in pattern.finditer(text):
            specifier = match.group(1)
            if specifier.startswith(('.', '/', '#', 'node:')):
                continue
            name = bare_package_name(specifier)
            if name == '@yuhangwu97/dsh-app-sdk':
                sdk_specifiers.add(specifier)
                continue
            if name in NODE_BUILTINS:
                continue
            bare.setdefault(name, set()).add(member.name)
    for specifier in sorted(sdk_specifiers):
        target = resolve_sdk_import(specifier, core_package)
        require(target.startswith('./'), 'Invalid SDK import target: ' + target)
        require('package/' + target[2:] in core_exported,
                f'{label} imports {specifier}, but the core archive is missing {target}')
    declared = (set(package.get('dependencies', {}))
                | set(core_package.get('dependencies', {}))
                | set(core_package.get('optionalDependencies', {})))
    for name in sorted(bare):
        require(name in declared,
                f'{label} imports undeclared runtime dependency {name} '
                f'(used by {", ".join(sorted(bare[name])[:3])})')
    return len(sdk_specifiers), len(bare)


def main(folder, npm_only):
    package = json.loads(Path('package.json').read_text())
    version = package['version']
    require(re.fullmatch(r'(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-dev\.(?:0|[1-9]\d*))?', version), 'Invalid release version')
    tag = 'next' if '-dev.' in version else 'latest'
    require(package['name'] == '@yuhangwu97/dsh-app-sdk', 'Unexpected npm package')
    lock = json.loads(Path('package-lock.json').read_text())
    for manifest in (lock, lock['packages']['']):
        require((manifest['name'], manifest['version']) == (package['name'], version),
                'package-lock.json does not match the SDK')
    publish = package.get('publishConfig', {})
    require((publish.get('access'), publish.get('tag'), publish.get('registry')) ==
            ('public', tag, 'https://registry.npmjs.org/'), f'Expected public npm publication under {tag}')
    require(package.get('bin', {}).get('dsh-app') == 'dist/cli.js', 'Missing dsh-app executable')
    require(not package.get('private'), 'Expected a public npm package')
    core_files = [str(name).rstrip('/') for name in package['files']]
    forbidden = ('apps', 'docs', 'studio', 'plugin-kit', 'src')
    require(not any(name in forbidden or any(name.startswith(prefix + '/') for prefix in forbidden)
                    for name in core_files),
            'Core package files must not ship apps/, docs/, studio/, plugin-kit/ or src/')
    allowed_examples = {
        'examples/templates', 'examples/plugins.json', 'examples/community-plugins.json',
        'examples/dsh-plugins.json', 'examples/dsh-connectors.json', 'examples/mcp-presets.json', 'examples/course.mjs',
    }
    require(all(not (name == 'examples' or name.startswith('examples/')) or name in allowed_examples
                for name in core_files),
            'Core package files may only ship curated examples inputs (examples/templates and named example files)')
    runtime_deps = {**package.get('dependencies', {}), **package.get('optionalDependencies', {})}
    require(not any(str(value).startswith('file:') for value in runtime_deps.values()),
            'Core runtime dependencies must not use file: links')
    require('@yuhangwu97/dsh-app-studio' not in runtime_deps,
            'Core must not depend on the Studio package at runtime')

    studio_root = Path('studio')
    studio_package = json.loads((studio_root / 'package.json').read_text())
    require(studio_package.get('name') == '@yuhangwu97/dsh-app-studio', 'Unexpected Studio npm package')
    require(studio_package.get('version') == version, 'Studio version does not match the SDK version')
    require(studio_package.get('type') == 'module', 'Expected an ESM Studio package')
    require(not studio_package.get('private'), 'Expected a public Studio package')
    require({'dist', 'console', 'enterprise-web', 'README.md', 'LICENSE'} <= set(studio_package.get('files', [])),
            'Studio package files must include dist, console, enterprise-web, README.md and LICENSE')
    studio_deps = studio_package.get('dependencies', {})
    require(studio_deps.get('@yuhangwu97/dsh-app-sdk') == version,
            'Studio must depend on the matching @yuhangwu97/dsh-app-sdk version')
    require(not any(str(value).startswith('file:') for value in studio_deps.values()),
            'Studio runtime dependencies must not use file: links')
    require(studio_package.get('publishConfig') == publish,
            f'Studio publication settings must match the SDK: public npm under {tag}')
    studio_repository = studio_package.get('repository', {})
    core_repository = package.get('repository', {})
    require(isinstance(studio_repository, dict) and
            (studio_repository.get('type'), studio_repository.get('url')) ==
            (core_repository.get('type'), core_repository.get('url')),
            'Studio repository must match the SDK repository')
    require(studio_package.get('license') == 'MIT', 'Studio license must be MIT')
    require((studio_root / 'LICENSE').read_bytes() == Path('LICENSE').read_bytes(),
            'Studio LICENSE must match the repository LICENSE')
    studio_lock = lock.get('packages', {}).get('studio')
    require(studio_lock is not None and
            (studio_lock.get('name'), studio_lock.get('version')) == ('@yuhangwu97/dsh-app-studio', version) and
            studio_lock.get('dependencies', {}).get('@yuhangwu97/dsh-app-sdk') == version,
            'package-lock.json does not match the Studio package')

    plugin_kit_root = Path('plugin-kit')
    plugin_kit_package = json.loads((plugin_kit_root / 'package.json').read_text())
    require(plugin_kit_package.get('name') == '@yuhangwu97/dsh-app-plugin-kit', 'Unexpected plugin kit npm package')
    require(plugin_kit_package.get('version') == version, 'Plugin kit version does not match the SDK version')
    require(plugin_kit_package.get('type') == 'module', 'Expected an ESM plugin kit package')
    require(not plugin_kit_package.get('private'), 'Expected a public plugin kit package')
    require({'dist', 'README.md', 'LICENSE'} <= set(plugin_kit_package.get('files', [])),
            'Plugin kit package files must include dist, README.md and LICENSE')
    plugin_kit_deps = plugin_kit_package.get('dependencies', {})
    require(plugin_kit_deps.get('@yuhangwu97/dsh-app-sdk') == version,
            'Plugin kit must depend on the matching @yuhangwu97/dsh-app-sdk version')
    require(not any(str(value).startswith('file:') for value in plugin_kit_deps.values()),
            'Plugin kit runtime dependencies must not use file: links')
    require(plugin_kit_package.get('publishConfig') == publish,
            f'Plugin kit publication settings must match the SDK: public npm under {tag}')
    plugin_kit_repository = plugin_kit_package.get('repository', {})
    require(isinstance(plugin_kit_repository, dict) and
            (plugin_kit_repository.get('type'), plugin_kit_repository.get('url')) ==
            (core_repository.get('type'), core_repository.get('url')),
            'Plugin kit repository must match the SDK repository')
    require(plugin_kit_package.get('license') == 'MIT', 'Plugin kit license must be MIT')
    require(plugin_kit_package.get('bin', {}).get('dsh-plugin') in ('dist/cli.js', './dist/cli.js'),
            'Missing dsh-plugin executable')
    require(set(plugin_kit_package.get('exports', {})) == {'.', './package.json'},
            'Unexpected plugin kit exports')
    require((plugin_kit_root / 'LICENSE').read_bytes() == Path('LICENSE').read_bytes(),
            'Plugin kit LICENSE must match the repository LICENSE')
    plugin_kit_lock = lock.get('packages', {}).get('plugin-kit')
    require(plugin_kit_lock is not None and
            (plugin_kit_lock.get('name'), plugin_kit_lock.get('version')) == ('@yuhangwu97/dsh-app-plugin-kit', version) and
            plugin_kit_lock.get('dependencies', {}).get('@yuhangwu97/dsh-app-sdk') == version,
            'package-lock.json does not match the plugin kit package')

    python = tomllib.loads(Path('clients/python/pyproject.toml').read_text())['project']
    py_version = version.replace('-dev.', '.dev')
    require((python['name'], python['version']) == ('dsh-app-sdk', py_version), 'Unexpected Python project')
    require(json.loads(Path('docs/openapi.json').read_text())['info']['version'] == version, 'OpenAPI version mismatch')
    require(json.loads(Path('docs/composed.openapi.json').read_text())['info']['version'] == version,
            'App OpenAPI version mismatch')
    client_root = Path('clients/browser')
    client = json.loads((client_root / 'package.json').read_text())
    require(client['name'] == '@yuhangwu97/dsh-app-client' and client['version'] == version,
            'Unexpected browser client package or version')
    require(not client.get('private') and client.get('publishConfig') == publish and client['files'] == ['dist'],
            'Unexpected client publication settings')
    require(not client.get('dependencies') and not client.get('optionalDependencies'),
            'Expected a client without runtime dependencies')
    require({'.', './client', './vercel'} == client['exports'].keys(), 'Unexpected browser exports')

    npm = f'yuhangwu97-dsh-app-sdk-{version}.tgz'
    studio = f'yuhangwu97-dsh-app-studio-{version}.tgz'
    plugin_kit = f'yuhangwu97-dsh-app-plugin-kit-{version}.tgz'
    browser = f'yuhangwu97-dsh-app-client-{version}.tgz'
    whl = f'dsh_app_sdk-{py_version}-py3-none-any.whl'
    src = f'dsh_app_sdk-{py_version}.tar.gz'
    names = {npm, studio, plugin_kit, browser} if npm_only else {npm, studio, plugin_kit, browser, whl, src}
    extensions = ('.tgz',) if npm_only else ('.tgz', '.whl', '.tar.gz')
    require({p.name for p in folder.iterdir() if p.name.endswith(extensions)} == names,
            'Unexpected or missing archive')
    checks = {}
    for line in (folder / 'SHA256SUMS').read_text().splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(r'([0-9a-f]{64}) [ *](.+)', line)
        require(match, 'Malformed SHA256SUMS entry')
        digest, name = match.groups()
        require(name not in checks, 'Duplicate SHA256SUMS entry: ' + name)
        checks[name] = digest
    for name in names:
        require(hashlib.sha256((folder / name).read_bytes()).hexdigest() == checks.get(name),
                'Missing or incorrect hash for ' + name)

    core_required = [
        'dist/index.js', 'dist/index.d.ts', 'dist/cli.js',
        'examples/plugins.json', 'examples/community-plugins.json', 'examples/dsh-plugins.json',
        'examples/dsh-connectors.json', 'examples/mcp-presets.json', 'examples/course.mjs',
        'examples/templates/enterprise.mjs', 'examples/templates/enterprise.md',
        'examples/templates/business.mjs', 'examples/templates/handbook.md',
        'skills/dsh-app-sdk/SKILL.md',
    ]
    studio_required = [
        'dist/index.js', 'dist/index.d.ts',
        'console/index.html', 'console/app.js', 'console/style.css',
        'enterprise-web/index.html', 'enterprise-web/workbench.js', 'enterprise-web/workbench.css',
        'enterprise-web/NOTICE.txt', 'enterprise-web/workbench.jsx', 'enterprise-web/workspace.jsx',
        'enterprise-web/theme.css', 'enterprise-web/build.mjs', 'enterprise-web/package.json',
    ]
    plugin_kit_required = ['dist/index.js', 'dist/index.d.ts', 'dist/cli.js']
    with tarfile.open(folder/npm) as archive:
        core_exported = verify_npm(archive, package, required=core_required, label='SDK')
    with tarfile.open(folder/studio) as archive:
        verify_npm(archive, studio_package, studio_root, required=studio_required, label='Studio')
        studio_sdk_imports, studio_bare_imports = verify_package_imports(
            archive, package, studio_package, core_exported, 'Studio')
    with tarfile.open(folder/plugin_kit) as archive:
        verify_npm(archive, plugin_kit_package, plugin_kit_root, required=plugin_kit_required, label='plugin kit')
        kit_sdk_imports, kit_bare_imports = verify_package_imports(
            archive, package, plugin_kit_package, core_exported, 'Plugin kit')
    with tarfile.open(folder/browser) as archive:
        verify_npm(archive, client, client_root, label='browser client')
    if npm_only:
        print(f'Verified {npm}, {studio}, {plugin_kit} and {browser}: source, exports, CLI, cross-package imports, versions and SHA-256'
              + f' ({studio_sdk_imports} Studio SDK imports, {kit_sdk_imports} plugin kit SDK imports,'
              + f' {studio_bare_imports} Studio bare dependencies, {kit_bare_imports} plugin kit bare dependencies)')
        return
    with zipfile.ZipFile(folder/whl) as archive:
        info = archive.read(f'dsh_app_sdk-{py_version}.dist-info/METADATA')
        modules = Path('clients/python/dsh_app_sdk')
        for path in [modules/'py.typed', *modules.glob('*.py')]:
            require(archive.read('dsh_app_sdk/'+path.name) == path.read_bytes(), 'Wheel content mismatch')
    with tarfile.open(folder/src) as archive:
        sdist = archive.extractfile(f'dsh_app_sdk-{py_version}/PKG-INFO').read()
        root = Path('clients/python')
        for path in [root/'pyproject.toml', modules/'py.typed', *modules.glob('*.py')]:
            require(archive.extractfile(f'dsh_app_sdk-{py_version}/' + str(path.relative_to(root))).read() == path.read_bytes(),
                    'Source distribution mismatch')
    for metadata in [info, sdist]:
        parsed = BytesParser().parsebytes(metadata)
        require((parsed['Name'],parsed['Version']) == ('dsh-app-sdk', py_version),'Python metadata mismatch')
    print(f'Verified SDK, Studio, plugin kit and client versions, release hashes, templates and package metadata'
          f' ({studio_sdk_imports} Studio SDK imports, {kit_sdk_imports} plugin kit SDK imports,'
          + f' {studio_bare_imports} Studio bare dependencies, {kit_bare_imports} plugin kit bare dependencies)')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--npm-only', action='store_true',
                        help='Verify all npm tarballs (SDK, Studio, plugin kit and browser client) without requiring Python archives')
    args = parser.parse_args()
    main(args.directory, args.npm_only)
