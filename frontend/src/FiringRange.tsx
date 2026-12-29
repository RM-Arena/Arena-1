import {Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject} from 'react';
import {Canvas, useFrame, useThree} from '@react-three/fiber';
import {Line, OrbitControls} from '@react-three/drei';
import * as THREE from 'three';
import type {OrbitControls as Controls} from 'three-stdlib';
import {Crosshair, Eraser, Pause, Repeat, Snail} from 'lucide-react';
import {BaseModel} from './ArenaScene';
import {CanvasLoading} from './CanvasLoading';
import {useRobotScene} from './customModels';
import {Effects, pulses} from './effects';
import {BASE_ASSETS, DETECTED_ABOVE, STEP, WALL_GAP, ballRadius, disperse, envelope, fly, shotsToDestroy, type BasePlate, type Flight, type Obstruction, type RangeModel, type Station, type Vec} from './ballistics';
import {PreviewBoundary} from './RobotPreview';
import {applyArmorNumber, armRig, gunRig, modelNumber, poseArm, poseGun, poseLegs, wheelRig} from './robotRig';
import {coneCoverage} from './spreadPreview';
import {cloneForTeam} from './teamMaterials';
import type {Frame, RenderFeed, Season, TeamId} from './types';

type View = 'shooter' | 'side' | 'target';
type Tally = {fired:number; landed:number; hits:number};
type Orders = {single:number};
const VIEWS: [View, string][] = [['shooter', '射手'], ['side', '侧面'], ['target', '靶面']];
const NONE: Tally = {fired:0, landed:0, hits:0};
const HIT = new THREE.Color('#5cf0b0'), MISS = new THREE.Color('#ff4d40'), FRESH = new THREE.Color('#ffffff');
const MARKS = 260, RAYS = 72, SLOW = 0.2;
// The swept cone reads well along the lane but hides the plate up close, so only some cameras draw it.
const CONE_LAYER = 1;
const LENS = 30;
const world = ([x, y, z]: Vec, out = new THREE.Vector3()) => out.set(x, z, y);

function ruled(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

// A lane marked in metres from the muzzle, ending at a backstop with a 10 cm grid.
function Lane({start, wall}: {start:number; wall:number}) {
  const {lane, grid} = useMemo(() => {
    // 128 px per metre. Distances face the shooter on the lane and the side camera on its near edge.
    const lane = ruled(4096, 320, ctx => {
      ctx.fillStyle = '#0c0d10';
      ctx.fillRect(0, 0, 4096, 320);
      ctx.fillStyle = '#17191d';
      ctx.fillRect(0, 0, 4096, 256);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let metre = 0; metre < 32; metre++) {
        const major = metre % 5 === 0, x = metre * 128;
        ctx.fillStyle = major ? '#8a8d94' : '#2b2f36';
        ctx.fillRect(x - (major ? 3 : 2), 0, major ? 6 : 4, 256);
        if (!major || !metre) continue;
        ctx.fillStyle = '#b4b5b9';
        ctx.font = '600 58px system-ui, sans-serif';
        ctx.fillText(metre + ' m', x, 293);
        ctx.save();
        ctx.translate(x + 56, 128);
        ctx.rotate(Math.PI / 2);
        ctx.font = '600 72px system-ui, sans-serif';
        ctx.fillText(metre + ' m', 0, 0);
        ctx.restore();
      }
      ctx.fillStyle = '#565a63';
      ctx.fillRect(0, 0, 4096, 6);
      ctx.fillRect(0, 250, 4096, 6);
    });
    const grid = ruled(512, 512, ctx => {
      ctx.fillStyle = '#16181c';
      ctx.fillRect(0, 0, 512, 512);
      for (let i = 0; i <= 10; i++) {
        ctx.fillStyle = i % 10 ? '#24272d' : '#43474f';
        const at = i * 51.2, weight = i % 10 ? 2 : 6;
        ctx.fillRect(at - weight / 2, 0, weight, 512);
        ctx.fillRect(0, at - weight / 2, 512, weight);
      }
    });
    grid.wrapS = grid.wrapT = THREE.RepeatWrapping;
    grid.repeat.set(60, 9);
    return {lane, grid};
  }, []);
  useEffect(() => () => { lane.dispose(); grid.dispose(); }, [lane, grid]);
  return <>
    <mesh rotation={[-Math.PI/2, 0, 0]} position={[wall/2, -0.012, 0]} receiveShadow>
      <planeGeometry args={[90, 60]}/><meshStandardMaterial color="#0c0d10" roughness={0.9}/>
    </mesh>
    <mesh rotation={[-Math.PI/2, 0, 0]} position={[start + 16, -0.004, 0.25]} receiveShadow>
      <planeGeometry args={[32, 2.5]}/><meshStandardMaterial map={lane} roughness={0.9}/>
    </mesh>
    <mesh rotation={[0, -Math.PI/2, 0]} position={[wall, 4.5, 0]} receiveShadow>
      <planeGeometry args={[60, 9]}/><meshStandardMaterial map={grid} roughness={0.85}/>
    </mesh>
  </>;
}

