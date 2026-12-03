import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {newGame, playMove, winningLines} from '../web/game-rules.js';
import {BrowserGame} from '../web/browser-game.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const storage = new Map();
globalThis.localStorage = {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value)};
const move = (game, cell, mark = game.turn) => playMove(game, mark, {
  ...(typeof cell === 'object' ? cell : {cell}), game_id: game.id, move_number: game.move_number,
});

test('all curved fields include seam-crossing diagonals and finish a full game', () => {
  for (const mode of ['cylinder', 'cone', 'torus']) {
    let game = newGame(mode);
    const original = game;
    for (const cell of [2, 0, 3, 1, 7]) game = move(game, cell);
    assert.equal(game.winner, 'X');
    assert.equal(game.status, 'finished');
    assert.deepEqual(game.winning_line, [2, 3, 7]);
    assert.equal(original.board, '.........');
    assert.throws(() => move(game, 8), /завершена/);
    assert.equal(winningLines(mode).length, 12);
  }
});

test('all valid board winning lines are detected for both signs', () => {
  for (const mode of ['cylinder', 'cone', 'torus']) {
    for (const mark of ['X', 'O']) {
      for (const line of winningLines(mode)) {
        const game = newGame(mode);
        const board = [...game.board];
        board[line[0]] = mark; board[line[1]] = mark;
        game.board = board.join(''); game.turn = mark; game.move_number = 2;
        const next = move(game, line[2]);
        assert.equal(next.winner, mark, `${mode}: ${line}`);
      }
    }
  }
});

test('rejects spectators, wrong turns, occupied cells, malformed and stale moves', () => {
  const game = newGame('cone');
  assert.throws(() => move(game, 0, 'spectator'), /Наблюдатели/);
  assert.throws(() => move(game, 0, 'O'), /другого/);
  for (const cell of [-1, 9, 0.5, '0', NaN, Infinity]) assert.throws(() => move(game, cell), /Некорректная/);
  assert.throws(() => playMove(game, 'X', {cell: 0, game_id: 'old', move_number: 0}), /обновилось/);
  const next = move(game, 0);
  assert.throws(() => move(next, 0), /занята/);
  assert.throws(() => playMove(next, 'O', {cell: 1, game_id: next.id, move_number: 0}), /обновилось/);
});

test('plane wins in all directions with negative and distant coordinates', () => {
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    let game = newGame('plane');
    for (const cell of [{x:-10000,y:9000}, {x:0,y:0}, {x:-10000+dx,y:9000+dy}, {x:4,y:0}, {x:-10000+2*dx,y:9000+2*dy}]) game = move(game, cell);
    assert.equal(game.winner, 'X');
    assert.equal(game.winning_line.length, 3);
    assert.equal(Object.keys(game.board).length, 5);
  }
  const game = newGame('plane');
  for (const cell of [{x:'0',y:0}, {x:0.1,y:0}, {x:Infinity,y:0}, {x:Number.MAX_SAFE_INTEGER+1,y:0}]) assert.throws(() => move(game, cell), /Некорректная/);
  let next = move(game, {x:10,y:10});
  assert.throws(() => move(next, {x:10,y:10}), /занята/);
});

test('numeric boundary must not fabricate a three-in-a-row on the plane', () => {
  let game = newGame('plane');
  game = move(game, {x:Number.MAX_SAFE_INTEGER,y:0});
  assert.equal(game.winner, null);
  assert.equal(game.status, 'playing');
});

test('local party, rematch and history work without the network', async () => {
  storage.clear();
  const client = new BrowserGame();
  client.login('Саша');
  let state = client.createLocal('cylinder', 'Маша');
  assert.equal(state.role, 'local');
  assert.equal(state.players.O.name, 'Маша');
  assert.throws(() => client.rematch(), /закончи/);
  for (const cell of [0, 3, 1, 4, 2]) state = await client.move({cell, game_id: state.game.id, move_number: state.game.move_number});
  assert.equal(state.game.winner, 'X');
  const old = state.game.id;
  state = client.rematch();
  assert.notEqual(state.game.id, old);
  assert.equal(state.game.board, '.........');
  assert.equal(client.history().find(g => g.id === old).winner, 'X');
  client.leave();
  assert.equal(new BrowserGame().me.name, 'Саша');
});

class Connection extends EventEmitter {
  open = true;
  sent = [];
  send(message) { this.sent.push(structuredClone(message)); }
  close() { this.open = false; this.emit('close'); }
}

test('online host owns turns, protects player seats and rejects spectator moves', async () => {
  storage.clear();
  const client = new BrowserGame(); client.login('Создатель');
  client.createLocal('torus', 'O');
  client.room.local = false; client.room.code = 'ABCD2345'; client.room.players.O = null; client.guestKey = null;
  const guest = new Connection(); client.accept(guest);
  const secret = crypto.randomUUID();
  guest.emit('data', {type:'hello', version:1, name:'Гость', key:secret});
  assert.equal(guest.sent.at(-1).state.role, 'O');
  const spectator = new Connection(); client.accept(spectator);
  spectator.emit('data', {type:'hello', version:1, name:'Зритель', key:crypto.randomUUID()});
  assert.equal(spectator.sent.at(-1).state.role, 'spectator');
  const request = () => ({type:'move', requestId:'r', move:{cell:1, game_id:client.room.game.id, move_number:client.room.game.move_number}});
  guest.emit('data', request());
  assert.match(guest.sent.at(-1).message, /другого/);
  await client.move({cell:0, game_id:client.room.game.id, move_number:0});
  spectator.emit('data', request());
  assert.match(spectator.sent.at(-1).message, /Наблюдатели/);
  const valid = request(); guest.emit('data', valid);
  assert.equal(client.room.game.board, 'XO.......');
  guest.emit('data', valid);
  assert.equal(client.room.game.move_number, 2);
  guest.close();
  assert.equal(client.state.players.O.online, false);
  await assert.rejects(client.move({cell:2,game_id:client.room.game.id,move_number:2}), /Дождись/);
  const returning = new Connection(); client.accept(returning);
  returning.emit('data', {type:'hello',version:1,name:'Гость',key:secret});
  assert.equal(returning.sent.at(-1).state.role, 'O');
  assert.equal(returning.sent.at(-1).state.game.board, 'XO.......');
  assert.equal(JSON.stringify(returning.sent).includes(secret), false);
  returning.close(); spectator.close(); client.leave();
});
