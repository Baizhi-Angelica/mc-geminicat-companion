"""Build the Windows bootstrap from a specific, clean Git revision."""
import json
from pathlib import Path
from subprocess import check_output
import sys
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]


def git(*args):
    return check_output(['git', *args], cwd=root).decode('utf-8')


commit = git('rev-parse', '--verify', sys.argv[1] + '^{commit}').strip()
notice = json.loads(git('show', commit + ':updates/notices.json'))[-1]
assert len(notice['lines']) == 6
installer = git('show', commit + ':distribution/install.ps1').replace('__COMMIT__', commit)
files = {
    '第一次使用请点我.bat': '''@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
set "RESULT=%ERRORLEVEL%"
pause
exit /b %RESULT%
''',
    'install.ps1': installer,
    '使用说明.txt': git('show', commit + ':distribution/使用说明.txt'),
    '更新日志.txt': '\n'.join(notice['lines']),
}
with ZipFile(sys.argv[2], 'w', ZIP_DEFLATED) as archive:
    for name, text in files.items():
        archive.writestr(name, text.replace('\r\n', '\n').replace('\n', '\r\n').encode('utf-8'))
