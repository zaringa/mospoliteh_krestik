"""Cylinder XO: dependency-free HTTP API and persistent SQLite storage."""
import gzip
import hashlib
import io
import json
import os
from functools import lru_cache
from pathlib import Path
import secrets
import sqlite3
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

ROOT = Path(__file__).parent
DB = os.environ.get('DATABASE_PATH', str(ROOT / 'data/game.sqlite3'))
# Rows, columns, and diagonals with horizontal wrap-around.
LINES = ([tuple(3*r+c for c in range(3)) for r in range(3)] +
         [tuple(3*r+c for r in range(3)) for c in range(3)] +
         [tuple(3*r+(c+d*r)%3 for r in range(3)) for c in range(3) for d in (-1, 1)])

MODES = {'cylinder': (3, 3), 'torus': (3, 3), 'cone': (3, 3), 'plane': (0, 0)}

def accepts_gzip(header):
    encodings = {}
    for item in header.lower().split(','):
        name, *parameters = item.split(';')
        quality = 1.0
        for parameter in parameters:
            key, _, value = parameter.strip().partition('=')
            if key == 'q':
                try:
                    quality = float(value)
                except ValueError:
                    quality = 0.0
        encodings[name.strip()] = quality
    return encodings.get('gzip', encodings.get('*', 0)) > 0

@lru_cache(maxsize=16)
def compressed_asset(path, modified_ns, size):
    # The file metadata in the cache key invalidates changed assets.
    return gzip.compress(Path(path).read_bytes(), mtime=0)

def torus_lines(cols=3):
    lines = set()
    for row in range(3):
        for col in range(cols):
            for dr, dc in ((0, 1), (1, 0), (1, 1), (1, -1)):
                lines.add(tuple(sorted(((row + dr*k) % 3)*cols + (col + dc*k) % cols for k in range(3))))
    return sorted(lines)

TORUS_LINES = torus_lines()

def empty_board(mode):
    return '{}' if mode == 'plane' else '.' * (MODES[mode][0] * MODES[mode][1])

def plane_outcome(board, x, y):
    mark = board[f'{x},{y}']
    for dx, dy in ((1, 0), (0, 1), (1, 1), (1, -1)):
        for offset in (-2, -1, 0):
            line = [[x+(offset+k)*dx, y+(offset+k)*dy] for k in range(3)]
            if all(board.get(f'{cx},{cy}') == mark for cx, cy in line):
                return mark, line
    return None, []

