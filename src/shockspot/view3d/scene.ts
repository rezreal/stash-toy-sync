// The Shockspot's 3D view (three.js). Built on its own by build.mjs into
// plugin/vendor/shockspot3d.js and loaded only when the preview is opened
// (loader.ts); the plugin's main bundle never contains three.js.
//
// The machine lies along +x, 1 unit = 1 mm: the actuator body with its motor
// at the back, the rod coming out of the front and the mount at its tip. In
// front of the body, along the rod's path: a faint track for the whole
// stroke, a ring at the entry point, a ring at the depth, and in red what the
// chosen depth asks for beyond the end of the stroke. The motor at the back
// glows teal while it is on (the servo holds the rod); the rod turns blue
// while the machine has let go.
//
// It draws only when something changed (the rod moved, the settings changed,
// the view was dragged or resized), so a still machine costs nothing.
import {
  AmbientLight,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  TorusGeometry,
  WebGLRenderer,
  type BufferGeometry,
  type Material,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

export interface ShockspotViewState {
  /** stroke of the machine, mm */
  strokeMm: number;
  /** the rod, mm from fully retracted */
  rodMm: number;
  originMm: number;
  /** the deepest the script goes (what fits) */
  farMm: number;
  /** what the settings ask for (entry point + depth), may run past the stroke */
  wantFarMm: number;
  /** the deepest the machine may go (the stroke less the end-stop margin) */
  limitMm: number;
  /** the machine has let go */
  loose: boolean;
  /** the motor (servo) is on */
  motorOn: boolean;
}

export interface ShockspotView {
  update(s: ShockspotViewState): void;
  destroy(): void;
}

/** the rod sticks out this far when fully retracted */
const ROD_BASE = 40;
const BODY = { h: 64, w: 56, back: 70 };
const ROD_R = 11;

const COLORS = {
  body: 0x3a3f47,
  bodyEdge: 0x23272d,
  motor: 0x2b2f35,
  rod: 0xc9ced6,
  rodLoose: 0x5aa9ff,
  mount: 0x8a9099,
  motorGlow: 0x2fd3b0,
  track: 0xffffff,
  entry: 0x3ec27a,
  depth: 0xf0a33c,
  unreachable: 0xe5484d,
  base: 0x24282e,
};

export function createShockspotView(container: HTMLElement): ShockspotView {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1));
  renderer.setClearColor(0x000000, 0);
  container.appendChild(renderer.domElement);
  renderer.domElement.style.display = "block";

  const scene = new Scene();
  const camera = new PerspectiveCamera(35, 1, 5, 5000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.minDistance = 250;
  controls.maxDistance = 1600;

  scene.add(new HemisphereLight(0xdde6f0, 0x20242a, 1.1));
  scene.add(new AmbientLight(0xffffff, 0.15));
  const key = new DirectionalLight(0xffffff, 1.6);
  key.position.set(200, 400, 300);
  scene.add(key);
  const rim = new DirectionalLight(0x9fb8ff, 0.6);
  rim.position.set(-300, 150, -250);
  scene.add(rim);

  const geometries: BufferGeometry[] = [];
  const materials: Material[] = [];
  const geo = <T extends BufferGeometry>(g: T): T => (geometries.push(g), g);
  const mat = (color: number, opts: Partial<{ metalness: number; roughness: number; opacity: number; emissive: number }> = {}) => {
    const m = new MeshStandardMaterial({
      color,
      metalness: opts.metalness ?? 0.4,
      roughness: opts.roughness ?? 0.5,
      transparent: opts.opacity !== undefined,
      opacity: opts.opacity ?? 1,
      emissive: new Color(opts.emissive ?? 0x000000),
      depthWrite: opts.opacity === undefined,
    });
    materials.push(m);
    return m;
  };

  const machine = new Group();
  scene.add(machine);

  // the body is rebuilt when the stroke changes
  const bodyGroup = new Group();
  machine.add(bodyGroup);
  const bodyMat = mat(COLORS.body, { metalness: 0.6, roughness: 0.35 });
  const edgeMat = mat(COLORS.bodyEdge, { metalness: 0.5, roughness: 0.6 });
  const motorMat = mat(COLORS.motor, { metalness: 0.3, roughness: 0.6 });
  // the band between body and motor, lit while the motor is on
  const bandMat = mat(0x15181c, { metalness: 0.1, roughness: 0.4 });
  const baseMat = mat(COLORS.base, { metalness: 0.2, roughness: 0.8 });

  // the rod and the mount at its tip: the group moves along x
  const rodGroup = new Group();
  machine.add(rodGroup);
  const rodMat = mat(COLORS.rod, { metalness: 0.9, roughness: 0.2 });
  const rodGeo = geo(new CylinderGeometry(ROD_R, ROD_R, 1, 40));
  rodGeo.rotateZ(Math.PI / 2);
  rodGeo.translate(0.5, 0, 0);
  const rod = new Mesh(rodGeo, rodMat);
  rodGroup.add(rod);
  const mountGeo = geo(new CylinderGeometry(26, 26, 12, 48));
  mountGeo.rotateZ(Math.PI / 2);
  const mount = new Mesh(mountGeo, mat(COLORS.mount, { metalness: 0.7, roughness: 0.35 }));
  rodGroup.add(mount);

  // markers along the rod's path
  const ringGeo = geo(new TorusGeometry(ROD_R + 16, 1.6, 12, 64));
  ringGeo.rotateY(Math.PI / 2);
  const entryRing = new Mesh(ringGeo, mat(COLORS.entry, { emissive: COLORS.entry, metalness: 0, roughness: 0.6 }));
  const depthRing = new Mesh(ringGeo, mat(COLORS.depth, { emissive: COLORS.depth, metalness: 0, roughness: 0.6 }));
  machine.add(entryRing, depthRing);
  const tubeGeo = geo(new CylinderGeometry(ROD_R + 14, ROD_R + 14, 1, 40, 1, true));
  tubeGeo.rotateZ(Math.PI / 2);
  tubeGeo.translate(0.5, 0, 0);
  const track = new Mesh(tubeGeo, mat(COLORS.track, { opacity: 0.05, metalness: 0, roughness: 1 }));
  const reachTube = new Mesh(tubeGeo, mat(COLORS.depth, { opacity: 0.12, metalness: 0, roughness: 1 }));
  const unreachable = new Mesh(tubeGeo, mat(COLORS.unreachable, { opacity: 0.35, emissive: COLORS.unreachable, metalness: 0, roughness: 1 }));
  machine.add(track, reachTube, unreachable);

  let last: ShockspotViewState | undefined;
  let builtStroke = 0;
  let frame = 0;
  let destroyed = false;

  function buildBody(stroke: number): void {
    for (const c of [...bodyGroup.children]) bodyGroup.remove(c);
    const len = stroke + 120;
    // the actuator: body, a groove down its side, the motor and its end cap behind
    const body = geo(new BoxGeometry(len, BODY.h, BODY.w));
    body.translate(-len / 2, 0, 0);
    bodyGroup.add(new Mesh(body, bodyMat));
    for (const z of [BODY.w / 2, -BODY.w / 2]) {
      const g = geo(new BoxGeometry(len - 20, 6, 2));
      g.translate(-len / 2, 8, z);
      bodyGroup.add(new Mesh(g, edgeMat));
    }
    const cap = geo(new BoxGeometry(14, BODY.h + 6, BODY.w + 6));
    cap.translate(-7, 0, 0);
    bodyGroup.add(new Mesh(cap, edgeMat));
    const motor = geo(new CylinderGeometry(30, 30, BODY.back, 40));
    motor.rotateZ(Math.PI / 2);
    motor.translate(-len - BODY.back / 2, 0, 0);
    bodyGroup.add(new Mesh(motor, motorMat));
    for (const x of [-len - 16, -len - BODY.back + 10]) {
      const band = geo(new CylinderGeometry(31.5, 31.5, 6, 40));
      band.rotateZ(Math.PI / 2);
      band.translate(x, 0, 0);
      bodyGroup.add(new Mesh(band, bandMat));
    }
    const backCap = geo(new BoxGeometry(12, BODY.h + 6, BODY.w + 6));
    backCap.translate(-len - BODY.back - 6, 0, 0);
    bodyGroup.add(new Mesh(backCap, edgeMat));
    // the stand: a clamp under the middle and a foot
    const post = geo(new BoxGeometry(50, 70, 40));
    post.translate(-len * 0.55, -BODY.h / 2 - 35, 0);
    bodyGroup.add(new Mesh(post, edgeMat));
    const foot = geo(new BoxGeometry(260, 12, 200));
    foot.translate(-len * 0.55, -BODY.h / 2 - 76, 0);
    bodyGroup.add(new Mesh(foot, baseMat));
    // center the whole machine on its stroke
    machine.position.x = (len + BODY.back) / 2 - stroke / 2 - 40;
    builtStroke = stroke;
    const span = len + BODY.back + stroke + ROD_BASE;
    camera.position.set(span * 0.15, span * 0.42, span * 0.95);
    controls.target.set(0, -10, 0);
    controls.update();
  }

  function place(s: ShockspotViewState): void {
    if (s.strokeMm !== builtStroke) buildBody(s.strokeMm);
    const at = (mm: number) => ROD_BASE + mm;
    rod.scale.x = at(s.rodMm);
    mount.position.x = at(s.rodMm) + 6;
    rodMat.color.setHex(s.loose ? COLORS.rodLoose : COLORS.rod);
    rodMat.emissive.setHex(s.loose ? 0x0b2a4d : 0x000000);
    motorMat.emissive.setHex(s.motorOn ? 0x0c3a31 : 0x000000);
    bandMat.color.setHex(s.motorOn ? COLORS.motorGlow : 0x15181c);
    bandMat.emissive.setHex(s.motorOn ? COLORS.motorGlow : 0x000000);
    entryRing.position.x = at(s.originMm) + 12;
    depthRing.position.x = at(s.farMm) + 12;
    track.position.x = at(0) + 12;
    track.scale.x = Math.max(1, s.limitMm);
    reachTube.position.x = at(s.originMm) + 12;
    reachTube.scale.x = Math.max(0.01, s.farMm - s.originMm);
    const over = s.wantFarMm - s.farMm;
    unreachable.visible = over > 0.05;
    unreachable.position.x = at(s.farMm) + 12;
    unreachable.scale.x = Math.max(0.01, over);
  }

  function resize(): void {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = `${w}px`;
    renderer.domElement.style.height = `${h}px`;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    draw();
  }

  /** draws on the next animation frame, once */
  function draw(): void {
    if (frame || destroyed) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (destroyed) return;
      renderer.render(scene, camera);
    });
  }

  controls.addEventListener("change", draw);
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : undefined;
  ro?.observe(container);
  resize();

  const same = (a: ShockspotViewState, b: ShockspotViewState) =>
    Math.abs(a.rodMm - b.rodMm) < 0.05 &&
    a.strokeMm === b.strokeMm &&
    a.originMm === b.originMm &&
    a.farMm === b.farMm &&
    a.wantFarMm === b.wantFarMm &&
    a.limitMm === b.limitMm &&
    a.loose === b.loose &&
    a.motorOn === b.motorOn;

  return {
    update(s) {
      if (destroyed || (last && same(last, s))) return;
      last = { ...s };
      place(s);
      draw();
    },
    destroy() {
      destroyed = true;
      if (frame) cancelAnimationFrame(frame);
      ro?.disconnect();
      controls.dispose();
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
