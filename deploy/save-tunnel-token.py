"""Save a Cloudflare Tunnel token locally without echoing it or putting it in argv."""
import getpass
import os
from pathlib import Path
import sys
import tempfile


def main():
    if not sys.stdin.isatty():
        raise SystemExit('Запустите скрипт в интерактивном терминале.')
    token = getpass.getpass('Вставьте токен туннеля Cloudflare (ввод скрыт): ').strip()
    if not token or any(char.isspace() for char in token):
        raise SystemExit('Нужен только токен: одна строка без команды docker run.')
    directory = Path(__file__).resolve().parents[1] / '.secrets'
    directory.mkdir(mode=0o700, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', dir=directory, delete=False) as handle:
            temporary = Path(handle.name)
            os.fchmod(handle.fileno(), 0o600)
            handle.write(token + '\n')
        os.replace(temporary, directory / 'cloudflare-tunnel.token')
        temporary = None
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    print('Токен сохранён в .secrets/cloudflare-tunnel.token; он исключён из Git и Docker build.')
    print(f'UID/GID для контейнера: {os.getuid()}:{os.getgid()}')


if __name__ == '__main__':
    main()
