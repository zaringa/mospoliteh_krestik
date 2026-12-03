import concurrent.futures
import gzip
import json
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import server

class GameTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        server.DB = str(Path(cls.tmp.name) / 'test.sqlite3')
        server.init_db()
        cls.http = server.ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
        cls.url = 'http://127.0.0.1:' + str(cls.http.server_port)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.tmp.cleanup()

    def request(self, path, token=None, data=None):
        headers = {'Content-Type': 'application/json'}
        if token: headers['Authorization'] = 'Bearer ' + token
        req = Request(self.url + '/api' + path, data=json.dumps(data).encode() if data is not None else None, headers=headers)
        try:
            with urlopen(req) as response: return response.status, json.load(response)
        except HTTPError as e:
            return e.code, json.load(e)

    def user(self, name):
        return self.request('/users', data={'name': name})[1]['token']

    def test_static_compression_and_cache(self):
        asset = '/vendor/three.module.js?v=170'
        expected = (server.ROOT / 'web/vendor/three.module.js').read_bytes()
        req = Request(self.url + asset, headers={'Accept-Encoding': 'br, gzip'})
        with urlopen(req) as response:
            compressed = response.read()
            self.assertEqual(response.headers['Content-Encoding'], 'gzip')
            self.assertEqual(response.headers['Vary'], 'Accept-Encoding')
            self.assertIn('max-age=86400', response.headers['Cache-Control'])
            self.assertEqual(int(response.headers['Content-Length']), len(compressed))
            self.assertEqual(gzip.decompress(compressed), expected)
            self.assertLess(len(compressed), len(expected) // 3)
        with urlopen(Request(self.url + asset, method='HEAD', headers={'Accept-Encoding': 'gzip'})) as response:
            self.assertEqual(response.headers['Content-Encoding'], 'gzip')
            self.assertEqual(int(response.headers['Content-Length']), len(compressed))
            self.assertEqual(response.read(), b'')
        for encoding in ('identity', 'gzip;q=0, *;q=1'):
            with urlopen(Request(self.url + asset, headers={'Accept-Encoding': encoding})) as response:
                self.assertIsNone(response.headers.get('Content-Encoding'))
                self.assertEqual(response.read(), expected)
        with urlopen(Request(self.url + '/api/health', headers={'Accept-Encoding': 'gzip'})) as response:
            self.assertEqual(response.headers['Cache-Control'], 'no-store')
            self.assertEqual(json.load(response), {'ok': True})
        with self.assertRaises(HTTPError) as missing:
            urlopen(self.url + '/vendor/missing.js')
        self.assertEqual(missing.exception.headers['Cache-Control'], 'no-store')

    def test_wrapped_lines(self):
        self.assertEqual(server.outcome('..XX...X.')[0], 'X') # 2,3,7 diagonal through seam
        self.assertEqual(server.outcome('X..X..X..')[0], 'X')
        self.assertIsNone(server.outcome('X........')[0])
        # Check every defined winning path, including all six wrapped diagonals.
        for line in server.LINES:
            board = ['.'] * 9
            for cell in line: board[cell] = 'O'
            self.assertEqual(server.outcome(board)[0], 'O')

    def test_full_game_and_permissions(self):
        a,b,c = [self.user(n) for n in ['Аня', 'Боря', 'Зритель']]
        state = self.request('/rooms', a, {})[1]
        room = '/rooms/' + state['code']
        gid = state['game']['id']
        self.assertEqual(self.request(room+'/moves', a, {'cell':0,'game_id':gid})[0],409)
        self.assertEqual(self.request(room+'/join', b, {})[1]['role'],'O')
        self.assertEqual(self.request(room+'/join', c, {})[1]['role'],'spectator')
        self.assertEqual(self.request(room+'/moves', c, {'cell':0,'game_id':gid})[0],409)
        self.assertEqual(self.request(room+'/moves', b, {'cell':0,'game_id':gid})[0],409)
        for cell, token in [(2,a),(0,b),(3,a),(1,b),(7,a)]:
            status,state = self.request(room+'/moves',token,{'cell':cell,'game_id':gid})
            self.assertEqual(status,200)
        self.assertEqual(state['game']['winner'],'X')
        self.assertEqual(state['game']['winning_line'],[2,3,7])
        self.assertEqual(self.request(room+'/rematch',b,{})[0],409)
        next_game = self.request(room+'/rematch',a,{})[1]
        self.assertNotEqual(next_game['game']['id'],gid)
        self.assertEqual(self.request(room+'/moves',a,{'cell':0,'game_id':gid})[0],409)
        self.assertEqual(len(self.request('/history',a)[1]),2)
        with server.connect() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM moves WHERE game_id=?',(gid,)).fetchone()[0],5)
        server.init_db() # restarting initialization preserves saved games
        self.assertEqual(len(self.request('/history',a)[1]),2)

    def test_concurrent_seats_and_moves(self):
        a,b,c = [self.user(n) for n in ['Host','One','Two']]
        state=self.request('/rooms',a,{})[1]
        room='/rooms/'+state['code']
        with concurrent.futures.ThreadPoolExecutor() as pool:
            results=list(pool.map(lambda t:self.request(room+'/join',t,{})[1]['role'],[b,c]))
        self.assertCountEqual(results,['O','spectator'])
        with concurrent.futures.ThreadPoolExecutor() as pool:
            statuses=list(pool.map(lambda cell:self.request(room+'/moves',a,{'cell':cell,'game_id':state['game']['id']})[0],[0,1]))
        self.assertCountEqual(statuses,[200,409])

    def test_torus_rules(self):
        for line in server.torus_lines(6):
            board = ['.'] * 18
            for cell in line: board[cell] = 'X'
            self.assertEqual(server.outcome(board, 'torus')[0], 'X')
        for line in ([5, 0, 1], [0, 6, 12], [17, 0, 7], [12, 5, 10]):
            board = ['.'] * 18
            for cell in line: board[cell] = 'O'
            self.assertEqual(server.outcome(board, 'torus')[0], 'O')
        board = ['.'] * 18
        for cell in [0, 2, 4]: board[cell] = 'X'
        self.assertIsNone(server.outcome(board, 'torus')[0])

    def test_torus_game(self):
        a, b = self.user('Тор X'), self.user('Тор O')
        state = self.request('/rooms', a, {'mode': 'torus'})[1]
        self.assertEqual(state['game']['mode'], 'torus')
        self.assertEqual(len(state['game']['board']), 9)
        room = '/rooms/' + state['code']
        joined = self.request(room+'/join', b, {})[1]
        self.assertEqual(joined['game']['mode'], 'torus')
        gid = state['game']['id']
        for invalid in [-1, 9, 18, True]:
            self.assertEqual(self.request(room+'/moves', a, {'cell': invalid, 'game_id': gid})[0], 400)
        for cell, token in [(8,a),(1,b),(0,a),(2,b),(4,a)]:
            status, state = self.request(room+'/moves', token, {'cell':cell, 'game_id':gid})
            self.assertEqual(status, 200)
        self.assertEqual(state['game']['winner'], 'X')
        self.assertEqual(set(state['game']['winning_line']), {8,0,4})
        new = self.request(room+'/rematch', a, {})[1]
        self.assertEqual(new['game']['mode'], 'torus')
        self.assertEqual(new['game']['board'], '.'*9)
        self.assertEqual(self.request('/history', a)[1][1]['mode'], 'torus')
        self.assertEqual(self.request('/rooms', a, {'mode':'unknown'})[0], 400)
        self.assertEqual(self.request('/rooms', a, {'mode':[]})[0], 400)

    def test_cone_game(self):
        a, b = self.user('Конус X'), self.user('Конус O')
        state = self.request('/rooms', a, {'mode':'cone'})[1]
        self.assertEqual(state['game']['mode'], 'cone')
        self.assertEqual(state['game']['board'], '.'*9)
        room = '/rooms/' + state['code']
        self.request(room+'/join', b, {})
        gid = state['game']['id']
        self.assertEqual(self.request(room+'/moves', a, {'cell':9,'game_id':gid})[0],400)
        for cell, token in [(2,a),(0,b),(3,a),(1,b),(7,a)]:
            status, state = self.request(room+'/moves',token,{'cell':cell,'game_id':gid})
            self.assertEqual(status,200)
        self.assertEqual(state['game']['winner'],'X')
        self.assertEqual(state['game']['winning_line'],[2,3,7])
        new = self.request(room+'/rematch',a,{})[1]
        self.assertEqual(new['game']['mode'],'cone')
        self.assertEqual(new['game']['board'],'.'*9)
        self.assertEqual(self.request('/history',a)[1][0]['mode'],'cone')

    def test_torus_3x3_lines(self):
        self.assertEqual(len(server.TORUS_LINES),12)
        for line in server.TORUS_LINES:
            board = ['.']*9
            for cell in line: board[cell] = 'X'
            self.assertEqual(server.outcome(board,'torus')[0],'X')

    def test_legacy_torus_game(self):
        a, b = self.user('Старый тор X'), self.user('Старый тор O')
        state = self.request('/rooms',a,{'mode':'torus'})[1]
        gid = state['game']['id']
        with server.connect() as db:
            db.execute('UPDATE games SET board=? WHERE id=?',('.'*18,gid))
        room = '/rooms/'+state['code']
        self.assertEqual(len(self.request(room+'/join',b,{})[1]['game']['board']),18)
        for cell, token in [(17,a),(6,b),(0,a),(8,b),(7,a)]:
            status, state = self.request(room+'/moves',token,{'cell':cell,'game_id':gid})
            self.assertEqual(status,200)
        self.assertEqual(state['game']['winner'],'X')
        self.assertEqual(set(state['game']['winning_line']),{17,0,7})
        self.assertEqual(self.request(room+'/rematch',a,{})[1]['game']['board'],'.'*9)

    def test_old_torus_room_opens_3x3_after_update(self):
        a = self.user('Обновление тора')
        old = self.request('/rooms',a,{'mode':'torus'})[1]
        gid = old['game']['id']
        with server.connect() as db:
            db.execute('UPDATE games SET board=? WHERE id=?',('X'+'.'*17,gid))
        server.init_db()
        new = self.request('/rooms/'+old['code'],a)[1]
        self.assertEqual(new['game']['board'],'.'*9)
        self.assertNotEqual(new['game']['id'],gid)
        server.init_db()
        self.assertEqual(self.request('/rooms/'+old['code'],a)[1]['game']['id'],new['game']['id'])
        with server.connect() as db:
            self.assertEqual(db.execute('SELECT board FROM games WHERE id=?',(gid,)).fetchone()[0],'X'+'.'*17)

    def test_legacy_database_migration(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_path = server.DB
            try:
                server.DB = str(Path(tmp) / 'legacy.sqlite3')
                with server.connect() as db:
                    db.execute("CREATE TABLE games(id TEXT PRIMARY KEY, room TEXT, board TEXT)")
                    db.execute("INSERT INTO games VALUES('old','room','X........')")
                server.init_db()
                server.init_db()
                with server.connect() as db:
                    game = dict(db.execute("SELECT * FROM games WHERE id='old'").fetchone())
                self.assertEqual(game['mode'], 'cylinder')
                self.assertEqual(game['board'], 'X........')
            finally:
                server.DB = old_path

    def test_plane_wins(self):
        for dx,dy in [(1,0),(0,1),(1,1),(1,-1)]:
            for offset in [-2,-1,0]:
                coords=[[-100+(offset+k)*dx,200+(offset+k)*dy] for k in range(3)]
                board={f'{x},{y}':'X' for x,y in coords}
                winner,line=server.plane_outcome(board,-100,200)
                self.assertEqual(winner,'X')
                self.assertEqual(line,coords)
        board={'0,0':'X','2,0':'X','4,0':'X'}
        self.assertIsNone(server.plane_outcome(board,2,0)[0])
        board={'-1,0':'X','0,0':'O','1,0':'X'}
        self.assertIsNone(server.plane_outcome(board,1,0)[0])

    def test_plane_game_and_persistence(self):
        a,b,c=[self.user(n) for n in ['Плоскость X','Плоскость O','Плоскость зритель']]
        state=self.request('/rooms',a,{'mode':'plane'})[1]
        self.assertEqual(state['game']['board'],{})
        room='/rooms/'+state['code'];gid=state['game']['id']
        self.assertEqual(self.request(room+'/moves',a,{'x':0,'y':0,'game_id':gid})[0],409)
        self.request(room+'/join',b,{})
        self.request(room+'/join',c,{})
        self.assertEqual(self.request(room+'/moves',c,{'x':0,'y':0,'game_id':gid})[0],409)
        for coords in [{},{'x':True,'y':0},{'x':1.5,'y':0},{'x':'0','y':0},{'x':2**53,'y':0}]:
            self.assertEqual(self.request(room+'/moves',a,{**coords,'game_id':gid})[0],400)
        for x,y,token in [(-10000,12000,a),(50000,-2000,b),(-9998,12000,a),(90000,4000,b),(-9999,12000,a)]:
            status,state=self.request(room+'/moves',token,{'x':x,'y':y,'game_id':gid})
            self.assertEqual(status,200)
            if len(state['game']['board'])==1:
                self.assertEqual(self.request(room+'/moves',b,{'x':x,'y':y,'game_id':gid})[0],409)
        self.assertEqual(state['game']['winner'],'X')
        self.assertEqual(state['game']['winning_line'],[[-10000,12000],[-9999,12000],[-9998,12000]])
        server.init_db()
        self.assertEqual(self.request(room,a)[1]['game']['board'],state['game']['board'])
        with server.connect() as db:
            moves=db.execute('SELECT x,y,cell FROM moves WHERE game_id=? ORDER BY id',(gid,)).fetchall()
            self.assertEqual(len(moves),5)
            self.assertEqual(tuple(moves[0]),(-10000,12000,-1))
        new=self.request(room+'/rematch',a,{})[1]
        self.assertEqual(new['game']['board'],{})
        self.assertEqual(new['game']['mode'],'plane')
        self.assertEqual(len(self.request('/history',a)[1]),2)
        self.assertEqual(self.request(room+'/moves',a,{'x':0,'y':0,'game_id':gid})[0],409)

    def test_concurrent_plane_moves(self):
        a,b=self.user('Plane Host'),self.user('Plane Guest')
        state=self.request('/rooms',a,{'mode':'plane'})[1]
        room='/rooms/'+state['code'];gid=state['game']['id']
        self.request(room+'/join',b,{})
        with concurrent.futures.ThreadPoolExecutor() as pool:
            statuses=list(pool.map(lambda x:self.request(room+'/moves',a,{'x':x,'y':-1000,'game_id':gid})[0],[1000,1001]))
        self.assertCountEqual(statuses,[200,409])
        self.assertEqual(len(self.request(room,a)[1]['game']['board']),1)

    def test_invalid_requests(self):
        self.assertEqual(self.request('/rooms',data={})[0],401)
        self.assertEqual(self.request('/users',data={'name':' '})[0],400)
        self.assertEqual(self.request('/users',data=[])[0],400)
        self.assertEqual(self.request('/rooms/unknown',self.user('Тест'))[0],404)

if __name__ == '__main__': unittest.main()
