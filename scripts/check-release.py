"""Check public preview assets against the tagged source before registry promotion."""
import hashlib
import json
from pathlib import Path
import re
import sys
import tarfile
import tomllib
import zipfile
from email.parser import BytesParser
from xml.etree import ElementTree


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def verify_npm(archive, package):
    # This project uses literal files and directory names in package.json.
    # Compare the whole payload, including examples, plugin manifests and OpenAPI.
    expected = {'package/' + name: Path(name) for name in ['README.md', 'LICENSE', 'package.json']}
    for name in package['files']:
        root = Path(name)
        require(root.exists(), 'Missing package input: ' + name)
        for path in (root.rglob('*') if root.is_dir() else [root]):
            if path.is_file():
                expected['package/' + path.as_posix()] = path
    require({'package/dist/index.js', 'package/dist/index.d.ts', 'package/dist/cli.js'} <= expected.keys(),
            'Build the tagged SDK before checking the archive')
    for member in archive:
        path = expected.pop(member.name, None)
        require(path is not None and member.isfile(), 'Unexpected or duplicate npm entry: ' + member.name)
        require(archive.extractfile(member).read() == path.read_bytes(), 'Content mismatch in ' + str(path))
    require(not expected, 'Missing npm entries: ' + ', '.join(sorted(expected)))


def main(folder):
    package = json.loads(Path('package.json').read_text())
    version = package['version']
    require(re.fullmatch(r'0\.1\.0-dev\.\d+', version), 'Expected a 0.1.0 preview')
    require(package['name'] == '@yuhangwu97/dsh-app-sdk', 'Unexpected npm package')
    python = tomllib.loads(Path('clients/python/pyproject.toml').read_text())['project']
    py_version = version.replace('-dev.', '.dev')
    require((python['name'], python['version']) == ('dsh-app-sdk', py_version), 'Unexpected Python project')
    require(json.loads(Path('docs/openapi.json').read_text())['info']['version'] == version, 'OpenAPI version mismatch')
    for path in Path('clients/java').rglob('pom.xml'):
        if 'target' in path.parts or 'examples' in path.parts:
            continue
        pom = ElementTree.parse(path)
        actual = pom.findtext('{*}version') or pom.findtext('{*}parent/{*}version')
        require(actual == version, 'Java version mismatch in ' + str(path))
    npm = f'yuhangwu97-dsh-app-sdk-{version}.tgz'
    whl = f'dsh_app_sdk-{py_version}-py3-none-any.whl'
    src = f'dsh_app_sdk-{py_version}.tar.gz'
    names = {npm, whl, src}
    require({p.name for p in folder.iterdir() if p.name.endswith(('.tgz','.whl','.tar.gz'))} == names,
            'Unexpected or missing archive')
    checks = {name: digest for digest, name in
              (line.split() for line in (folder/'SHA256SUMS').read_text().splitlines())}
    for name in names:
        require(hashlib.sha256((folder/name).read_bytes()).hexdigest() == checks[name],
                'Hash mismatch in ' + name)
    require(not package.get('private'), 'Expected a public npm package')
    with tarfile.open(folder/npm) as archive:
        verify_npm(archive, package)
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
    main(Path(sys.argv[1]))