def connect():
    db = sqlite3.connect(DB, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    return db

def init_db():
    Path(DB).parent.mkdir(parents=True, exist_ok=True)
    with connect() as db:
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript('''
        CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS rooms(code TEXT PRIMARY KEY, host_id TEXT NOT NULL REFERENCES users(id), guest_id TEXT REFERENCES users(id), created_at TEXT DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS games(id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(code), board TEXT NOT NULL DEFAULT '.........', turn TEXT NOT NULL DEFAULT 'X', status TEXT NOT NULL DEFAULT 'playing', winner TEXT, winning_line TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS moves(id INTEGER PRIMARY KEY, game_id TEXT NOT NULL REFERENCES games(id), user_id TEXT NOT NULL REFERENCES users(id), cell INTEGER NOT NULL, mark TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
        ''')
        # Existing installations keep their users, rooms, games and moves.
        columns = {row['name'] for row in db.execute('PRAGMA table_info(games)')}
        if 'mode' not in columns:
            db.execute("ALTER TABLE games ADD COLUMN mode TEXT NOT NULL DEFAULT 'cylinder'")
        move_columns = {row['name'] for row in db.execute('PRAGMA table_info(moves)')}
        for coordinate in ('x', 'y'):
            if coordinate not in move_columns:
                db.execute(f'ALTER TABLE moves ADD COLUMN {coordinate} INTEGER')
        # The latest game in every old torus room must use the new 3x3 layout.
        # Retain the original board and moves as history instead of truncating them.
        legacy = db.execute("""SELECT g.room FROM games g WHERE g.mode='torus'
            AND length(g.board)=18 AND g.rowid=(SELECT max(newer.rowid)
            FROM games newer WHERE newer.room=g.room)""").fetchall()
        for game in legacy:
            db.execute('INSERT INTO games(id,room,mode,board) VALUES(?,?,?,?)',
                       (secrets.token_hex(12), game['room'], 'torus', '.'*9))

def outcome(board, mode='cylinder'):
    lines = torus_lines(len(board) // 3) if mode == 'torus' else LINES
    for line in lines:
        if board[line[0]] != '.' and len({board[i] for i in line}) == 1:
            return board[line[0]], list(line)
    return ('draw', []) if '.' not in board else (None, [])

class APIError(Exception):
    def __init__(self, message, status=400):
        self.message, self.status = message, status

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / 'web'), **kwargs)

    def send_json(self, value, status=200):
        raw = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def end_headers(self):
        self.send_header('Cache-Control', 'public, max-age=86400' if getattr(self, 'vendor_asset', False) else 'no-store')
        if getattr(self, 'compressible_asset', False):
            self.send_header('Vary', 'Accept-Encoding')
        super().end_headers()

    def send_head(self):
        self.vendor_asset = self.compressible_asset = False
        path = Path(self.translate_path(self.path))
        if path.is_file():
            self.vendor_asset = path.parent == ROOT / 'web/vendor'
            self.compressible_asset = path.suffix in {'.js', '.css', '.html', '.svg', '.json'}
            if self.compressible_asset and accepts_gzip(self.headers.get('Accept-Encoding', '')):
                try:
                    stat = path.stat()
                    raw = compressed_asset(str(path), stat.st_mtime_ns, stat.st_size)
                except OSError:
                    return super().send_head()
                self.send_response(200)
                self.send_header('Content-Type', self.guess_type(str(path)))
                self.send_header('Content-Encoding', 'gzip')
                self.send_header('Content-Length', str(len(raw)))
                self.send_header('Last-Modified', self.date_time_string(stat.st_mtime))
                self.end_headers()
                return io.BytesIO(raw)
        return super().send_head()

    def do_GET(self):
        if urlsplit(self.path).path.startswith('/api/'):
            self.api('GET')
        else:
            super().do_GET()

    def do_POST(self):
        self.api('POST')

    def api(self, method):
        try:
            with connect() as db:
                if method == 'POST':
                    # Serialize seat assignments and moves, including concurrent requests.
                    db.execute('BEGIN IMMEDIATE')
                data = {}
                if method == 'POST':
                    size = int(self.headers.get('Content-Length', '0'))
                    if size < 0 or size > 4096:
                        raise APIError('Слишком большой запрос', 413)
                    data = json.loads(self.rfile.read(size) or b'{}')
                    if not isinstance(data, dict):
                        raise APIError('Ожидается JSON-объект')
                value = self.route(db, method, urlsplit(self.path).path, data)
            self.send_json(value)
        except APIError as error:
            self.send_json({'error': error.message}, error.status)
        except (ValueError, TypeError, UnicodeError):
            self.send_json({'error': 'Некорректный запрос'}, 400)
        except sqlite3.Error:
            self.send_json({'error': 'Ошибка базы данных'}, 503)

    def user(self, db):
        token = self.headers.get('Authorization', '').removeprefix('Bearer ')
        user = db.execute('SELECT id,name FROM users WHERE token_hash=?', (hashlib.sha256(token.encode()).hexdigest(),)).fetchone()
        if not user:
            raise APIError('Войдите в игру', 401)
        return dict(user)

    def snapshot(self, db, code, user):
        room = db.execute('SELECT * FROM rooms WHERE code=?', (code,)).fetchone()
        if not room:
            raise APIError('Комната не найдена', 404)
        game = dict(db.execute('SELECT * FROM games WHERE room=? ORDER BY rowid DESC LIMIT 1', (code,)).fetchone())
        if game['mode'] == 'plane':
            game['board'] = json.loads(game['board'])
        game['winning_line'] = json.loads(game['winning_line'] or '[]')
        players = {mark: dict(db.execute('SELECT id,name FROM users WHERE id=?', (room[key],)).fetchone()) if room[key] else None for mark, key in [('X', 'host_id'), ('O', 'guest_id')]}
        role = next((m for m, p in players.items() if p and p['id'] == user['id']), 'spectator')
        return {'code': code, 'players': players, 'role': role, 'game': game}

    def route(self, db, method, path, data):
        if method == 'GET' and path == '/api/health':
            db.execute('SELECT 1')
            return {'ok': True}
        if method == 'POST' and path == '/api/users':
            name = data.get('name', '')
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 24:
                raise APIError('Имя должно содержать от 1 до 24 символов')
            token, uid = secrets.token_urlsafe(32), secrets.token_hex(12)
            db.execute('INSERT INTO users(id,name,token_hash) VALUES(?,?,?)', (uid, name.strip(), hashlib.sha256(token.encode()).hexdigest()))
            return {'token': token, 'user': {'id': uid, 'name': name.strip()}}
        user = self.user(db)
        if method == 'GET' and path == '/api/me':
            return user
        if method == 'GET' and path == '/api/history':
            return [dict(row) for row in db.execute('''SELECT g.*, x.name AS x_name, o.name AS o_name FROM games g JOIN rooms r ON r.code=g.room JOIN users x ON x.id=r.host_id LEFT JOIN users o ON o.id=r.guest_id WHERE r.host_id=? OR r.guest_id=? ORDER BY g.rowid DESC LIMIT 30''', (user['id'], user['id']))]
        if method == 'POST' and path == '/api/rooms':
            mode = data.get('mode', 'cylinder')
            if not isinstance(mode, str) or mode not in MODES:
                raise APIError('Неизвестный режим игры')
            code = secrets.token_hex(4).upper()
            db.execute('INSERT INTO rooms(code,host_id) VALUES(?,?)', (code, user['id']))
            db.execute('INSERT INTO games(id,room,mode,board) VALUES(?,?,?,?)', (secrets.token_hex(12), code, mode, empty_board(mode)))
            return self.snapshot(db, code, user)
        parts = path.strip('/').split('/')
        if len(parts) not in (3, 4) or parts[:2] != ['api', 'rooms']:
            raise APIError('Маршрут не найден', 404)
        code = parts[2].upper()
        state = self.snapshot(db, code, user)
        if method == 'GET' and len(parts) == 3:
            return state
        action = parts[3] if len(parts) == 4 else ''
        if method == 'POST' and action == 'join':
            if state['role'] == 'spectator' and state['players']['O'] is None:
                db.execute('UPDATE rooms SET guest_id=? WHERE code=?', (user['id'], code))
        elif method == 'POST' and action == 'moves':
            game = state['game']
            cell = data.get('cell')
            if data.get('game_id') != game['id']:
                raise APIError('Партия уже сменилась. Повторите ход', 409)
            plane = game['mode'] == 'plane'
            x, y = data.get('x'), data.get('y')
            if plane:
                if any(type(c) is not int or abs(c) > 2**53-1 for c in (x, y)):
                    raise APIError('Координаты должны быть целыми числами')
                key = f'{x},{y}'
            elif type(cell) is not int or not 0 <= cell < len(game['board']):
                raise APIError('Некорректная клетка')
            if not state['players']['O'] or state['role'] != game['turn'] or game['status'] != 'playing':
                raise APIError('Сейчас нельзя сделать ход', 409)
            occupied = key in game['board'] if plane else game['board'][cell] != '.'
            if occupied:
                raise APIError('Клетка уже занята', 409)
            board = dict(game['board']) if plane else list(game['board'])
            board[key if plane else cell] = state['role']
            winner, line = plane_outcome(board, x, y) if plane else outcome(board, game['mode'])
            saved_board = json.dumps(board) if plane else ''.join(board)
            db.execute('UPDATE games SET board=?,turn=?,status=?,winner=?,winning_line=? WHERE id=?', (saved_board, 'O' if game['turn'] == 'X' else 'X', 'finished' if winner else 'playing', winner, json.dumps(line), game['id']))
            db.execute('INSERT INTO moves(game_id,user_id,cell,mark,x,y) VALUES(?,?,?,?,?,?)', (game['id'], user['id'], -1 if plane else cell, state['role'], x if plane else None, y if plane else None))
        elif method == 'POST' and action == 'rematch':
            if state['role'] != 'X' or state['game']['status'] != 'finished':
                raise APIError('Новую партию создаёт хост после окончания игры', 409)
            mode = state['game']['mode']
            db.execute('INSERT INTO games(id,room,mode,board) VALUES(?,?,?,?)', (secrets.token_hex(12), code, mode, empty_board(mode)))
        else:
            raise APIError('Маршрут не найден', 404)
        return self.snapshot(db, code, user)

if __name__ == '__main__':
    init_db()
    port = int(os.environ.get('PORT', '8080'))
    host = os.environ.get('HOST', '127.0.0.1')
    print(f'Cylinder XO: http://localhost:{port}', flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()