function Machine({model, team, x=0, heading=0, pitch=0, kick}: {
  model:RangeModel; team:TeamId; x?:number; heading?:number; pitch?:number; kick?:RefObject<number>;
}) {
  const scene = useRobotScene(model.asset);
  const asset = useMemo(() => cloneForTeam(scene, team), [scene, team]);
  const gun = useMemo(() => gunRig(asset), [asset]);
  const bore = useRef<number | null>(null), angle = useRef(pitch);
  useLayoutEffect(() => {
    const {wheels, legs} = wheelRig(asset), nominal = model.leg_nominal_m ?? 0.2;
    if (legs) poseLegs(legs, [nominal, nominal], wheels);
    [model.arm, model.arm2].forEach((arm, i) => {
      const rig = armRig(asset, i ? 'Aux_' : '');
      if (rig && arm) poseArm(rig, arm, arm.stowed);
    });
    asset.traverse(node => { if (node.name.startsWith('CarriedUnit_')) node.visible = false; });
    const restore = applyArmorNumber(asset, String(modelNumber(model.slot)));
    return () => {
      restore();
      asset.traverse(node => {
        if (node instanceof THREE.Mesh) for (const m of [node.material].flat()) m.dispose();
      });
    };
  }, [asset, model]);
  useFrame((_, dt) => {
    angle.current = THREE.MathUtils.damp(angle.current, pitch, 14, dt);
    poseGun(gun, 0, angle.current, 0, 0);
    if (gun.pitch && kick) {
      bore.current ??= gun.pitch.position.x;
      kick.current *= Math.exp(-22 * dt);
      gun.pitch.position.x = bore.current - kick.current;
    }
  });
  return <group position={[x, 0, 0]} rotation={[0, -heading, 0]}><primitive object={asset}/></group>;
}

