(() => {
  const host = window.LiveCanvasHost;
  const registry = window.LiveCanvasPetRegistry;
  if (!host || !registry) return;

  const STORAGE_PET_KEY = 'lc-pet-fx:selected';
  const MAX_PARTICLES = 110;

  host.registerExtension({
    id: 'pet-stage-fx',
    mount(api) {
      const overlayRoot = api.getOverlayRoot();
      const controlsRoot = api.getControlsRoot();
      if (!overlayRoot) return () => {};

      const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      // Own isolated Retina <canvas> inside parent's generic overlay slot
      const canvas = document.createElement('canvas');
      canvas.className = 'petfx-canvas';
      overlayRoot.appendChild(canvas);
      const ctx = canvas.getContext('2d');

      let vw = api.getViewport().width || 420;
      let vh = api.getViewport().height || 560;
      let dpr = Math.min(window.devicePixelRatio || 1, 2);

      function resizeCanvas() {
        const v = api.getViewport();
        vw = v.width || 420;
        vh = v.height || 560;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.round(vw * dpr));
        canvas.height = Math.max(1, Math.round(vh * dpr));
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      resizeCanvas();

      // Load saved pet choice ('off' or petId)
      let selectedId = 'gemini';
      try {
        const saved = window.localStorage.getItem(STORAGE_PET_KEY);
        if (saved === 'off' || registry.get(saved)) selectedId = saved;
      } catch {
        // ignore
      }

      // Runtime stage state owned 100% by this sub-plugin
      const rt = {
        active: false,
        fadingOut: false,
        alpha: 0,
        mode: 'idle', // 'idle' | 'seek' | 'gen' | 'del' | 'insert' | 'done'
        casting: false,
        time: 0,
        target: { x: vw * 0.5, y: vh * 0.5, rowTop: vh * 0.5 - 16, rowHeight: 32, rowY: vh * 0.5, rowLeft: 56, rowRight: vw - 16, text: '' },
        anchor: { x: vw * 0.55, y: vh * 0.5, lookX: vw * 0.5, lookY: vh * 0.5 },
        lastRowY: -999,
        petId: selectedId,
        petState: null,
        fadeTimer: null,
        demoTimer: null,
        demoRunId: 0,
        demoActive: false,
        activityPhase: '',
        scanRow: null,
        scanUntil: 0,
        particles: [],
        rings: [],
        waves: [],
      };

      let rafId = 0;
      let lastTs = 0;

      function isLight() {
        return api.getTheme() === 'light';
      }

      function currentPet() {
        if (selectedId === 'off') return null;
        return registry.get(selectedId);
      }

      function clearTimers() {
        if (rt.fadeTimer) { clearTimeout(rt.fadeTimer); rt.fadeTimer = null; }
      }

      function stopDemo() {
        rt.demoRunId += 1;
        rt.demoActive = false;
        if (rt.demoTimer) { clearTimeout(rt.demoTimer); rt.demoTimer = null; }
      }

      function ensureLoop() {
        if (rafId || document.hidden) return;
        lastTs = performance.now();
        rafId = requestAnimationFrame(tick);
      }

      function stopAndClear() {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        if (ctx) ctx.clearRect(0, 0, vw, vh);
      }

      // Shared FX helper passed to every pet archetype
      const fxHelper = {
        reducedMotion,
        pushParticle(p) {
          if (reducedMotion || selectedId === 'off') return;
          if (rt.particles.length >= MAX_PARTICLES) rt.particles.shift();
          rt.particles.push(p);
          ensureLoop();
        },
        emitBurst(x, y, count, colors, opts = null) {
          if (reducedMotion || selectedId === 'off') return;
          const spdMul = opts?.speed ?? 1;
          const kind = opts?.kind || 'mix';
          const gravity = opts?.gravity ?? 24;
          for (let i = 0; i < count; i++) {
            const ang = (Math.PI * 2 * i) / Math.max(1, count) + (Math.random() - 0.5) * 0.55;
            const spd = (24 + Math.random() * 44) * spdMul;
            const k = kind === 'mix' ? (i % 2 === 0 ? 'star' : 'mote') : kind;
            fxHelper.pushParticle({
              kind: k,
              x,
              y,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - (opts?.lift ?? 8),
              gravity,
              drag: opts?.drag ?? 0.92,
              size: k === 'star' ? (3.0 + Math.random() * 2.3) : k === 'feather' ? (5.0 + Math.random() * 2.5) : (1.5 + Math.random() * 1.2),
              rot: Math.random() * Math.PI,
              vrot: (Math.random() - 0.5) * 4.5,
              life: 0,
              maxLife: (opts?.life ?? 0.42) + Math.random() * 0.24,
              color: colors[i % colors.length],
              glyph: opts?.glyph || null,
            });
          }
        },
        emitRing(x, y, color, maxR = 14) {
          if (reducedMotion || selectedId === 'off') return;
          rt.rings.push({ x, y, r: 2.5, maxR, life: 0, maxLife: 0.4, color });
          ensureLoop();
        },
        emitWave(y, x0, x1, color) {
          if (reducedMotion || selectedId === 'off') return;
          rt.waves.push({ y, x0, x1, life: 0, maxLife: 0.45, color });
          ensureLoop();
        },
      };

      function ensurePetSpawned(fromStandby = false) {
        const pet = currentPet();
        if (!pet) return null;
        clearTimers();
        rt.fadingOut = false;
        const vp = api.getViewport();
        vw = vp.width || vw;
        vh = vp.height || vh;

        if (!rt.active || rt.petId !== pet.id || !rt.petState) {
          const spawnPos = fromStandby
            ? { x: vw * 0.68, y: vh * 0.34 }
            : { x: Math.max(80, vw - 66), y: Math.min(vh * 0.35, 160) };
          rt.petId = pet.id;
          rt.petState = pet.createState(spawnPos, { width: vw, height: vh });
          rt.active = true;
          rt.alpha = 0.05;
          const accent = isLight() ? (pet.accentLight || pet.accent) : pet.accent;
          fxHelper.emitBurst(spawnPos.x, spawnPos.y, 7, [accent, '#60a5fa', '#c4b5fd'], { speed: 0.8 });
        }
        ensureLoop();
        return pet;
      }

      function syncAnchor(pet) {
        if (!pet || !rt.petState) return;
        rt.anchor = pet.computeAnchor(rt.target, { width: vw, height: vh }, rt.petState);
      }

      function updateCommonFx(dt) {
        // 1. Horizontal weave waves
        for (let i = rt.waves.length - 1; i >= 0; i--) {
          const w = rt.waves[i];
          w.life += dt;
          if (w.life >= w.maxLife) { rt.waves.splice(i, 1); continue; }
          const p = w.life / w.maxLife;
          const ease = 1 - Math.pow(1 - p, 3);
          const curX = w.x0 + (w.x1 - w.x0) * ease;
          const grad = ctx.createLinearGradient(w.x0, w.y, curX, w.y);
          grad.addColorStop(0, 'rgba(0,0,0,0)');
          grad.addColorStop(0.72, w.color);
          grad.addColorStop(1, isLight() ? w.color : '#ffffff');
          ctx.save();
          ctx.globalAlpha = (1 - p) * (isLight() ? 0.36 : 0.48);
          ctx.strokeStyle = grad;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.moveTo(w.x0, w.y);
          ctx.lineTo(curX, w.y);
          ctx.stroke();
          ctx.restore();
        }

        // 2. Expanding spell rings
        for (let i = rt.rings.length - 1; i >= 0; i--) {
          const rg = rt.rings[i];
          rg.life += dt;
          if (rg.life >= rg.maxLife) { rt.rings.splice(i, 1); continue; }
          const p = rg.life / rg.maxLife;
          const rad = rg.r + (rg.maxR - rg.r) * (1 - Math.pow(1 - p, 3));
          ctx.save();
          ctx.strokeStyle = rg.color;
          ctx.globalAlpha = (1 - p) * 0.56;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(rg.x, rg.y, rad, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // 3. Particles (stars, feathers, glyphs, paws, embers, motes)
        for (let i = rt.particles.length - 1; i >= 0; i--) {
          const pt = rt.particles[i];
          pt.life += dt;
          if (pt.life >= pt.maxLife) { rt.particles.splice(i, 1); continue; }
          pt.vx *= Math.pow(pt.drag, dt * 60);
          pt.vy = pt.vy * Math.pow(pt.drag, dt * 60) + pt.gravity * dt;
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          pt.rot += pt.vrot * dt;

          const p = pt.life / pt.maxLife;
          const alpha = p < 0.14 ? (p / 0.14) : (1 - (p - 0.14) / 0.86);
          ctx.save();
          ctx.globalAlpha = Math.max(0, alpha * (isLight() ? 0.88 : 0.95));
          ctx.fillStyle = pt.color;
          if (pt.kind === 'star' || pt.kind === 'ember') {
            registry.draw.drawSparkStar(ctx, pt.x, pt.y, pt.size * (1 - p * 0.3), pt.rot);
          } else if (pt.kind === 'feather') {
            ctx.translate(pt.x, pt.y);
            ctx.rotate(pt.rot);
            ctx.beginPath();
            ctx.ellipse(0, 0, pt.size, pt.size * 0.34, 0, 0, Math.PI * 2);
            ctx.fill();
          } else if (pt.kind === 'glyph' && pt.glyph) {
            ctx.font = `700 ${Math.max(9, Math.round(pt.size * 2.8))}px Consolas, monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(pt.glyph, pt.x, pt.y);
          } else if (pt.kind === 'slash') {
            ctx.strokeStyle = pt.color;
            ctx.lineWidth = 2.0;
            ctx.lineCap = 'round';
            ctx.translate(pt.x, pt.y);
            ctx.rotate(pt.rot);
            ctx.beginPath();
            ctx.arc(0, 0, pt.size * 2.6, -0.7, 0.7);
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, Math.max(0.7, pt.size * (1 - p * 0.38)), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }

      function tick(now) {
        rafId = 0;
        if (document.hidden || !ctx) return;

        const v = api.getViewport();
        if (v.width !== vw || v.height !== vh) resizeCanvas();

        const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
        lastTs = now;
        rt.time += dt;

        ctx.clearRect(0, 0, vw, vh);

        const pet = currentPet();
        if (rt.active && pet && rt.petState) {
          if (rt.fadingOut) {
            rt.alpha = Math.max(0, rt.alpha - dt * 2.6);
            if (rt.alpha <= 0.01) {
              rt.active = false;
              rt.fadingOut = false;
            }
          } else {
            rt.alpha = Math.min(1, rt.alpha + dt * 5.5);
          }

          if (rt.active) {
            // Gentle contemplative figure-8 drift while AI is thinking/running non-edit tools
            if (!rt.casting && rt.activityPhase && rt.mode === 'seek' && !rt.demoActive) {
              const cx = vw * 0.72 + Math.cos(rt.time * 1.4) * Math.min(48, vw * 0.11);
              const cy = vh * 0.34 + Math.sin(rt.time * 2.1) * Math.min(28, vh * 0.06);
              rt.anchor = { x: cx, y: cy, lookX: vw * 0.45, lookY: cy };
            }
            const env = {
              dt,
              time: rt.time,
              mode: rt.mode,
              casting: rt.casting,
              activityPhase: rt.activityPhase || '',
              target: rt.target,
              anchor: rt.anchor,
              viewport: { width: vw, height: vh },
              isLight: isLight(),
              reducedMotion,
            };
            pet.step(rt.petState, env, fxHelper);
            ctx.save();
            ctx.globalAlpha = rt.alpha;

            // Optical cyan scanner cone during read_file / inspect scan sweeps (codespider-studio drawScanningBeam!)
            if (rt.scanRow && rt.time < rt.scanUntil && rt.petState?.pos) {
              const head = rt.petState.pos;
              const sr = rt.scanRow;
              const sweep = 0.5 + 0.5 * Math.sin(rt.time * 7.5);
              const sx = sr.rowLeft + (sr.rowRight - sr.rowLeft) * sweep;
              const beamGrad = ctx.createLinearGradient(head.x, head.y, sx, sr.rowY);
              beamGrad.addColorStop(0, isLight() ? 'rgba(2, 132, 199, 0.28)' : 'rgba(56, 189, 248, 0.34)');
              beamGrad.addColorStop(1, 'rgba(56, 189, 248, 0.03)');
              ctx.fillStyle = beamGrad;
              ctx.beginPath();
              ctx.moveTo(head.x, head.y);
              ctx.lineTo(Math.max(sr.rowLeft, sx - 24), sr.rowY - 12);
              ctx.lineTo(Math.min(sr.rowRight, sx + 24), sr.rowY + 12);
              ctx.closePath();
              ctx.fill();

              ctx.strokeStyle = isLight() ? 'rgba(2, 132, 199, 0.75)' : 'rgba(56, 189, 248, 0.85)';
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.moveTo(sx, sr.rowY - 11);
              ctx.lineTo(sx, sr.rowY + 11);
              ctx.stroke();
            }

            pet.render(ctx, rt.petState, env, fxHelper);
            ctx.restore();
          }
        }

        updateCommonFx(dt);

        const alive = rt.active || rt.particles.length > 0 || rt.rings.length > 0 || rt.waves.length > 0;
        if (alive) {
          rafId = requestAnimationFrame(tick);
        }
      }

      function dismiss(withBurst = false) {
        stopDemo();
        clearTimers();
        rt.casting = false;
        const pet = currentPet();
        if (rt.active && withBurst && pet && rt.petState) {
          const pos = rt.petState.pos || rt.anchor;
          const accent = isLight() ? (pet.accentLight || pet.accent) : pet.accent;
          fxHelper.emitBurst(pos.x, pos.y, 8, [accent, '#60a5fa', '#fde047'], { speed: 0.85 });
          rt.fadingOut = true;
          ensureLoop();
        } else {
          rt.active = false;
          rt.fadingOut = false;
          rt.alpha = 0;
          rt.particles.length = 0;
          rt.rings.length = 0;
          rt.waves.length = 0;
          stopAndClear();
        }
      }

      // Non-destructive local showcase demo when user clicks "试演" or previews a character while idle!
      function playLocalShowcase() {
        const pet = currentPet();
        if (!pet) return;
        stopDemo();
        clearTimers();
        const runId = ++rt.demoRunId;
        rt.demoActive = true;
        const v = api.getViewport();
        vw = v.width || vw;
        vh = v.height || vh;

        rt.petState = null;
        rt.active = false;
        ensurePetSpawned(false);
        rt.mode = 'seek';
        rt.casting = false;

        const row1Y = Math.round(vh * 0.42);
        const row2Y = Math.round(vh * 0.62);
        const leftX = Math.max(76, Math.round(vw * 0.24));
        const rightX = Math.min(vw - 74, Math.round(vw * 0.72));

        const schedule = (ms, fn) => {
          rt.demoTimer = setTimeout(() => {
            if (runId !== rt.demoRunId) return;
            fn();
          }, ms);
        };

        // Phase 1: Fly/breach/hop to row 1 & delete spell
        rt.target = { x: rightX, y: row1Y, rowTop: row1Y - 16, rowHeight: 32, rowY: row1Y, rowLeft: leftX, rowRight: rightX + 30, text: 'legacyAura("dim")' };
        syncAnchor(pet);
        pet.onEvent?.(rt.petState, 'seek', { mode: 'del', target: rt.target }, fxHelper);

        const delChars = ['"', 'm', 'i', 'd', '"'];
        let stepMs = 420;
        for (let i = 0; i < delChars.length; i++) {
          const idx = i;
          setTimeout(() => {
            if (runId !== rt.demoRunId) return;
            rt.mode = 'del';
            rt.casting = true;
            const cx = rightX - idx * 14;
            rt.target = { ...rt.target, x: cx };
            syncAnchor(pet);
            pet.onEvent?.(rt.petState, 'char', { mode: 'del', index: idx, ch: delChars[idx], target: rt.target }, fxHelper);
          }, stepMs + idx * 95);
        }

        // Phase 2: Move to row 2 (triggers long-distance special transit: portal warp / whale wormhole / ODM grapple / hop!)
        stepMs += delChars.length * 95 + 240;
        setTimeout(() => {
          if (runId !== rt.demoRunId) return;
          rt.mode = 'insert';
          rt.casting = true;
          rt.target = { x: leftX, y: row2Y, rowTop: row2Y - 16, rowHeight: 32, rowY: row2Y, rowLeft: leftX, rowRight: rightX + 30, text: 'castMagic("starlight")' };
          syncAnchor(pet);
          pet.onEvent?.(rt.petState, 'insert', { target: rt.target }, fxHelper);
        }, stepMs);

        // Phase 3: Cast generate spell sweeping across row 2
        const genChars = 'castMagic("starlight")';
        stepMs += 460;
        for (let i = 0; i < genChars.length; i++) {
          const idx = i;
          setTimeout(() => {
            if (runId !== rt.demoRunId) return;
            rt.mode = 'gen';
            rt.casting = true;
            const cx = leftX + (rightX - leftX) * (idx / Math.max(1, genChars.length - 1));
            rt.target = { ...rt.target, x: cx };
            syncAnchor(pet);
            pet.onEvent?.(rt.petState, 'char', { mode: 'gen', index: idx, ch: genChars[idx], target: rt.target }, fxHelper);
          }, stepMs + idx * 65);
        }

        // Phase 4: Finale bow & graceful fade
        stepMs += genChars.length * 65 + 160;
        schedule(stepMs, () => {
          rt.demoActive = false;
          rt.casting = false;
          rt.mode = 'done';
          pet.onEvent?.(rt.petState, 'done', { target: rt.target }, fxHelper);
          rt.fadeTimer = setTimeout(() => {
            rt.fadingOut = true;
            ensureLoop();
          }, 1150);
        });
      }

      // ---------- Subscribe ONLY to Parent Host's Generic Lifecycle Events ----------
      const unsubs = [];

      unsubs.push(api.on('scene:start', (ev) => {
        stopDemo();
        const pet = ensurePetSpawned(Boolean(ev?.wasStandby));
        if (!pet) return;
        if (!ev?.isInspect) rt.activityPhase = '';
        rt.mode = 'seek';
        rt.casting = false;
        const m = ev?.previewSlot ? api.measureSlot(ev.previewSlot) : null;
        if (m) {
          rt.target = m;
          syncAnchor(pet);
          pet.onEvent?.(rt.petState, 'seek', { mode: 'seek', target: m }, fxHelper);
        }
      }));

      unsubs.push(api.on('window:glide', () => {
        stopDemo();
        rt.casting = false;
        if (rt.active) rt.mode = 'seek';
      }));

      unsubs.push(api.on('edit:seek', (ev) => {
        stopDemo();
        const pet = ensurePetSpawned(false);
        if (!pet || !ev?.slot) return 0;
        const m = api.measureSlot(ev.slot);
        if (!m) return 0;
        rt.target = m;
        syncAnchor(pet);
        const curPos = rt.petState?.pos || rt.anchor;
        const travelDist = Math.hypot(rt.anchor.x - curPos.x, rt.anchor.y - curPos.y);
        const jumpedRow = Math.abs(m.rowY - rt.lastRowY) > 12;
        rt.lastRowY = m.rowY;
        pet.onEvent?.(rt.petState, 'seek', { mode: ev.mode, target: m, travelDist }, fxHelper);
        if (travelDist > 52 && jumpedRow && !reducedMotion) {
          rt.casting = false;
          rt.mode = 'seek';
          ensureLoop();
          return Math.min(250, Math.max(110, Math.round(travelDist * 0.65)));
        }
        rt.mode = ev.mode || 'seek';
        ensureLoop();
        return 0;
      }));

      unsubs.push(api.on('edit:scan', (ev) => {
        stopDemo();
        const pet = ensurePetSpawned(false);
        if (!pet || !ev?.slot) return;
        const m = api.measureSlot(ev.slot);
        if (!m) return;
        rt.activityPhase = '';
        rt.target = m;
        rt.lastRowY = m.rowY;
        rt.scanRow = m;
        rt.scanUntil = rt.time + 0.55;
        rt.casting = false;
        rt.mode = 'seek';
        syncAnchor(pet);
        fxHelper.emitWave(m.rowY, m.rowLeft, Math.min(m.rowRight, m.rowLeft + 240), isLight() ? '#0284c7' : '#38bdf8');
        fxHelper.emitRing(m.rowLeft + 24, m.rowY, '#38bdf8', 11);
        ensureLoop();
      }));

      unsubs.push(api.on('agent:activity', (ev) => {
        const pet = currentPet();
        if (!pet) return;
        if (!ev?.active || !ev?.activity) {
          rt.activityPhase = '';
          rt.scanRow = null;
          return;
        }
        const act = ev.activity;
        // Never disrupt live character-level editing magic
        if (rt.casting && (rt.mode === 'gen' || rt.mode === 'del' || rt.mode === 'insert')) return;
        stopDemo();
        ensurePetSpawned(false);
        rt.activityPhase = act.phase || 'thinking';
        rt.mode = 'seek';
        rt.casting = false;

        const pos = rt.petState?.pos || { x: vw * 0.72, y: vh * 0.34 };
        if (act.stage === 'error') {
          fxHelper.emitRing(pos.x, pos.y, '#fb7185', 22);
          fxHelper.emitBurst(pos.x, pos.y, 5, ['#fb7185', '#f472b6'], { speed: 0.7 });
        } else if (act.phase === 'running') {
          fxHelper.emitRing(pos.x, pos.y, '#fbbf24', 20);
          fxHelper.emitBurst(pos.x, pos.y, 5, ['#fbbf24', '#4ade80', '#38bdf8'], { speed: 0.75 });
        } else if (act.phase === 'searching' || act.phase === 'browsing' || act.phase === 'delegating' || act.phase === 'mcp') {
          fxHelper.emitRing(pos.x, pos.y, '#38bdf8', 24);
          fxHelper.emitRing(pos.x, pos.y, '#c4b5fd', 15);
        } else if (act.phase === 'thinking') {
          fxHelper.emitRing(pos.x, pos.y, '#a78bfa', 18);
        }

        // Auto-sleep gently if no further activity arrives within 8s
        clearTimers();
        rt.fadeTimer = setTimeout(() => {
          rt.fadeTimer = null;
          if (rt.active && !rt.casting) {
            rt.activityPhase = '';
            rt.fadingOut = true;
            ensureLoop();
          }
        }, 8000);
        ensureLoop();
      }));

      unsubs.push(api.on('edit:char', (ev) => {
        stopDemo();
        rt.activityPhase = '';
        rt.scanRow = null;
        const pet = ensurePetSpawned(false);
        if (!pet || !ev?.slot) return;
        const m = api.measureSlot(ev.slot);
        if (!m) return;
        rt.target = m;
        rt.lastRowY = m.rowY;
        syncAnchor(pet);
        rt.mode = ev.mode || 'gen';
        rt.casting = true;
        pet.onEvent?.(rt.petState, 'char', { mode: rt.mode, index: ev.index || 0, ch: ev.ch || '', target: m }, fxHelper);
        ensureLoop();
      }));

      unsubs.push(api.on('line:insert', (ev) => {
        stopDemo();
        const pet = ensurePetSpawned(false);
        if (!pet || !ev?.slot) return;
        const m = api.measureSlot(ev.slot);
        if (!m) return;
        rt.target = m;
        rt.lastRowY = m.rowY;
        syncAnchor(pet);
        rt.mode = 'insert';
        rt.casting = true;
        pet.onEvent?.(rt.petState, 'insert', { target: m }, fxHelper);
        ensureLoop();
      }));

      unsubs.push(api.on('line:collapse', (ev) => {
        const pet = currentPet();
        if (!pet || !ev?.slot) return;
        const m = api.measureSlot(ev.slot);
        if (!m) return;
        rt.casting = false;
        pet.onEvent?.(rt.petState, 'collapse', { target: m }, fxHelper);
        ensureLoop();
      }));

      unsubs.push(api.on('line:complete', (ev) => {
        const pet = currentPet();
        if (!pet || !ev?.slot) return;
        rt.casting = false;
        const m = api.measureSlot(ev.slot);
        if (m) {
          rt.target = m;
          pet.onEvent?.(rt.petState, 'lineComplete', { target: m }, fxHelper);
          ensureLoop();
        }
      }));

      unsubs.push(api.on('scene:done', () => {
        const pet = currentPet();
        if (!pet || !rt.active) return;
        rt.casting = false;
        rt.mode = 'done';
        pet.onEvent?.(rt.petState, 'done', { target: rt.target }, fxHelper);
        clearTimers();
        rt.fadeTimer = setTimeout(() => {
          rt.fadeTimer = null;
          if (!rt.active) return;
          const pos = rt.petState?.pos || rt.anchor;
          const accent = isLight() ? (pet.accentLight || pet.accent) : pet.accent;
          fxHelper.emitBurst(pos.x, pos.y, 8, [accent, '#60a5fa', '#fde047'], { speed: 0.8 });
          rt.fadingOut = true;
          ensureLoop();
        }, 1400);
      }));

      unsubs.push(api.on('scene:finale', (ev) => {
        dismiss(Boolean(ev?.animateFade));
      }));

      unsubs.push(api.on('conversation:reset', () => {
        dismiss(false);
      }));

      unsubs.push(api.on('viewport:resize', () => {
        resizeCanvas();
      }));

      unsubs.push(api.on('theme:change', () => {
        updateControlUi();
      }));

      unsubs.push(api.on('visibility:change', (ev) => {
        if (ev?.hidden) {
          stopAndClear();
        } else if (rt.active && currentPet()) {
          ensureLoop();
        }
      }));

      // ---------- Mount Clean Character Picker Pill inside Parent's Generic #extControls ----------
      let wrap = null;
      let pillBtn = null;
      let popover = null;
      let docClickHandler = null;

      function setSelectedPet(nextId, triggerShowcase = false) {
        selectedId = nextId;
        try {
          window.localStorage.setItem(STORAGE_PET_KEY, nextId);
        } catch {
          // ignore
        }
        if (nextId === 'off') {
          dismiss(false);
        } else {
          rt.petState = null;
          if (rt.active) {
            rt.active = false;
            ensurePetSpawned(false);
          } else if (triggerShowcase) {
            playLocalShowcase();
          }
        }
        updateControlUi();
      }

      function renderPopoverItems() {
        if (!popover) return;
        popover.innerHTML = '';

        const head = document.createElement('div');
        head.className = 'petfx-pop-head';
        const title = document.createElement('span');
        title.className = 'petfx-pop-title';
        title.textContent = '界宠剧场 · 子插件';
        const demoBtn = document.createElement('button');
        demoBtn.type = 'button';
        demoBtn.className = 'petfx-demo-btn';
        demoBtn.textContent = '试演';
        demoBtn.title = '在当前画布试演一次角色魔法效果';
        demoBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (selectedId === 'off') setSelectedPet('gemini', false);
          popover.classList.remove('is-open');
          playLocalShowcase();
        });
        head.appendChild(title);
        head.appendChild(demoBtn);
        popover.appendChild(head);

        for (const pet of registry.list()) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `petfx-item ${selectedId === pet.id ? 'is-active' : ''}`;
          const accent = isLight() ? (pet.accentLight || pet.accent) : pet.accent;
          btn.style.setProperty('--item-accent', accent);
          btn.innerHTML =
            `<span class="petfx-item-icon">${pet.icon}</span>` +
            `<span class="petfx-item-body">` +
              `<span class="petfx-item-name">${pet.name}</span>` +
              `<span class="petfx-item-sub">${pet.tagline}</span>` +
            `</span>` +
            `<span class="petfx-item-check">✓</span>`;
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            popover.classList.remove('is-open');
            setSelectedPet(pet.id, true);
          });
          popover.appendChild(btn);
        }

        const sep = document.createElement('div');
        sep.className = 'petfx-sep';
        popover.appendChild(sep);

        const offBtn = document.createElement('button');
        offBtn.type = 'button';
        offBtn.className = `petfx-item ${selectedId === 'off' ? 'is-active' : ''}`;
        offBtn.style.setProperty('--item-accent', '#94a3b8');
        offBtn.innerHTML =
          `<span class="petfx-item-icon">○</span>` +
          `<span class="petfx-item-body">` +
            `<span class="petfx-item-name">休眠关闭</span>` +
            `<span class="petfx-item-sub">纯静谧代码画布 · 零开销</span>` +
          `</span>` +
          `<span class="petfx-item-check">✓</span>`;
        offBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          popover.classList.remove('is-open');
          setSelectedPet('off', false);
        });
        popover.appendChild(offBtn);
      }

      function updateControlUi() {
        if (!pillBtn) return;
        const pet = currentPet();
        if (!pet) {
          pillBtn.classList.add('is-off');
          pillBtn.style.removeProperty('--petfx-accent');
          pillBtn.innerHTML = `<span class="petfx-pill-dot"></span><span>无宠物</span><span class="petfx-pill-caret">▾</span>`;
        } else {
          const accent = isLight() ? (pet.accentLight || pet.accent) : pet.accent;
          pillBtn.classList.remove('is-off');
          pillBtn.style.setProperty('--petfx-accent', accent);
          if (popover) popover.style.setProperty('--petfx-accent', accent);
          pillBtn.innerHTML = `<span class="petfx-pill-dot"></span><span>${pet.shortName}</span><span class="petfx-pill-caret">▾</span>`;
        }
        renderPopoverItems();
      }

      if (controlsRoot) {
        wrap = document.createElement('div');
        wrap.className = 'petfx-control-wrap';

        pillBtn = document.createElement('button');
        pillBtn.type = 'button';
        pillBtn.className = 'petfx-pill';
        pillBtn.title = '切换界面宠物角色（子插件）';
        pillBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (popover) popover.classList.toggle('is-open');
        });

        popover = document.createElement('div');
        popover.className = 'petfx-popover';
        popover.addEventListener('click', (e) => e.stopPropagation());

        wrap.appendChild(pillBtn);
        wrap.appendChild(popover);
        controlsRoot.appendChild(wrap);

        docClickHandler = () => {
          if (popover) popover.classList.remove('is-open');
        };
        document.addEventListener('click', docClickHandler);
        updateControlUi();
      }

      // Allow external/test triggers cleanly via shared store (still zero parent coupling)
      api.setStore('pet-stage-fx', {
        selectPet: (id, demo = false) => setSelectedPet(id, demo),
        playShowcase: () => playLocalShowcase(),
        listPets: () => registry.list().map((p) => p.id),
      });

      const unsubReg = registry.onRegister(() => updateControlUi());

      // Full clean teardown if sub-plugin is unmounted
      return () => {
        dismiss(false);
        unsubs.forEach((u) => u());
        unsubReg();
        if (docClickHandler) document.removeEventListener('click', docClickHandler);
        if (canvas.parentNode) canvas.remove();
        if (wrap && wrap.parentNode) wrap.remove();
      };
    },
  });
})();
