import {newGame, playMove} from './game-rules.js';

const PREFIX = 'mospoliteh-xo-v1-';
const copy = value => structuredClone(value);
function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* The game also works without storage. */ }
}
function cleanName(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Введи имя игрока');
  return value.trim().slice(0, 24);
}
let peerLibrary;
function loadPeer() {
  if (!peerLibrary) peerLibrary = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('./vendor/peerjs.min.js', import.meta.url).href;
    script.onload = () => resolve(window.Peer);
    script.onerror = () => { peerLibrary = null; script.remove(); reject(new Error('Не удалось загрузить онлайн-режим. Попробуй ещё раз')); };
    document.head.append(script);
  });
  return peerLibrary;
}

export class BrowserGame {
  constructor({onState = () => {}, onNotice = () => {}} = {}) {
    this.onState = onState;
    this.onNotice = onNotice;
    const profile = read('orbit-pages-profile', null);
    this.me = profile && typeof profile.name === 'string' && typeof profile.id === 'string' ? profile : null;
    this.state = null;
    this.peer = null;
    this.connections = new Map();
    this.pending = new Map();
    this.generation = 0;
  }

  login(name) {
    this.me = {id: this.me?.id || crypto.randomUUID(), name: cleanName(name)};
    save('orbit-pages-profile', this.me);
    return this.me;
  }

  history() {
    const value = read('orbit-pages-history', []);
    return Array.isArray(value) ? value.slice(0, 30) : [];
  }

  update(state) {
    this.state = copy(state);
    const entry = {...copy(state.game), room: state.local ? 'Вдвоём' : state.code,
      x_name: state.players.X.name, o_name: state.players.O?.name || null};
    save('orbit-pages-history', [entry, ...this.history().filter(g => g.id !== entry.id)].slice(0, 30));
    this.onState(copy(this.state));
    return copy(this.state);
  }