// The surface swept by shots at the very edge of the cone, so gravity and drag bend it too.
function Envelope({station, spread, baseline}: {station:Station; spread:number; baseline:number}) {
  const {surface, ring, usual} = useMemo(() => {
    const rays = envelope(station, spread, RAYS), rows = 48;
    const points: number[] = [], index: number[] = [], p = new THREE.Vector3();
    rays.forEach((path, i) => {
      for (let j = 0; j < rows; j++) {
        points.push(...world(path[Math.round(j / (rows-1) * (path.length-1))], p));
        if (j === rows - 1) continue;
        const a = i * rows + j, b = (i + 1) % RAYS * rows + j;
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
    });
    const surface = new THREE.BufferGeometry();
    surface.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    surface.setIndex(index);
    const rim = (paths: Vec[][]) => [...paths, paths[0]].map(path => world(path.at(-1)!));
    return {surface, ring:rim(rays), usual:rim(envelope(station, baseline, RAYS))};
  }, [station, spread, baseline]);
  useEffect(() => () => surface.dispose(), [surface]);
  return <>
    <mesh geometry={surface} renderOrder={3} layers={CONE_LAYER}>
      <meshBasicMaterial color="#f4f2ed" transparent opacity={0.09} side={THREE.DoubleSide} depthWrite={false} blending={THREE.AdditiveBlending}/>
    </mesh>
    {spread > 0 && <Line points={ring} color="#f4f2ed" lineWidth={2} depthTest={false} transparent renderOrder={9}/>}
    {baseline !== spread && baseline > 0 &&
      <Line points={usual} color="#b4b5b9" lineWidth={1.3} dashed dashSize={0.018} gapSize={0.014} depthTest={false} transparent opacity={0.8} renderOrder={9}/>}
  </>;
}

type Mark = {point:THREE.Vector3; turn:THREE.Quaternion; hit:boolean; age:number};

// Runs the gun, plays every flight back and leaves a mark where it ended.
function Shooting({station, spread, extent, auto, slow, orders, kick, target, base, onTally}: {
  station:Station; spread:number; extent:number; auto:boolean; slow:boolean; orders:RefObject<Orders>;
  kick:RefObject<number>; target:RefObject<THREE.Group | null>; base:boolean; onTally:(tally:Tally)=>void;
}) {
  const {gun, pitch, plate} = station;
  const role = gun.caliber === 42 ? 'heavy' : 'infantry';
  const marks = useRef<THREE.InstancedMesh>(null);
  const run = useRef({clock:0, ready:0, serial:0, shots:[] as {id:number; age:number; flight:Flight}[],
    marks:[] as Mark[], next:0, tally:{...NONE}, shown:NONE, published:0});
  const feed = useRef<RenderFeed>({
    frame:null, previous:null, received:0, speed:1, paused:false, events:[], generation:'range', replay:true, alpha:1,
  });
  const dummy = useMemo(() => new THREE.Object3D(), []), colour = useMemo(() => new THREE.Color(), []);
  const obstruction = useMemo<Obstruction>(() => {
    const ray = new THREE.Raycaster(), from = new THREE.Vector3(), to = new THREE.Vector3();
    const visible = (node: THREE.Object3D | null): boolean => !node || node.visible && visible(node.parent);
    return (a, b) => {
      if (!target.current) return null;
      world(a, from);
      world(b, to).sub(from);
      ray.far = to.length();
      ray.set(from, to.normalize());
      const hit = ray.intersectObject(target.current, true).find(h => h.face && visible(h.object));
      if (!hit) return null;
      const n = hit.face!.normal.clone().transformDirection(hit.object.matrixWorld);
      if (n.dot(ray.ray.direction) > 0) n.negate();
      return {point:[hit.point.x, hit.point.z, hit.point.y], normal:[n.x, n.z, n.y]};
    };
  }, [target]);

  // Old marks belong to the old settings.
  useLayoutEffect(() => {
    const r = run.current;
    r.shots = [];
    r.marks = [];
    r.next = 0;
    r.tally = {...NONE};
    r.shown = NONE;
    if (marks.current) {
      marks.current.count = 0;
      marks.current.setColorAt(0, FRESH);
    }
    onTally(NONE);
  }, [station, spread, onTally]);

  useFrame((_, delta) => {
    const r = run.current, dt = Math.min(delta, 0.05) * (slow ? SLOW : 1);
    r.clock += dt;
    for (const shot of r.shots) shot.age += dt;
    const events: RenderFeed['events'] = [];
    if (!auto && !orders.current.single) r.ready = Math.max(r.ready, r.clock);
    while (r.ready <= r.clock && (auto || orders.current.single)) {
      if (!auto) orders.current.single--;
      const direction = disperse(pitch, spread, Math.random(), Math.random() * Math.PI * 2);
      const flight = fly(gun, pitch, direction, plate, obstruction), [x, y, z] = flight.path[0];
      r.shots.push({id:++r.serial, age:r.clock - r.ready, flight});
      r.tally.fired++;
      kick.current = gun.caliber === 42 ? 0.03 : 0.012;
      events.push({type:'shot', tick:0, id:String(r.serial), robot:'red-1', team:'red', role, x, y, z, muzzle_origin:true,
        angle:Math.atan2(direction[1], direction[0]), pitch:Math.asin(direction[2])});
      r.ready += gun.interval;
    }

    const mesh = marks.current;
    r.shots = r.shots.filter(({age, flight:{seconds, impact}}) => {
      if (age < seconds) return true;
      const normal = world(impact.normal), point = world(impact.point);
      // The base's model stands up to a few centimetres proud of the plate that the engine tests.
      const [x, y, z] = impact.point, [nx, ny, nz] = impact.normal, proud = 0.05;
      const skin = base && impact.kind === 'plate' && obstruction([x + nx * proud, y + ny * proud, z + nz * proud], impact.point);
      if (skin) world(skin.point, point);
      const mark = {
        point:point.addScaledVector(normal, 0.005), hit:impact.kind === 'plate', age:0,
        turn:new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal),
      };
      r.marks[r.next++ % MARKS] = mark;
      r.tally.landed++;
      if (mark.hit) r.tally.hits++;
      // The base blinks as in a match. The sparks and light of a full hit would bury the marks.
      if (mark.hit && base) pulses.set('base-blue', performance.now());
      return false;
    });
    if (mesh) {
      // A fresh mark flashes white, then settles at half the ball's width. The engine judges a hit by
      // the ball's centre, and smaller dots keep the pattern readable after hundreds of shots. A wide
      // spread is framed from farther away, so its dots grow with the frame.
      const size = Math.max(ballRadius(gun.caliber) / 2, extent * 0.011);
      r.marks.forEach((mark, i) => {
        if (mark.age > 0.3) return;
        const fresh = Math.max(0, 1 - mark.age / 0.25);
        mark.age += mark.age ? dt : 1e-6;
        dummy.position.copy(mark.point);
        dummy.quaternion.copy(mark.turn);
        dummy.scale.setScalar(size * (1 + 2.6 * fresh * fresh));
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, colour.copy(mark.hit ? HIT : MISS).lerp(FRESH, fresh));
        mesh.instanceMatrix.needsUpdate = mesh.instanceColor!.needsUpdate = true;
      });
      mesh.count = r.marks.length;
    }

    feed.current.events = events;
    feed.current.frame = {
      time:r.clock, dt:STEP, tick:0, arena:{name:'range', width:0, height:0, terrain:[], obstacles:[], zones:[]},
      robots:[{id:'red-1', team:'red', role, x:0, y:0, z:0, max_hp:0, alive:true}], bases:{},
      projectiles:r.shots.map(({id, age, flight:{path, seconds}}) => {
        const i = Math.min(path.length - 2, Math.floor(age / STEP)), span = i === path.length - 2 ? seconds - i * STEP : STEP;
        const a = path[i], b = path[i+1], t = Math.min(1, (age - i * STEP) / span);
        const at = (k: number) => a[k] + (b[k] - a[k]) * t, v = (k: number) => (b[k] - a[k]) / span;
        return {id, team:'red', source:'red-1', role, radius:ballRadius(gun.caliber), remaining:1, damage:0, x:at(0), y:at(1), z:at(2), vx:v(0), vy:v(1), vz:v(2)};
      }),
    } as unknown as Frame;

    // The tally is text on the page: ten updates a second are plenty.
    r.published += delta;
    if (r.published > 0.1 && (r.shown.fired !== r.tally.fired || r.shown.landed !== r.tally.landed)) {
      r.published = 0;
      r.shown = {...r.tally};
      onTally(r.shown);
    }
  });
  return <>
    <Effects feed={feed}/>
    <instancedMesh ref={marks} args={[undefined, undefined, MARKS]} frustumCulled={false} renderOrder={4}>
      <circleGeometry args={[1, 20]}/><meshBasicMaterial transparent opacity={0.92} depthWrite={false} toneMapped={false}/>
    </instancedMesh>
  </>;
}

