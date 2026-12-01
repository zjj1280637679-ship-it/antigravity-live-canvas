(() => {
  const reg = window.LiveCanvasPetRegistry;
  if (!reg) return;
  const { clamp, lerp, dist, wrapAngle, localToWorld, defaultPolitePerch } = reg.math;

  // 3. 机械蜘蛛 · Mechanical Code Spider (Genuine 8-Leg 2-Bone Analytical IK from codespider-studio spiderIK.ts!)
  const LEG_CFGS = [
    { id: 0, group: 0, mount: { x: 8, y: -5 }, rest: { x: 25, y: -19 }, femur: 18, tibia: 20, bend: -1 },
    { id: 1, group: 1, mount: { x: 8, y: 5 },  rest: { x: 25, y: 19 },  femur: 18, tibia: 20, bend: 1 },
    { id: 2, group: 1, mount: { x: 3, y: -6 }, rest: { x: 9, y: -28 },  femur: 17, tibia: 19, bend: -1 },
    { id: 3, group: 0, mount: { x: 3, y: 6 },  rest: { x: 9, y: 28 },   femur: 17, tibia: 19, bend: 1 },
    { id: 4, group: 0, mount: { x: -2, y: -6 }, rest: { x: -10, y: -27 }, femur: 17, tibia: 19, bend: -1 },
    { id: 5, group: 1, mount: { x: -2, y: 6 },  rest: { x: -10, y: 27 },  femur: 17, tibia: 19, bend: 1 },
    { id: 6, group: 1, mount: { x: -7, y: -5 }, rest: { x: -25, y: -19 }, femur: 18, tibia: 21, bend: -1 },
    { id: 7, group: 0, mount: { x: -7, y: 5 },  rest: { x: -25, y: 19 },  femur: 18, tibia: 21, bend: 1 },
  ];

  function solveTwoBoneIK(origin, target, L1, L2, bend) {
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const rawD = Math.hypot(dx, dy);
    const d = clamp(rawD, Math.abs(L1 - L2) + 1.5, (L1 + L2) * 0.99);
    const base = rawD > 1e-4 ? Math.atan2(dy, dx) : 0;
    const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
    const femurAng = base + bend * Math.acos(cosA);
    return {
      origin,
      knee: { x: origin.x + Math.cos(femurAng) * L1, y: origin.y + Math.sin(femurAng) * L1 },
      foot: { x: origin.x + Math.cos(base) * d, y: origin.y + Math.sin(base) * d },
    };
  }

  reg.register({
    id: 'spider',
    name: '机械蜘蛛 · IK',
    shortName: '机械蛛',
    tagline: '8足 2-Bone IK · 悬丝织码',
    accent: '#f59e0b',
    accentLight: '#d97706',
    icon: '✳',

    computeAnchor(target, vp) {
      return defaultPolitePerch(target, vp, { dx: 42, dy: -6, flipDy: -24, padX: 34, padY: 32 });
    },

    createState(spawnPos) {
      const angle = Math.PI;
      return {
        pos: { x: spawnPos.x, y: spawnPos.y },
        vel: { x: 0, y: 0 },
        angle,
        activeGroup: 0,
        weavePhase: 0,
        legs: LEG_CFGS.map((cfg) => {
          const rest = localToWorld(spawnPos, angle, cfg.rest);
          return {
            foot: { ...rest },
            start: { ...rest },
            target: { ...rest },
            p: 1,
            lift: 0,
            stepping: false,
            onCode: false,
          };
        }),
      };
    },

    onEvent(st, type, payload, fx) {
      const t = payload?.target;
      if (type === 'char' && t && payload.ch && payload.ch !== ' ' && payload.index % 2 === 0) {
        const isDel = payload.mode === 'del';
        fx.pushParticle({
          kind: 'mote',
          x: t.x,
          y: t.y,
          vx: (Math.random() - 0.5) * 44,
          vy: -14 - Math.random() * 28,
          gravity: 55,
          drag: 0.92,
          size: 1.8,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 0.34,
          color: isDel ? '#fb7185' : (payload.index % 4 === 0 ? '#fbbf24' : '#34d399'),
        });
      } else if (type === 'insert' && t) {
        fx.emitWave(t.rowY, t.rowLeft, Math.min(t.rowRight, t.rowLeft + 240), '#f59e0b');
        fx.emitBurst(t.rowLeft + 16, t.rowY, 5, ['#fbbf24', '#34d399'], { speed: 0.7 });
      } else if (type === 'lineComplete' && t) {
        fx.emitRing(t.x, t.y, '#34d399', 12);
      }
    },

    step(st, env, fx) {
      const { dt, anchor, target, casting } = env;
      const dx = anchor.x - st.pos.x;
      const dy = anchor.y - st.pos.y;
      const d = Math.hypot(dx, dy);

      const maxSpd = 290;
      const desiredVx = d > 2 ? (dx / d) * Math.min(maxSpd, d * 7.5) : 0;
      const desiredVy = d > 2 ? (dy / d) * Math.min(maxSpd, d * 7.5) : 0;
      st.vel.x = lerp(st.vel.x, desiredVx, clamp(dt * 11, 0, 1));
      st.vel.y = lerp(st.vel.y, desiredVy, clamp(dt * 11, 0, 1));
      st.pos.x += st.vel.x * dt;
      st.pos.y += st.vel.y * dt;

      const spd = Math.hypot(st.vel.x, st.vel.y);
      const lookAng = spd > 38 ? Math.atan2(st.vel.y, st.vel.x) : Math.atan2(target.y - st.pos.y, target.x - st.pos.x);
      st.angle = wrapAngle(st.angle + wrapAngle(lookAng - st.angle) * clamp(dt * 12, 0, 1));
      if (casting) st.weavePhase += dt * 11;

      // Alternating tetrapod gait: check if opposite group is still stepping
      const otherGroup = st.activeGroup === 0 ? 1 : 0;
      const otherStepping = st.legs.some((l, i) => LEG_CFGS[i].group === otherGroup && l.stepping);
      let anyTriggered = false;

      for (let i = 0; i < LEG_CFGS.length; i++) {
        const cfg = LEG_CFGS[i];
        const leg = st.legs[i];
        const lead = { x: st.vel.x * 0.08, y: st.vel.y * 0.08 };
        const ideal = localToWorld({ x: st.pos.x + lead.x, y: st.pos.y + lead.y }, st.angle, cfg.rest);

        if (leg.stepping) {
          leg.p = Math.min(1, leg.p + dt / 0.13);
          const ep = leg.p < 0.5 ? 2 * leg.p * leg.p : 1 - Math.pow(-2 * leg.p + 2, 2) / 2;
          leg.foot.x = lerp(leg.start.x, leg.target.x, ep);
          leg.foot.y = lerp(leg.start.y, leg.target.y, ep);
          leg.lift = Math.sin(leg.p * Math.PI) * 9;
          if (leg.p >= 1) {
            leg.stepping = false;
            leg.lift = 0;
            if (leg.onCode) fx.emitRing(leg.foot.x, leg.foot.y, '#fbbf24', 6);
          }
        } else {
          const err = dist(leg.foot, ideal);
          if (err > 12 && (cfg.group === st.activeGroup || !otherStepping || err > 26)) {
            leg.stepping = true;
            leg.p = 0;
            leg.start = { ...leg.foot };
            leg.target = { ...ideal };
            leg.onCode = Math.abs(ideal.y - target.rowY) < 18 && ideal.x < target.x + 14;
            anyTriggered = true;
          }
        }
      }
      if (anyTriggered) st.activeGroup = otherGroup;
    },

    render(ctx, st, env) {
      const { time, mode, casting, target, viewport, isLight } = env;
      const isDel = mode === 'del';
      const coreColor = isDel ? '#fb7185' : (mode === 'done' ? '#10b981' : (isLight ? '#d97706' : '#fbbf24'));
      const spinneret = localToWorld(st.pos, st.angle, { x: -16, y: 0 });

      // 1. Ceiling catenary silk lifeline
      const anchorTop = { x: clamp(st.pos.x, 60, viewport.width - 60), y: 0 };
      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(100,116,139,0.28)' : 'rgba(251,191,36,0.24)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(anchorTop.x, anchorTop.y);
      ctx.quadraticCurveTo((anchorTop.x + spinneret.x) * 0.5, (anchorTop.y + spinneret.y) * 0.5 + 14, spinneret.x, spinneret.y);
      ctx.stroke();
      ctx.restore();

      // 2. Solve & draw all 8 articulated 2-bone IK legs
      for (let i = 0; i < LEG_CFGS.length; i++) {
        const cfg = LEG_CFGS[i];
        const leg = st.legs[i];
        const origin = localToWorld(st.pos, st.angle, cfg.mount);
        const ik = solveTwoBoneIK(origin, leg.foot, cfg.femur, cfg.tibia, cfg.bend);
        const knee = { x: ik.knee.x, y: ik.knee.y - leg.lift * 0.8 };
        const foot = { x: ik.foot.x, y: ik.foot.y - leg.lift };

        ctx.save();
        ctx.lineCap = 'round';
        // Shadow
        ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.12)' : 'rgba(2,6,23,0.42)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(origin.x + 1, origin.y + 3);
        ctx.lineTo(knee.x + 2, knee.y + 4);
        ctx.lineTo(foot.x + 1, foot.y + 3);
        ctx.stroke();

        // Femur
        ctx.strokeStyle = isLight ? '#475569' : '#334155';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(origin.x, origin.y);
        ctx.lineTo(knee.x, knee.y);
        ctx.stroke();

        // Tibia
        ctx.strokeStyle = leg.onCode ? coreColor : (isLight ? '#64748b' : '#64748b');
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(knee.x, knee.y);
        ctx.lineTo(foot.x, foot.y);
        ctx.stroke();

        // Knee joint & glowing claw tip
        ctx.fillStyle = isLight ? '#1e293b' : '#0f172a';
        ctx.strokeStyle = leg.onCode ? coreColor : '#94a3b8';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(knee.x, knee.y, 1.9, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = leg.onCode ? (casting ? '#34d399' : coreColor) : '#94a3b8';
        ctx.beginPath();
        ctx.arc(foot.x, foot.y, leg.onCode ? 2.2 : 1.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 3. Dual chelicerae silk-weave lasers onto active caret
      if (casting) {
        const lTip = localToWorld(st.pos, st.angle, { x: 15, y: -4 });
        const rTip = localToWorld(st.pos, st.angle, { x: 15, y: 4 });
        ctx.save();
        ctx.strokeStyle = isDel ? 'rgba(251,113,133,0.82)' : 'rgba(52,211,153,0.85)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(lTip.x, lTip.y); ctx.lineTo(target.x, target.y);
        ctx.moveTo(rTip.x, rTip.y); ctx.lineTo(target.x, target.y);
        ctx.stroke();
        ctx.fillStyle = isDel ? '#fb7185' : '#34d399';
        ctx.beginPath();
        ctx.arc(target.x, target.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 4. Mechanical Spider Body (abdomen chevron + cephalothorax + 4 glowing eyes + pedipalps)
      ctx.save();
      ctx.translate(st.pos.x, st.pos.y);
      ctx.rotate(st.angle);
      const breath = 1 + Math.sin(time * 3.2) * 0.035;
      const palp = casting ? Math.sin(st.weavePhase * 1.4) * 0.35 : Math.sin(time * 3) * 0.08;

      for (const side of [-1, 1]) {
        ctx.save();
        ctx.translate(9, side * 3.2);
        ctx.rotate(side * (0.28 + palp));
        ctx.strokeStyle = casting ? coreColor : '#64748b';
        ctx.lineWidth = 1.8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(0, 0); ctx.lineTo(6.5, side * 1.5); ctx.lineTo(10.5, -side * 1.2);
        ctx.stroke();
        ctx.restore();
      }

      // Abdomen
      ctx.fillStyle = isLight ? '#334155' : '#1e293b';
      ctx.strokeStyle = isLight ? '#64748b' : '#475569';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.ellipse(-9, 0, 10.5 * breath, 7.6 * breath, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Core chevron
      ctx.strokeStyle = coreColor;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-13, -2.8); ctx.lineTo(-7.2, 0); ctx.lineTo(-13, 2.8);
      ctx.stroke();

      // Cephalothorax
      ctx.fillStyle = isLight ? '#475569' : '#334155';
      ctx.beginPath();
      ctx.ellipse(4.5, 0, 7.4, 5.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // 4 Optical sensors
      ctx.fillStyle = coreColor;
      for (const [ex, ey, er] of [[10, -1.9, 1.35], [10, 1.9, 1.35], [8.5, -3.8, 0.9], [8.5, 3.8, 0.9]]) {
        ctx.beginPath();
        ctx.arc(ex, ey, er, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    },
  });
})();