  leave() {
    this.generation++;
    clearInterval(this.heartbeat);
    const peer = this.peer;
    this.peer = null;
    this.state = null;
    this.room = null;
    this.host = false;
    this.hostConnection = null;
    for (const info of this.connections.values()) clearInterval(info.heartbeat);
    this.connections.clear();
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(new Error('Комната закрыта')); }
    this.pending.clear();
    peer?.destroy();
  }

  createLocal(mode, otherName) {
    if (!this.me) throw new Error('Сначала введи своё имя');
    this.leave();
    this.host = true;
    this.room = {code: '', local: true, players: {X: {name: this.me.name, online: true},
      O: {name: cleanName(otherName || 'Игрок O'), online: true}}, game: newGame(mode)};
    return this.publish();
  }

  async openPeer(id) {
    const generation = this.generation;
    const Peer = await loadPeer();
    if (generation !== this.generation) throw new Error('Подключение отменено');
    // Generate guest IDs locally instead of depending on a separate HTTP request.
    const peer = new Peer(id || PREFIX + 'guest-' + crypto.randomUUID(), {debug: 0});
    this.peer = peer;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Онлайн-сервис не отвечает. Попробуй позже или выбери игру на одном устройстве')), 15000);
      peer.once('open', () => { clearTimeout(timer); resolve(); });
      peer.once('error', error => {
        clearTimeout(timer);
        reject(new Error(error.type === 'unavailable-id' ? 'Код комнаты уже занят. Создай комнату ещё раз' : 'Не удалось подключиться к онлайн-сервису. Попробуй позже'));
      });
    }).catch(error => { if (this.peer === peer) this.leave(); throw error; });
    peer.on('error', error => {
      if (this.peer !== peer) return;
      if (error.type === 'peer-unavailable') this.onNotice('Комната не найдена. Проверь код и убедись, что создатель держит страницу открытой');
    });
    peer.on('disconnected', () => {
      if (this.peer === peer && !peer.destroyed) {
        this.onNotice('Связь с сервисом подключения прервалась. Восстанавливаем её…');
        peer.reconnect();
      }
    });
    return peer;
  }

  async createOnline(mode) {
    if (!this.me) throw new Error('Сначала введи своё имя');
    this.leave();
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const code = [...crypto.getRandomValues(new Uint8Array(8))].map(n => alphabet[n % alphabet.length]).join('');
    const game = newGame(mode);
    const peer = await this.openPeer(PREFIX + code);
    this.host = true;
    this.room = {code, local: false, players: {X: {name: this.me.name, online: true}, O: null}, game};
    this.guestKey = null;
    peer.on('connection', connection => {
      if (this.peer === peer) this.accept(connection);
      else connection.close();
    });
    return this.publish();
  }

  accept(connection) {
    if (this.connections.size >= 24) { connection.close(); return; }
    const info = {connection, role: null, lastSeen: Date.now()};
    this.connections.set(connection, info);
    const timer = setTimeout(() => { if (!info.role) connection.close(); }, 12000);
    connection.on('data', message => {
      if (!this.room || !this.connections.has(connection)) return;
      if (!message || typeof message !== 'object' || Array.isArray(message)) return;
      info.lastSeen = Date.now();
      try {
        if (!info.role) {
          if (message.type !== 'hello' || message.version !== 1) throw new Error('Обнови страницу игры');
          const name = cleanName(message.name);
          if (typeof message.key !== 'string' || message.key.length < 20 || message.key.length > 128) throw new Error('Некорректное подключение');
          clearTimeout(timer);
          if (!this.guestKey || message.key === this.guestKey) {
            this.guestKey = message.key;
            for (const previous of this.connections.values()) {
              if (previous !== info && previous.role === 'O') { previous.role = null; previous.connection.close(); }
            }
            info.role = 'O';
            this.room.players.O = {name, online: true};
          } else info.role = 'spectator';
          info.heartbeat = setInterval(() => {
            if (Date.now() - info.lastSeen > 12000) connection.close();
            else if (connection.open) connection.send({type: 'ping'});
          }, 3000);
          this.publish();
          return;
        }
        if (message.type === 'pong') return;
        if (message.type !== 'move') throw new Error('Недоступное действие');
        this.apply(info.role, message.move);
        this.publish(connection, message.requestId);
      } catch (error) {
        if (connection.open) connection.send({type: 'error', requestId: message.requestId, message: error.message});
      }
    });
    const closed = () => {
      clearTimeout(timer);
      clearInterval(info.heartbeat);
      if (!this.connections.delete(connection) || !this.room) return;
      if (info.role === 'O') this.room.players.O.online = false;
      this.publish();
    };
    connection.on('close', closed);
    connection.on('error', closed);
  }

  snapshot(role) {
    return {...copy(this.room), role: this.room.local ? 'local' : role, connected: true,
      canRematch: this.room.local || role === 'X'};
  }

  publish(ackConnection, requestId) {
    for (const {connection, role} of this.connections.values()) {
      if (role && connection.open) connection.send({type: 'state', state: this.snapshot(role),
        ...(connection === ackConnection ? {requestId} : {})});
    }
    return this.update(this.snapshot('X'));
  }

  async join(code) {
    if (!this.me) throw new Error('Сначала введи своё имя');
    code = code.trim().toUpperCase();
    if (!/^[A-Z2-9]{8}$/.test(code)) throw new Error('Код комнаты состоит из 8 букв и цифр');
    this.leave();
    const peer = await this.openPeer();
    const connection = peer.connect(PREFIX + code, {reliable: true, serialization: 'json'});
    this.hostConnection = connection;
    const keyName = 'orbit-pages-seat-' + code;
    let key = read(keyName, null);
    if (typeof key !== 'string') { key = crypto.randomUUID(); save(keyName, key); }
    return new Promise((resolve, reject) => {
      let joined = false;
      let lastSeen = Date.now();
      const timer = setTimeout(() => fail(new Error('Не удалось войти. Проверь код и попроси создателя оставить комнату открытой')), 20000);
      const fail = error => {
        clearTimeout(timer);
        if (!joined) { if (this.peer === peer) this.leave(); reject(error); }
      };
      connection.on('open', () => connection.send({type: 'hello', version: 1, name: this.me.name, key}));
      connection.on('data', message => {
        if (this.peer !== peer || !message || typeof message !== 'object') return;
        lastSeen = Date.now();
        if (message.type === 'ping') { if (connection.open) connection.send({type: 'pong'}); return; }
        if (message.type === 'state' && message.state?.code === code && message.state.game && message.state.players?.X &&
          ['X', 'O', 'spectator'].includes(message.state.role)) {
          if (!joined) this.heartbeat = setInterval(() => {
            if (Date.now() - lastSeen > 12000) { closed(); connection.close(); }
          }, 3000);
          joined = true; clearTimeout(timer);
          this.update(message.state);
          resolve(copy(this.state));
          const pending = this.pending.get(message.requestId);
          if (pending) { clearTimeout(pending.timer); this.pending.delete(message.requestId); pending.resolve(copy(this.state)); }
        } else if (message.type === 'error') {
          const error = new Error(typeof message.message === 'string' ? message.message : 'Ход не принят');
          const pending = this.pending.get(message.requestId);
          if (pending) { clearTimeout(pending.timer); this.pending.delete(message.requestId); pending.reject(error); }
          else if (!joined) fail(error);
          else this.onNotice(error.message);
        }
      });
      const closed = () => {
        if (this.peer !== peer) return;
        clearInterval(this.heartbeat);
        if (!joined) { fail(new Error('Комната недоступна. Проверь код и попроси создателя открыть игру')); return; }
        for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('Связь с комнатой потеряна')); }
        this.pending.clear();
        if (this.state) this.update({...this.state, connected: false});
      };
      connection.on('close', closed);
      connection.on('error', closed);
      peer.on('error', error => { if (error.type === 'peer-unavailable') fail(new Error('Комната не найдена. Проверь код и попроси создателя открыть игру')); });
    });
  }

  apply(role, move) {
    if (!this.room.players.O?.online) throw new Error('Дождись второго игрока');
    this.room.game = playMove(this.room.game, role === 'local' ? this.room.game.turn : role, move);
  }

  async move(move) {
    if (!this.state?.connected) throw new Error('Нет соединения с комнатой');
    if (this.host) {
      this.apply(this.room.local ? 'local' : 'X', move);
      return this.publish();
    }
    if (this.state.role !== 'O') throw new Error('Наблюдатели не делают ходов');
    if (!this.hostConnection?.open) throw new Error('Нет соединения с комнатой');
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error('Комната не ответила. Проверь соединение')); }, 8000);
      this.pending.set(requestId, {resolve, reject, timer});
      this.hostConnection.send({type: 'move', requestId, move});
    });
  }

  rematch() {
    if (!this.host || !this.room) throw new Error('Новую партию начинает создатель комнаты');
    if (this.room.game.status !== 'finished') throw new Error('Сначала закончи текущую партию');
    this.room.game = newGame(this.room.game.mode);
    return this.publish();
  }
}