// The first face looks back up the lane, and the large module only shows behind opened shells.
function TargetBase({x, open, season}: {x:number; open:boolean; season:Season}) {
  const feed = useRef<RenderFeed>({
    frame:null, previous:null, received:0, speed:1, paused:false, events:[], generation:'range', replay:true, alpha:1,
  });
  feed.current.frame = {arena:{width:0, height:0},
    bases:{blue:{x, y:0, z:0, hp:1, max_hp:1, radius:0.5, armor_open:open, armor_open_progress:open ? 1 : 0, yaw:Math.PI}}} as unknown as Frame;
  return <BaseModel team="blue" feed={feed} url={BASE_ASSETS[season]}/>;
}

// The close-up of the plate is worth a third of the lane; the lane behind a close-up is only a reminder.
// From the side it stands over the target, so it is smaller there too.
const insetWidth = (width: number, view: View) => view !== 'shooter'
  ? Math.min(240, Math.max(112, width * 0.24)) : Math.min(340, Math.max(132, width * 0.34));
const INSET_ASPECT = 1.35, INSET_MARGIN = 12;
// Share of the stage height that the figures and the fire buttons cover at the bottom. A phone stacks them.
const captionShare = (aspect: number) => aspect < 1 ? 0.29 : 0.17;

// Positions the camera and returns the point it orbits.
function place(camera: THREE.PerspectiveCamera, view: View, station: Station, extent: number, aspect: number, caption = 0) {
  const centre = world(station.plate.center), look = centre.clone();
  const lens = Math.tan(LENS * Math.PI / 360);
  camera.fov = LENS;
  if (view === 'shooter') {
    // Over the right shoulder, with the robot low on the left and the target near the middle.
    const back = 4 * Math.max(1, 1.5 / aspect), height = 1.1;
    camera.position.set(-back, height, 1.45);
    // Frame everything from the front wheels to the top of the arc, which is steep for 42 mm.
    const [arc] = envelope(station, 0, 1);
    const top = Math.max(...arc.map(([x, , z]) => Math.atan2(z - height, x + back))) + 0.05;
    const feet = -Math.atan2(height, back - 0.4) - 0.03, bottom = feet - (top - feet) * caption / (1 - caption);
    camera.fov = Math.max(LENS, (top - bottom) * 180 / Math.PI);
    look.y = height + (centre.x + back) * Math.tan(bottom + camera.fov * Math.PI / 360);
    look.sub(camera.position).setLength(back).add(camera.position);
  } else if (view === 'side') {
    const half = (centre.x + WALL_GAP + 1) / 2, distance = half / lens / aspect;
    look.set(half - 0.8, distance * lens * 0.42, 0);
    camera.position.set(look.x, look.y + distance * 0.05, distance);
  } else {
    const distance = extent / lens / Math.min(1, aspect);
    // The opened shells of a base leave only a narrow gap to look through.
    const side = station.plate.width > 0.2 ? 0.05 : 0.4;
    camera.position.copy(centre).add(new THREE.Vector3(-0.9, 0.26, side).multiplyScalar(distance));
  }
  camera.updateProjectionMatrix();
  camera.lookAt(look);
  if (view === 'target') camera.layers.disable(CONE_LAYER);
  else camera.layers.enable(CONE_LAYER);
  return look;
}

