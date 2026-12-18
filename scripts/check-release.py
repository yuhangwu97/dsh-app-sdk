"""Check release archives against the current checkout before distribution."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tarfile
import tomllib
import zipfile
from email.parser import BytesParser


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def verify_npm(archive, package, base=Path(".")):
    # This project uses literal files and directory names in package.json.
    # Compare the whole payload, including examples, plugin manifests and OpenAPI.
    expected = {'package/' + name: base / name for name in ['README.md', 'LICENSE', 'package.json']}
    for name in package['files']:
        root = base / name
        require(root.exists(), 'Missing package input: ' + name)
        for path in (root.rglob('*') if root.is_dir() else [root]):
            if path.is_file():
                expected['package/' + path.relative_to(base).as_posix()] = path
    if base == Path('.'):
        require({'package/dist/index.js', 'package/dist/index.d.ts', 'package/dist/cli.js'} <= expected.keys(),
                'Build the tagged SDK before checking the archive')
        workbench = ('index.html', 'workbench.js', 'workbench.css', 'NOTICE.txt',
                     'workbench.jsx', 'workspace.jsx', 'theme.css', 'build.mjs', 'package.json')
        templates = ('enterprise.mjs', 'enterprise.md', 'business.mjs', 'handbook.md')
        for directory, names in [('apps/enterprise-web', workbench), ('examples/templates', templates)]:
            for name in names:
                item = f'package/{directory}/{name}'
                require(item in expected, 'Missing enterprise scaffold input: ' + item)
    for specifier, entry in package['exports'].items():
        for field in ('types', 'import'):
            target = entry[field]
            require(target.startswith('./dist/') and 'package/' + target[2:] in expected,
                    f'Missing {field} for {specifier}: {target}')
    for member in archive:
        path = expected.pop(member.name, None)
        require(path is not None and member.isfile(), 'Unexpected or duplicate npm entry: ' + member.name)
        require(archive.extractfile(member).read() == path.read_bytes(), 'Content mismatch in ' + str(path))
    require(not expected, 'Missing npm entries: ' + ', '.join(sorted(expected)))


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
    python = tomllib.loads(Path('clients/python/pyproject.toml').read_text())['project']
    py_version = version.replace('-dev.', '.dev')
    require((python['name'], python['version']) == ('dsh-app-sdk', py_version), 'Unexpected Python project')
    require(json.loads(Path('docs/openapi.json').read_text())['info']['version'] == version, 'OpenAPI version mismatch')
    npm = f'yuhangwu97-dsh-app-sdk-{version}.tgz'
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
    browser = f'yuhangwu97-dsh-app-client-{version}.tgz'
    whl = f'dsh_app_sdk-{py_version}-py3-none-any.whl'
    src = f'dsh_app_sdk-{py_version}.tar.gz'
    names = {npm, browser} if npm_only else {npm, browser, whl, src}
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
    require(not package.get('private'), 'Expected a public npm package')
    with tarfile.open(folder/npm) as archive:
        verify_npm(archive, package)
    with tarfile.open(folder/browser) as archive:
        verify_npm(archive, client, client_root)
    if npm_only:
        print(f'Verified {npm} and {browser}: source, exports, CLI, versions and SHA-256')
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
    print('Verified SDK versions, release hashes, templates and package metadata')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--npm-only', action='store_true',
                        help='Verify both npm tarballs without requiring Python archives')
    args = parser.parse_args()
    main(args.directory, args.npm_only)
