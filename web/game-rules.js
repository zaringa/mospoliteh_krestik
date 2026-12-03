export const MODES = ['cylinder', 'torus', 'cone', 'plane'];

export function newGame(mode, id = crypto.randomUUID()) {
  if (!MODES.includes(mode)) throw new Error('Неизвестная фигура поля');
  return {id, mode, board: mode === 'plane' ? {} : '.........', turn: 'X',
    status: 'playing', winner: null, winning_line: [], move_number: 0};
}

export function winningLines(mode) {
  const lines = new Map();
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
        if (mode !== 'torus' && dr && row !== 0) continue;
        const line = Array.from({length: 3}, (_, k) =>
          ((row + dr * k) % 3) * 3 + ((col + dc * k) % 3 + 3) % 3).sort((a, b) => a - b);
        lines.set(line.join(','), line);
      }
    }
  }
  return [...lines.values()];
}

export function playMove(game, mark, move) {
  if (!move || typeof move !== 'object') throw new Error('Некорректный ход');
  if (mark !== 'X' && mark !== 'O') throw new Error('Наблюдатели не делают ходов');
  if (game.status !== 'playing') throw new Error('Партия уже завершена');
  if (move.game_id !== game.id || move.move_number !== game.move_number) {
    throw new Error('Поле обновилось. Сделай ход ещё раз');
  }
  if (mark !== game.turn) throw new Error('Сейчас ход другого игрока');
  const next = {...game, winning_line: [], move_number: game.move_number + 1};
  if (game.mode === 'plane') {
    const {x, y} = move;
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) throw new Error('Некорректная клетка');
    const key = `${x},${y}`;
    if (Object.hasOwn(game.board, key)) throw new Error('Эта клетка уже занята');
    next.board = {...game.board, [key]: mark};
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      for (const offset of [-2, -1, 0]) {
        const line = Array.from({length: 3}, (_, k) => [x + (offset + k) * dx, y + (offset + k) * dy]);
        if (line.every(([cx, cy]) => Number.isSafeInteger(cx) && Number.isSafeInteger(cy) && next.board[`${cx},${cy}`] === mark)) {
          next.winner = mark;
          next.winning_line = line;
          break;
        }
      }
      if (next.winner) break;
    }
  } else {
    const {cell} = move;
    if (!Number.isInteger(cell) || cell < 0 || cell > 8) throw new Error('Некорректная клетка');
    if (game.board[cell] !== '.') throw new Error('Эта клетка уже занята');
    next.board = game.board.slice(0, cell) + mark + game.board.slice(cell + 1);
    next.winning_line = winningLines(game.mode).find(line => line.every(i => next.board[i] === mark)) || [];
    if (next.winning_line.length) next.winner = mark;
    else if (!next.board.includes('.')) next.winner = 'draw';
  }
  next.turn = mark === 'X' ? 'O' : 'X';
  if (next.winner) next.status = 'finished';
  return next;
}