// Draws the chosen view, then the other end of the lane in the corner of the same canvas.
function Views({view, station, extent, reset}: {view:View; station:Station; extent:number; reset:number}) {
  const controls = useRef<Controls>(null), {camera, size} = useThree();
  const inset = useMemo(() => new THREE.PerspectiveCamera(LENS, INSET_ASPECT, 0.05, 160), []);
  const aspect = size.width / size.height;
  const framing = view === 'target' ? extent : 0;
  useLayoutEffect(() => {
    const look = place(camera as THREE.PerspectiveCamera, view, station, framing, aspect, captionShare(aspect));
    controls.current?.target.copy(look);
    controls.current?.update();
  }, [camera, view, station, framing, aspect, reset]);
  useLayoutEffect(() => {
    place(inset, view === 'target' ? 'shooter' : 'target', station, extent, INSET_ASPECT);
  }, [inset, view, station, extent]);
  useFrame(({gl, scene, size}) => {
    gl.shadowMap.autoUpdate = false;
    gl.shadowMap.needsUpdate = true;
    gl.setViewport(0, 0, size.width, size.height);
    gl.render(scene, camera);
    const w = insetWidth(size.width, view), h = w / INSET_ASPECT;
    const x = size.width - w - INSET_MARGIN, y = size.height - h - INSET_MARGIN;
    gl.setViewport(x, y, w, h);
    gl.setScissor(x, y, w, h);
    gl.setScissorTest(true);
    gl.render(scene, inset);
    gl.setScissorTest(false);
    gl.setViewport(0, 0, size.width, size.height);
  }, 1);
  return <OrbitControls ref={controls} makeDefault enablePan={false} minDistance={0.4} maxDistance={60} maxPolarAngle={Math.PI * 0.495}/>;
}

function Lights({wall}: {wall:number}) {
  const sun = useRef<THREE.DirectionalLight>(null), half = wall / 2 + 1.5;
  useLayoutEffect(() => {
    const light = sun.current!, box = light.shadow.camera;
    light.target.position.set(wall / 2, 0, 0);
    light.target.updateMatrixWorld();
    box.left = -half;
    box.right = half;
    box.updateProjectionMatrix();
  }, [wall, half]);
  return <>
    <ambientLight intensity={0.6}/><hemisphereLight args={['#e3e9ff', '#272634', 1.6]}/>
    <directionalLight ref={sun} position={[wall/2 - 3, 9, 6]} intensity={3.2} castShadow shadow-mapSize={[4096, 512]}
      shadow-camera-top={3} shadow-camera-bottom={-3} shadow-camera-near={1} shadow-camera-far={22} shadow-normalBias={0.02}/>
    <directionalLight position={[wall/2 - 6, 3, -5]} intensity={1.6} color="#a9c5ff"/>
  </>;
}

