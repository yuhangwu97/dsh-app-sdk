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
    with tarfile.open(folder/npm) as archive:
        meta = json.load(archive.extractfile('package/package.json'))
        require(meta == package and not meta.get('private'), 'Unexpected npm metadata')
        entries = set(archive.getnames())
        require({'package/dist/index.js','package/dist/cli.js','package/LICENSE'} <= entries, 'Incomplete npm package')
        compiled = [path for path in Path('dist').rglob('*') if path.is_file()]
        require({f'package/{p}' for p in compiled} == {e for e in entries if e.startswith('package/dist/')},
                'Build the tagged SDK before checking the archive')
        for file in compiled + list(Path('examples/templates').iterdir()):
            require(archive.extractfile('package/' + str(file)).read() == file.read_bytes(), 'Content mismatch in '+str(file))
    with zipfile.ZipFile(folder/whl) as archive:
        info = archive.read(f'dsh_app_sdk-{py_version}.dist-info/METADATA')
        for path in Path('clients/python/dsh_app_sdk').glob('*.py'):
            require(archive.read('dsh_app_sdk/'+path.name) == path.read_bytes(), 'Wheel content mismatch')
    with tarfile.open(folder/src) as archive:
        sdist = archive.extractfile(f'dsh_app_sdk-{py_version}/PKG-INFO').read()
        root = Path('clients/python')
        for path in [root/'pyproject.toml', *(root/'dsh_app_sdk').glob('*.py')]:
            require(archive.extractfile(f'dsh_app_sdk-{py_version}/' + str(path.relative_to(root))).read() == path.read_bytes(),
                    'Source distribution mismatch')
    for metadata in [info, sdist]:
        parsed = BytesParser().parsebytes(metadata)
        require((parsed['Name'],parsed['Version']) == ('dsh-app-sdk', py_version),'Python metadata mismatch')
    print('Verified SDK versions, release hashes, templates and package metadata')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
