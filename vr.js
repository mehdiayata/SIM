import * as THREE from 'three';

export function createVR(renderer, scene, actions) {
  const xr = renderer.xr;
  xr.enabled = true;
  xr.setReferenceSpaceType('local');
  xr.setFramebufferScaleFactor(0.85);

  // The simulator moves the rig. Only Three.js writes the headset camera.
  const rig = new THREE.Group(), origin = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.10, 4800);
  scene.add(rig);
  rig.add(origin);
  origin.add(camera);
  rig.visible = false;

  const panel = document.createElement('canvas');
  panel.width = 768; panel.height = 256;
  const ctx = panel.getContext('2d');
  const map = new THREE.CanvasTexture(panel);
  map.colorSpace = THREE.SRGBColorSpace;
  map.generateMipmaps = false;
  map.minFilter = THREE.LinearFilter;
  const hud = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.24),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
  hud.renderOrder = 10000;
  rig.add(hud);
  // Keep the tracked pose intact. Fade at the cabin boundary instead of
  // pushing the camera back when the pilot leans through a solid surface.
  const head = new THREE.Vector3();
  const shade = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 8),
    new THREE.MeshBasicMaterial({ color: 0x050b12, side: THREE.BackSide, transparent: true,
      depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
  shade.renderOrder = 10001;
  shade.visible = false;
  rig.add(shade);
  function cabinFade(kind) {
    const light = kind === 'light', jet = kind === 'airliner', heli = kind === 'heli';
    const left = light ? 0.25 : jet || heli ? 0.69 : 0.36;
    const right = light ? 0.79 : jet || heli ? 0.69 : 0.36;
    const ceiling = light ? 0.33 : jet ? 0.36 : heli ? 0.48 : 1;
    const clearance = Math.min(head.x + left, right - head.x, ceiling - head.y,
      head.y + (jet ? 0.54 : 0.49), head.z + (jet ? 0.55 : 0.57), 0.30 - head.z);
    shade.position.copy(head);
    shade.material.opacity = 1 - THREE.MathUtils.smoothstep(clearance, 0.065, 0.16);
    shade.visible = shade.material.opacity > 0;
  }

  const button = document.getElementById('enterVR');
  const status = document.getElementById('vrStatus');
  const input = { pitch: 0, roll: 0, yaw: 0, power: 0, fire: false };
  const neutral = () => Object.assign(input, { pitch: 0, roll: 0, yaw: 0, power: 0, fire: false });
  const grips = new Map(), held = new Set();
  const point = new THREE.Vector3(), angles = new THREE.Euler(), q = new THREE.Quaternion();
  let active = false, pending = false, center = true, menu = false, level = true;
  let invert = false, sensitivity = 1, previousView, frames = 0, seconds = 0, fps = 0, redraw = 0;
  let oldFog, oldShadows;
  function refresh() {
    button.disabled = pending || !actions.ready() || !supported;
    button.textContent = active ? 'Quitter la VR' : 'Entrer en VR';
  }
  let supported = false;
  if (navigator.xr && window.isSecureContext) {
    navigator.xr.isSessionSupported('immersive-vr').then(ok => {
      supported = ok;
      if (!ok) status.textContent = 'VR immersive indisponible';
      refresh();
    }).catch(e => { status.textContent = e.message; });
  } else status.textContent = window.isSecureContext ? 'WebXR indisponible' : 'VR disponible en HTTPS';
  function finish() {
    if (!active) return;
    active = rig.visible = false;
    neutral(); grips.clear(); held.clear();
    renderer.shadowMap.enabled = oldShadows;
    scene.fog.far = oldFog;
    actions.leave();
    refresh();
  }
  xr.addEventListener('sessionend', finish);
  button.onclick = async event => {
    event.stopPropagation();
    if (pending) return;
    pending = true; refresh();
    let session;
    try {
      if (active) { await xr.getSession().end(); return; }
      status.textContent = '';
      session = await navigator.xr.requestSession('immersive-vr');
      await xr.setSession(session);
      oldFog = scene.fog.far; oldShadows = renderer.shadowMap.enabled;
      scene.fog.far = 2000;
      renderer.shadowMap.enabled = false;
      active = rig.visible = center = true;
      previousView = undefined;
      menu = false; frames = seconds = redraw = 0;
      actions.enter();
      xr.setFoveation(0.7);
      if (session.supportedFrameRates?.includes(72)) session.updateTargetFrameRate(72).catch(() => {});
    } catch (e) {
      if (session) await session.end().catch(() => {});
      finish();
      status.textContent = 'VR : ' + e.message;
    } finally { pending = false; refresh(); }
  };

  function edge(key, down) {
    const first = down && !held.has(key);
    if (down) held.add(key); else held.delete(key);
    return first;
  }
  function axis(v) {
    return Math.sign(v) * Math.max(0, Math.min(1, (Math.abs(v) - 0.12) / 0.88));
  }
  function read(frame) {
    neutral();
    if (!active || !frame) return;
    const space = xr.getReferenceSpace();
    const pose = frame.getViewerPose(space);
    if (!pose || frame.session.visibilityState !== 'visible') { grips.clear(); return; }
    if (center) {
      const t = pose.transform;
      angles.setFromQuaternion(q.copy(t.orientation), 'YXZ');
      origin.rotation.y = -angles.y;
      origin.position.copy(t.position).negate().applyQuaternion(origin.quaternion);
      center = false; grips.clear();
    }
    head.copy(pose.transform.position).applyQuaternion(origin.quaternion).add(origin.position);
    const pads = {};
    for (const source of frame.session.inputSources) if (source.gamepad) pads[source.handedness] = source;
    const pressed = (side, i) => !!pads[side]?.gamepad.buttons[i]?.pressed;
    if (edge('Y', pressed('left', 5))) { menu = !menu; redraw = 0; grips.clear(); }
    const a = edge('A', pressed('right', 4)), b = edge('B', pressed('right', 5));
    const x = edge('X', pressed('left', 4));
    if (menu) {
      if (a) level = !level;
      if (b) invert = !invert;
      if (x) sensitivity = sensitivity === 1 ? 0.7 : sensitivity === 0.7 ? 1.3 : 1;
      if (edge('exit', pressed('left', 3))) frame.session.end().catch(() => {});
      if (edge('aircraft', pressed('right', 3))) actions.next();
      return;
    }
    if (a) actions.view();
    if (b) center = true;
    if (x) actions.reset();
    for (const side of ['left', 'right']) {
      const source = pads[side];
      if (!source) { grips.delete(side); continue; }
      const axes = source.gamepad.axes;
      let horizontal = axis(axes[2] ?? axes[0] ?? 0), vertical = axis(axes[3] ?? axes[1] ?? 0);
      // Squeeze to capture a neutral point, in seated coordinates.
      const grip = pressed(side, 1) && source.gripSpace && frame.getPose(source.gripSpace, space);
      if (grip) {
        point.copy(grip.transform.position).applyQuaternion(origin.quaternion);
        if (!grips.has(side)) grips.set(side, point.clone());
        point.sub(grips.get(side));
        if (side === 'right') horizontal = axis(point.x / 0.14);
        vertical = axis(point.z / 0.14);
      } else grips.delete(side);
      if (side === 'right') {
        input.pitch = THREE.MathUtils.clamp(vertical * sensitivity * (invert ? -1 : 1), -1, 1);
        input.roll = THREE.MathUtils.clamp(-horizontal * sensitivity, -1, 1);
        input.fire = pressed(side, 0);
      } else {
        input.yaw = -horizontal;
        input.power = pressed(side, 0) ? -1 : -vertical;
      }
    }
  }

  function follow(base, inside, dt, speed, altitude, name, alert, kind) {
    if (inside || previousView !== inside || rig.position.distanceToSquared(base.position) > 2500) {
      rig.position.copy(base.position);
    } else rig.position.lerp(base.position, 1 - Math.exp(-12 * dt));
    const compact = inside && !menu;
    if (previousView !== inside) {
      camera.near = inside ? 0.10 : 0.65;
      camera.updateProjectionMatrix();
      redraw = 0;
    }
    previousView = inside;
    rig.quaternion.copy(base.quaternion);
    if (compact) cabinFade(kind);
    else shade.visible = false;
    hud.material.depthTest = compact;
    hud.scale.setScalar(compact ? 0.61 : 1);
    if (compact) hud.position.set(0, -0.092, -0.64);
    else hud.position.set(0, menu ? 0 : -0.24, -0.93);
    frames++; seconds += dt;
    if (seconds >= 1) { fps = Math.round(frames / seconds); seconds = frames = 0; }
    redraw -= dt;
    if (redraw > 0) return;
    redraw = 0.1;
    ctx.clearRect(0, 0, 768, 256);
    ctx.fillStyle = 'rgba(5,20,33,.88)';
    if (compact) ctx.fillRect(0, 0, 768, alert ? 104 : 54);
    else ctx.fillRect(0, menu ? 0 : 90, 768, menu ? 256 : 166);
    ctx.textAlign = 'center';
    function line(text, y, color = '#fff') {
      ctx.fillStyle = color; ctx.font = 'bold 33px sans-serif'; ctx.fillText(text, 384, y, 738);
    }
    if (menu) {
      line('Y Reprendre   ·   B Tangage ' + (invert ? 'inversé' : 'normal'), 47, '#66efda');
      line('A Horizon ' + (level ? 'stable' : 'incliné') + '   ·   X Sensibilité ' + Math.round(100*sensitivity) + '%', 107);
      line('Appui stick droit · Changer (' + name + ')', 167);
      line('Appui stick gauche · Quitter la VR', 227);
    } else {
      line(Math.round(speed * 3.6) + ' km/h     ALT ' + Math.round(altitude) + ' m     ' + fps + ' FPS', compact ? 39 : 132, '#66efda');
      if (compact) {
        if (alert) line(alert, 88);
      } else {
        line(alert || ('Gaz / frein ' + Math.round(input.power*100) + '%   ·   Manche ' + Math.round(input.pitch*100) + '%'), 184);
        line('A Vue   B Recentrer   X Piste   Y Menu', 235);
      }
    }
    map.needsUpdate = true;
  }
  return { camera, input, refresh, read, follow, get active() { return active; },
    get paused() { return active && menu; }, get stable() { return active && level; } };
}