export function FiringRange({station, shooter, target, season, spread, baseline}: {
  station:Station; shooter:RangeModel; target:RangeModel | BasePlate; season:Season; spread:number; baseline:number;
}) {
  const [view, setView] = useState<View>('shooter'), [reset, setReset] = useState(0), [attempt, setAttempt] = useState(0);
  const [auto, setAuto] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [slow, setSlow] = useState(false), [tally, setTally] = useState(NONE), [round, setRound] = useState(0);
  const orders = useRef<Orders>({single:0}), kick = useRef(0), body = useRef<THREE.Group>(null);
  const {gun, plate} = station, base = typeof target === 'string';
  // Wiping the marks starts a new round with the same settings.
  const current = useMemo(() => ({...station}), [station, round]);
  const width = useMemo(() => {
    const sides = envelope(station, spread, 24).map(path => path.at(-1)![1]);
    return Math.max(...sides) - Math.min(...sides);
  }, [station, spread]);
  const extent = Math.min(3, Math.max(0.2, plate.width * 0.85, width * 0.62));
  const rate = coneCoverage(spread, station.window);
  const counts = station.strike > DETECTED_ABOVE[season][gun.caliber];
  const percent = (fraction: number) => fraction > 0 && fraction < 0.001 ? '< 0.1%' : (fraction * 100).toFixed(1) + '%';

  return <div className="fr-stage">
    <PreviewBoundary key={attempt} onRetry={() => setAttempt(n => n + 1)}>
      <Canvas shadows="percentage" dpr={[1, 1.5]} camera={{fov:LENS, near:0.05, far:160}} gl={{antialias:true}}>
        <color attach="background" args={['#0a0b0d']}/>
        <Lights wall={plate.center[0] + WALL_GAP}/>
        <Lane start={gun.reach} wall={plate.center[0] + WALL_GAP}/>
        <Suspense fallback={<CanvasLoading><div className="fr-loading">正在布置靶场…</div></CanvasLoading>}>
          <Machine key={shooter.asset} model={shooter} team="red" pitch={station.pitch} kick={kick}/>
          <group ref={body}>
            {base ? <TargetBase x={station.targetX} open={target === 'large'} season={season}/>
              : <Machine model={target} team="blue" x={station.targetX} heading={Math.PI}/>}
          </group>
          <Shooting station={current} spread={spread} extent={extent} auto={auto} slow={slow} orders={orders} kick={kick} target={body} base={base} onTally={setTally}/>
        </Suspense>
        <Envelope station={station} spread={spread} baseline={baseline}/>
        <Views view={view} station={station} extent={extent} reset={reset}/>
      </Canvas>
      <div className="seg fr-views" role="group" aria-label="观察视角">
        {VIEWS.map(([id, label]) => <button key={id} className="bars" aria-pressed={view === id}
          onClick={() => { setView(id); setReset(n => n + 1); }}>{label}</button>)}
      </div>
      <button className={'fr-inset' + (view === 'shooter' ? '' : ' small')} aria-label={view === 'target' ? '放大射手视角' : '放大靶面特写'}
        onClick={() => setView(view === 'target' ? 'shooter' : 'target')}>
        <span>{view === 'target' ? '射手' : '靶面特写'}</span>
      </button>
    </PreviewBoundary>
    <div className="fr-foot">
      <div className="bt-stats">
        <span>理论上靶率 <b>{percent(rate)}</b></span>
        <span>实测上靶率 <b>{tally.landed ? percent(tally.hits / tally.landed) : '—'}</b></span>
        <span>上靶 / 落点 <b>{tally.hits} / {tally.landed}</b></span>
        <span>靶面散布宽度 <b>{width < 1 ? (width * 1000).toFixed(0) : width.toFixed(2)}<small>{width < 1 ? 'mm' : 'm'}</small></b></span>
        {base && <span>击毁基地约需 <b>{counts && rate > 0 ? <>{shotsToDestroy(season, gun, rate)}<small>发</small></> : '—'}</b></span>}
      </div>
      <div className="fr-fire" role="group" aria-label="射击控制">
        <button onClick={() => { setAuto(false); orders.current.single++; }}><Crosshair size={16}/>单发</button>
        <button className="fr-auto" onClick={() => { orders.current.single = 0; setAuto(!auto); }}>
          {auto ? <Pause size={16}/> : <Repeat size={16}/>}{auto ? '停火' : '连发'}</button>
        <button className="icon-button" aria-label="慢放" title="慢放，五分之一速度" aria-pressed={slow} onClick={() => setSlow(!slow)}><Snail size={18}/></button>
        <button className="icon-button" aria-label="清空弹痕" title="清空弹痕，重新计数" onClick={() => setRound(n => n + 1)}><Eraser size={18}/></button>
      </div>
    </div>
  </div>;
}
