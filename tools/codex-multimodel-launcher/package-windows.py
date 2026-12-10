"""Build the portable Windows ZIP from the verified upstream Node.js archive."""

import argparse
import hashlib
from pathlib import Path
import shutil
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parent
NODE_ARCHIVE = 'node-v24.24.0-win-x64'
NODE_ARCHIVE_SHA256 = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
QUICK_START = '00-先看这里.txt'
PACKAGE_FILES = (
    '.env.example',
    'Start-Codex-MultiModel.cmd',
    'codex-windows.mjs',
    'codex-responses.mjs',
    'desktop-live.mjs',
    'real-responses.mjs',
    'ark-activations.mjs',
    '多模型Codex使用说明.md',
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('node_zip', type=Path)
    options = parser.parse_args()
    digest = hashlib.sha256(options.node_zip.read_bytes()).hexdigest()
    if digest != NODE_ARCHIVE_SHA256:
        raise SystemExit(f'Expected the official {NODE_ARCHIVE}.zip with SHA-256 {NODE_ARCHIVE_SHA256}')

    output = ROOT / 'dist' / 'Codex-MultiModel-Windows-x64.zip'
    output.parent.mkdir(exist_ok=True)
    pending = output.with_suffix('.tmp')
    with ZipFile(options.node_zip) as upstream, ZipFile(pending, 'w', ZIP_DEFLATED) as package:
        instructions = (ROOT / QUICK_START).read_text(encoding='utf-8')
        package.writestr(QUICK_START, instructions.replace('\n', '\r\n').encode('utf-8-sig'))
        for name in PACKAGE_FILES:
            package.write(ROOT / name, name)
        for name in ('node.exe', 'LICENSE'):
            with upstream.open(f'{NODE_ARCHIVE}/{name}') as source, package.open(f'runtime/{name}', 'w') as target:
                shutil.copyfileobj(source, target)
    pending.replace(output)
    print(output)


if __name__ == '__main__':
    main()
