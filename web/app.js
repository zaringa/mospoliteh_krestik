import {BrowserGame} from './browser-game.js';

const $ = id => document.getElementById(id);
const previewMode = new URL(location.href).searchParams.get('mode');
if (['cylinder','torus','cone','plane'].includes(previewMode)) $('mode').value = previewMode;
const modeName = mode => ({cylinder:'Цилиндр',torus:'Тор',cone:'Конус',plane:'Бесконечная плоскость'}[mode] || mode);
let state, busy = false, render3D = () => {}, noticeTimer;
let roomCode = new URL(location.href).searchParams.get('room');
const client = new BrowserGame({onState: next => {setRoom(next); loadHistory();}, onNotice: notice});
let me = client.me;
function notice(text) {
  $('notice').textContent = text; $('notice').hidden = false;
  clearTimeout(noticeTimer); noticeTimer = setTimeout(() => $('notice').hidden = true, 7000);
}
async function copyInvitation() {
  const url = new URL(location.pathname, location.origin);
  if (state && !state.local) url.searchParams.set('room', state.code);
  try { await navigator.clipboard.writeText(url.href); notice('Ссылка скопирована'); }
  catch { notice('Скопируй ссылку из адресной строки браузера'); }
}
async function action(fn) {
  if (busy) return;
  busy = true; render();
  try { await fn(); } catch (e) { notice(e.message); }
  finally { busy = false; render(); }
}
function setRoom(next) {
  state = next; roomCode = next.local ? null : next.code;
  const url = new URL(location.href);
  if (roomCode) url.searchParams.set('room', roomCode); else url.searchParams.delete('room');
  history.replaceState(null, '', url); render();
}
function canMove() {
  return me && state?.connected && state.players.O?.online && state.game.status === 'playing' &&
    (state.local || state.role === state.game.turn) && !busy;
}
async function move(cell) {
  if (!canMove()) return;
  const plane = state.game.mode === 'plane';
  if (plane ? state.game.board[`${cell.x},${cell.y}`] : state.game.board[cell] !== '.') return;
  await action(() => client.move({... (plane ? cell : {cell}), game_id:state.game.id, move_number:state.game.move_number}));
}
function render() {
  $('identity').textContent = me ? me.name : 'Гость';
  $('login-panel').hidden = !!me; $('lobby').hidden = !me || !!state; $('room').hidden = !me || !state;
  const mode = state?.game.mode || $('mode').value;
  const board = state?.game.board || (mode === 'plane' ? {} : '.'.repeat(9));
  if (state) {
    const g = state.game;
    $('room-label').textContent = state.local ? '02 / ИГРА ВДВОЁМ' : '02 / КОМНАТА';
    $('room-code').textContent = state.code;
    $('role').textContent = state.local ? 'X + O' : state.role === 'spectator' ? 'Наблюдатель' : `Ты — ${state.role}`;
    $('room-mode').textContent = g.mode === 'plane' ? 'Бесконечная плоскость · три в ряд' : `${modeName(g.mode)} · 3 × 3 · три в ряд`;
    $('status').textContent = !state.connected ? 'Связь с комнатой потеряна' : !state.players.O ? 'Ждём второго игрока' :
      g.status === 'finished' ? (g.winner === 'draw' ? 'Ничья' : `Победа ${g.winner}`) :
      !state.players.O.online ? 'Ждём возвращения игрока O' : `Ход ${g.turn}${!state.local && state.role === g.turn ? ' — твой ход' : ''}`;
    $('players').replaceChildren(...['X','O'].map(mark => {
      const row = document.createElement('div'); row.className = 'player';
      const symbol = document.createElement('span'); symbol.className = 'mark'; symbol.textContent = mark;
      const name = document.createElement('span'), player = state.players[mark];
      name.textContent = player ? player.name + (player.online ? '' : ' · не в сети') : 'Ожидаем подключения…';
      row.append(symbol, name); return row;
    }));
    $('copy').hidden = state.local;
    $('rematch').hidden = !(state.canRematch && g.status === 'finished'); $('rematch').disabled = busy;
    $('reconnect').hidden = state.local || state.role === 'X' || state.connected; $('reconnect').disabled = busy;
    $('room-hint').textContent = state.local ? 'Ходите по очереди на этом устройстве.' :
      'Создатель должен держать эту страницу открытой. Если он закроет её, комната станет недоступна.';
  }
  $('focus-last').hidden = mode !== 'plane';
  $('camera-help').textContent = mode === 'plane' ? 'ЛКМ — вращать · ПКМ или два пальца — перемещать · Прокрутка — масштаб' : 'Потяни, чтобы вращать · Прокрути для масштаба';
  for (const id of ['create', 'local-create', 'mode']) $(id).disabled = busy;
  $('login').querySelector('button').disabled = busy;
  $('join').querySelector('button').disabled = busy;
  $('connecting').hidden = !busy;
  render3D(board, state?.game.winning_line || [], mode);
}
$('login').onsubmit = e => {
  e.preventDefault();
  action(async () => {me = client.login($('name').value); if (roomCode) await client.join(roomCode); loadHistory();});
};
$('mode').onchange = () => {
  $('mode-hint').textContent = {
    cylinder:'Три в ряд. Края соединены вокруг цилиндра.',
    torus:'Три в ряд. По 3 клетки вокруг сечения и вдоль кольца; оба направления замкнуты.',
    cone:'Три в ряд. Поле на боковой поверхности: верхние клетки меньше нижних, основание неигровое.',
    plane:'Поле без краёв. Ставь знаки в любые клетки; побеждают три подряд по горизонтали, вертикали или диагонали.'
  }[$('mode').value]; render();
};
$('local-create').onclick = () => action(() => client.createLocal($('mode').value, $('second-name').value));
$('create').onclick = () => action(() => client.createOnline($('mode').value));
$('join').onsubmit = e => {e.preventDefault(); action(() => client.join($('code').value));};
$('leave').onclick = () => {
  client.leave(); state = null; roomCode = null;
  const url = new URL(location.href); url.searchParams.delete('room'); history.replaceState(null, '', url); render();
};
$('rematch').onclick = () => action(() => client.rematch());
$('reconnect').onclick = () => action(() => client.join(roomCode));
$('copy').onclick = copyInvitation;
function loadHistory() {
  if (!me) return;
  const games = client.history(); $('history').replaceChildren();
  if (!games.length) {$('history').textContent = 'Здесь появятся сыгранные партии.'; return;}
  for (const g of games) {
    const row = document.createElement('div'); row.className = 'history-row';
    row.textContent = `${modeName(g.mode)} · ${g.x_name} × ${g.o_name || '…'} · ${g.room} · ${g.status === 'playing' ? 'Не завершена' : g.winner === 'draw' ? 'Ничья' : 'Победа '+g.winner}`;
    $('history').append(row);
  }
}
$('history-refresh').onclick = loadHistory;
window.addEventListener('pagehide', () => client.leave());
async function init3D() {
  const [THREE,{OrbitControls}]=await Promise.all([import('three'),import('three/addons/OrbitControls.js')]);
  const container=$('scene'),scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(38,1,.1,1000);
  const renderer=new THREE.WebGLRenderer({antialias:true,alpha:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));container.append(renderer.domElement);
  camera.position.set(4.8,3.2,6.6);const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.enablePan=false;controls.minDistance=4;controls.maxDistance=12;controls.minPolarAngle=.35;controls.maxPolarAngle=Math.PI-.35;
  const reset=()=>{camera.position.set(...(activeMode==='plane'?[7,11,12]:[4.8,3.2,6.6]));if(activeMode==='torus')camera.position.multiplyScalar(1.2);controls.target.set(0,0,0);controls.update();};$('reset-view').onclick=reset;
  scene.add(new THREE.HemisphereLight(0xe4d4ff,0x100918,2.5));const light=new THREE.DirectionalLight(0xffffff,3);light.position.set(4,6,5);scene.add(light);
  let core, cells=[], textures=[], canvases=[], activeMode, activeCols, previous='';
  const boardGroup=new THREE.Group(),planeMarks=new THREE.Group();scene.add(boardGroup,planeMarks);
  const hitPlane=new THREE.Plane(new THREE.Vector3(0,1,0),0);
  let infiniteGrid, hover, lastPlaneCell;
  const planePoint=new THREE.Vector3();
  const disposeGroup=group=>{group.traverse(obj=>{obj.geometry?.dispose();if(obj.material){obj.material.map?.dispose();obj.material.dispose();}});group.clear();};
  // A curved rectangular patch: u runs around the main ring, v around its tube.
  function torusPatch(row,col,cols=3) {
    const positions=[],normals=[],uvs=[],indices=[],segments=32;
    for(let j=0;j<=segments;j++)for(let i=0;i<=segments;i++){
      const u=(col+i/segments)*Math.PI*2/cols;
      const v=(row+j/segments)*Math.PI*2/3;
      const cu=Math.cos(u),su=Math.sin(u),cv=Math.cos(v),sv=Math.sin(v);
      positions.push((1.7+.65*cv)*cu,.65*sv,(1.7+.65*cv)*su);
      normals.push(cv*cu,sv,cv*su);uvs.push(i/segments,1-j/segments);
    }
    for(let j=0;j<segments;j++)for(let i=0;i<segments;i++){
      const a=j*(segments+1)+i,b=a+1,c=a+segments+1,d=c+1;
      indices.push(a,c,b,b,c,d);
    }
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));
    geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
    geometry.setIndex(indices);return geometry;
  }
  function sidePatch(mode,row,col) {
    if(mode!=='cone')return new THREE.CylinderGeometry(1.2,1.2,.94,48,1,true,col*2*Math.PI/3+.025,2*Math.PI/3-.05).translate(0,1-row,0);
    // Cut the same cone into three horizontal bands, then three angular sectors.
    const top=1.5-row-(row===0?0:.03),bottom=.5-row+.03;
    const geometry=new THREE.CylinderGeometry((1.5-top)/2,(1.5-bottom)/2,top-bottom,48,1,true,col*2*Math.PI/3+.025,2*Math.PI/3-.05);
    return geometry.translate(0,(top+bottom)/2,0);
  }
  function gridLine(points,closed=false) {
    const path=new THREE.CatmullRomCurve3(points,closed);
    const line=new THREE.Mesh(new THREE.TubeGeometry(path,Math.max(8,points.length*2),.012,6,closed),new THREE.MeshBasicMaterial({color:0xb781f2}));
    line.raycast=()=>{};boardGroup.add(line);
  }
  function torusPoint(u,v,r=.658){
    return new THREE.Vector3((1.7+r*Math.cos(v))*Math.cos(u),r*Math.sin(v),(1.7+r*Math.cos(v))*Math.sin(u));
  }
  function addGrid(mode,cols){
    if(mode==='torus'){
      for(let col=0;col<cols;col++)gridLine(Array.from({length:128},(_,k)=>torusPoint(col*2*Math.PI/cols,k*2*Math.PI/128)),true);
      for(let row=0;row<3;row++)gridLine(Array.from({length:128},(_,k)=>torusPoint(k*2*Math.PI/128,row*2*Math.PI/3)),true);
    }else if(mode==='cone'){
      for(const y of [.5,-.5,-1.5]){
        const r=(1.5-y)/2+.008;
        gridLine(Array.from({length:128},(_,k)=>new THREE.Vector3(r*Math.sin(k*2*Math.PI/128),y,r*Math.cos(k*2*Math.PI/128))),true);
      }
      for(let col=0;col<3;col++){
        const angle=col*2*Math.PI/3;
        gridLine(Array.from({length:4},(_,k)=>new THREE.Vector3(k*.503*Math.sin(angle),1.5-k,k*.503*Math.cos(angle))));
      }
    }
  }
  function buildPlane(){
    // Screen-space ray/plane intersection: the grid has no mesh edges or chunks.
    const material=new THREE.ShaderMaterial({
      uniforms:{inverseVP:{value:new THREE.Matrix4()},viewProjection:{value:new THREE.Matrix4()},eye:{value:new THREE.Vector3()}},
      vertexShader:`varying vec2 ndc;void main(){ndc=position.xy;gl_Position=vec4(position.xy,0.,1.);}`,
      fragmentShader:`
        varying vec2 ndc;
        uniform mat4 inverseVP;uniform mat4 viewProjection;uniform vec3 eye;
        void main(){
          vec4 a=inverseVP*vec4(ndc,-1.,1.);a/=a.w;
          vec4 b=inverseVP*vec4(ndc,1.,1.);b/=b.w;
          vec3 direction=normalize(b.xyz-a.xyz);
          if(abs(direction.y)<0.00001)discard;
          float t=-a.y/direction.y;if(t<0.)discard;
          vec3 world=a.xyz+direction*t;
          vec4 clip=viewProjection*vec4(world,1.);
          float depth=clip.z/clip.w*.5+.5;if(depth<0.||depth>1.)discard;
          gl_FragDepth=depth;
          vec2 width=max(fwidth(world.xz),vec2(.0001));
          vec2 line=abs(fract(world.xz-.5)-.5)/width;
          float grid=1.-min(min(line.x,line.y),1.);
          float fade=exp(-length(world.xz-eye.xz)*.018);
          vec3 color=mix(vec3(.045,.025,.065),vec3(.43,.23,.62),grid*.8);
          gl_FragColor=vec4(mix(vec3(.035,.02,.05),color,fade),1.);
        }`
    });
    infiniteGrid=new THREE.Mesh(new THREE.PlaneGeometry(2,2),material);
    infiniteGrid.frustumCulled=false;infiniteGrid.renderOrder=-1;infiniteGrid.raycast=()=>{};boardGroup.add(infiniteGrid);
    hover=new THREE.Mesh(new THREE.PlaneGeometry(.96,.96),new THREE.MeshBasicMaterial({color:0xac71f0,transparent:true,opacity:.28,depthWrite:false}));
    hover.rotation.x=-Math.PI/2;hover.position.y=.012;hover.visible=false;hover.raycast=()=>{};boardGroup.add(hover);
  }
  function drawPlane(board,winning){
    disposeGroup(planeMarks);lastPlaneCell=null;
    const wins=new Set(winning.map(cell=>cell.join(',')));
    for(const [key,mark] of Object.entries(board)){
      const [x,y]=key.split(',').map(Number);lastPlaneCell={x,y};
      const group=new THREE.Group();group.position.set(x+.5,0,y+.5);
      const material=new THREE.MeshBasicMaterial({color:mark==='X'?0xad70ff:0xe5d2ff});
      if(mark==='X'){
        for(const sign of [-1,1]){
          const path=new THREE.LineCurve3(new THREE.Vector3(-.28,.05,-.28*sign),new THREE.Vector3(.28,.05,.28*sign));
          group.add(new THREE.Mesh(new THREE.TubeGeometry(path,1,.045,8,false),material.clone()));
        }
        material.dispose();
      }else{
        const ring=new THREE.Mesh(new THREE.TorusGeometry(.3,.045,8,48),material);
        ring.rotation.x=Math.PI/2;ring.position.y=.05;group.add(ring);
      }
      if(wins.has(key)){
        const tile=new THREE.Mesh(new THREE.PlaneGeometry(.94,.94),new THREE.MeshBasicMaterial({color:0xa563f2,transparent:true,opacity:.45,depthWrite:false}));
        tile.rotation.x=-Math.PI/2;tile.position.y=.008;group.add(tile);
      }
      planeMarks.add(group);
    }
  }
  $('focus-last').onclick=()=>{
    if(!lastPlaneCell)return;
    const target=new THREE.Vector3(lastPlaneCell.x+.5,0,lastPlaneCell.y+.5);
    const offset=camera.position.clone().sub(controls.target);controls.target.copy(target);camera.position.copy(target).add(offset);controls.update();
  };
  function buildBoard(mode,cols=3) {
    disposeGroup(boardGroup);disposeGroup(planeMarks);infiniteGrid=null;hover=null;lastPlaneCell=null;cells=[];textures=[];canvases=[];previous='';activeMode=mode;activeCols=cols;
    const plane=mode==='plane';controls.enablePan=plane;controls.screenSpacePanning=false;
    controls.minDistance=plane?3:4;controls.maxDistance=plane?100:12;controls.maxPolarAngle=plane?Math.PI/2-.12:Math.PI-.35;
    if(plane){buildPlane();reset();return;}
    const torus=mode==='torus',cone=mode==='cone';
    core=new THREE.Mesh(torus?new THREE.TorusGeometry(1.7,.62,48,128):(cone?new THREE.ConeGeometry(1.48,3,96,1,true):new THREE.CylinderGeometry(1.17,1.17,2.94,96)),new THREE.MeshStandardMaterial({color:0x16101e,roughness:.45,metalness:.3}));
    if(torus)core.rotation.x=Math.PI/2;boardGroup.add(core);
    if(cone){
      const base=new THREE.Mesh(new THREE.CircleGeometry(1.5,96),new THREE.MeshStandardMaterial({color:0x120a1c,roughness:.65,side:THREE.DoubleSide}));
      base.rotation.x=Math.PI/2;base.position.y=-1.5;boardGroup.add(base);
    }
    for(let row=0;row<3;row++)for(let col=0;col<cols;col++){
      const canvas=document.createElement('canvas');canvas.width=512;canvas.height=256;
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
      const geometry=torus?torusPatch(row,col,cols):sidePatch(mode,row,col);
      const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({map:texture,roughness:.68,metalness:.12}));
      mesh.userData.cell=row*cols+col;boardGroup.add(mesh);cells.push(mesh);textures.push(texture);canvases.push(canvas);
    }
    if(!torus && !cone)for(const y of [-1.51,1.51]){
      const ring=new THREE.Mesh(new THREE.TorusGeometry(cone?1.49:1.18,.025,12,96),new THREE.MeshStandardMaterial({color:0xa56aff,metalness:.5,roughness:.4}));ring.rotation.x=Math.PI/2;ring.position.y=y;boardGroup.add(ring);
    }
    addGrid(mode,cols);
    controls.minDistance=torus?5.5:4;
    reset();
  }
  render3D=(board,winning,mode)=>{
    const cols=mode==='plane'?0:board.length/3;
    if(mode!==activeMode || cols!==activeCols)buildBoard(mode,cols);
    if(hover && !canMove())hover.visible=false;
    const key=mode==='plane'?JSON.stringify([board,winning]):board+winning.join(',');if(key===previous)return;previous=key;
    if(mode==='plane'){drawPlane(board,winning);return;}
    canvases.forEach((c,i)=>{const ctx=c.getContext('2d');ctx.fillStyle=winning.includes(i)?'#68368f':(['#352146','#2c1c3d','#241633'][Math.floor(i/activeCols)]);ctx.fillRect(0,0,512,256);const mark=board[i];ctx.strokeStyle=mark==='O'?'#e5d2ff':'#ad70ff';ctx.lineWidth=13;ctx.lineCap='round';ctx.beginPath();if(mark==='X'){ctx.moveTo(213,66);ctx.lineTo(299,190);ctx.moveTo(299,66);ctx.lineTo(213,190);}else if(mark==='O'){ctx.ellipse(256,128,53,65,0,0,Math.PI*2);}ctx.stroke();textures[i].needsUpdate=true;});
  };
  render();
  const ray=new THREE.Raycaster(),pointer=new THREE.Vector2();let start;
  function pointAt(event){
    const rect=renderer.domElement.getBoundingClientRect();pointer.set((event.clientX-rect.left)/rect.width*2-1,-(event.clientY-rect.top)/rect.height*2+1);ray.setFromCamera(pointer,camera);
    return ray.ray.intersectPlane(hitPlane,planePoint);
  }
  let activePointers=new Set(),gesture=false;
  renderer.domElement.addEventListener('pointerdown',e=>{
    activePointers.add(e.pointerId);if(activePointers.size>1)gesture=true;
    start={x:e.clientX,y:e.clientY,time:performance.now(),button:e.button};
  });
  renderer.domElement.addEventListener('pointermove',e=>{
    if(start && Math.hypot(e.clientX-start.x,e.clientY-start.y)>6)gesture=true;
    if(activeMode==='plane' && hover){
      const point=pointAt(e);hover.visible=!!point && canMove();
      if(point)hover.position.set(Math.floor(point.x)+.5,.012,Math.floor(point.z)+.5);
    }
  });
  renderer.domElement.addEventListener('pointerleave',()=>{if(hover)hover.visible=false;});
  renderer.domElement.addEventListener('pointercancel',e=>{activePointers.delete(e.pointerId);gesture=true;start=null;});
  renderer.domElement.addEventListener('pointerup',e=>{
    activePointers.delete(e.pointerId);
    const click=start && !gesture && start.button===0 && Math.hypot(e.clientX-start.x,e.clientY-start.y)<=6 && performance.now()-start.time<=500;
    if(!activePointers.size){start=null;gesture=false;}
    if(!click)return;
    if(activeMode==='plane'){
      const point=pointAt(e);if(point)move({x:Math.floor(point.x),y:Math.floor(point.z)});
    }else{
      pointAt(e);const hit=ray.intersectObjects(boardGroup.children)[0];if(hit && hit.object.userData.cell!==undefined)move(hit.object.userData.cell);
    }
  });
  new ResizeObserver(()=>{const w=container.clientWidth,h=container.clientHeight;renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();}).observe(container);
  renderer.setAnimationLoop(()=>{
    controls.update();
    if(infiniteGrid){
      camera.updateMatrixWorld();const vp=infiniteGrid.material.uniforms.viewProjection.value;
      vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      infiniteGrid.material.uniforms.inverseVP.value.copy(vp).invert();infiniteGrid.material.uniforms.eye.value.copy(camera.position);
    }
    renderer.render(scene,camera);
  });
}
$('scene-retry').onclick=()=>location.reload();
$('mode').dispatchEvent(new Event('change'));
const slowSceneTimer=setTimeout(()=>{$('scene-message').textContent='3D-поле ещё загружается. На медленном соединении это может занять немного времени.';},8000);
init3D().then(()=>{
  clearTimeout(slowSceneTimer);$('scene-status').hidden=true;
}).catch(error=>{
  clearTimeout(slowSceneTimer);console.error('Не удалось загрузить 3D-поле:',error);
  $('scene').replaceChildren();$('scene-status').classList.add('failed');
  $('scene-message').textContent=/webgl/i.test(error.message)?'Браузер не смог включить 3D. Проверь аппаратное ускорение или открой игру в другом браузере.':'Не удалось загрузить 3D-поле. Проверь подключение и обнови страницу.';
  $('scene-retry').hidden=false;
});
render(); loadHistory();
if (me && roomCode) action(() => client.join(roomCode));
