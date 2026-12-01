(() => {
  // Extensible Pet Character Registry & Pure Canvas Drawing Helpers
  // Third-party pet scripts can also register new archetypes via window.LiveCanvasPetRegistry.register(def)
  const pets = new Map();
  const order = [];
  const listeners = new Set();

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function dist(a, b) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function localToWorld(pos, angle, local) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return {
      x: pos.x + local.x * c - local.y * s,
      y: pos.y + local.x * s + local.y * c,
    };
  }

  // Standard polite hover perch: sits in open air ahead of the caret without obscuring active or previous line
  function defaultPolitePerch(target, vp, opts = null) {
    const dx = opts?.dx ?? 36;
    const dy = opts?.dy ?? -8;
    const flipDy = opts?.flipDy ?? -22;
    const padX = opts?.padX ?? 28;
    const padY = opts?.padY ?? 26;
    let px = target.x + dx;
    let py = target.y + dy;
    const inControls = px > vp.width - 185 && py < 52;
    if (px > vp.width - padX || inControls) {
      px = Math.max(58, target.x - dx);
      py = target.y + flipDy;
    }
    if (py < padY) {
      py = Math.min(vp.height - padY, target.y + Math.abs(flipDy) + 6);
    }
    return {
      x: clamp(px, padX, Math.max(padX, vp.width - padX)),
      y: clamp(py, padY, Math.max(padY, vp.height - padY)),
      lookX: target.x,
      lookY: target.y,
    };
  }

  // Crisp 4-point Gemini sparkle silhouette (concave diamond)
  function drawSparkStar(ctx, x, y, r, rot = 0) {
    const inner = r * 0.24;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const rad = i % 2 === 0 ? r : inner;
      const a = (i * Math.PI) / 4;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Authentic faceted 4-point concave Gemini prism star (inspired by codespider-studio drawFourPointPrismStar)
  function drawPrismStar(ctx, x, y, outerR, rot, isLight) {
    const rx = outerR * 0.94;
    const ry = outerR * 1.14;
    const wx = rx * 0.14;
    const wy = ry * 0.14;
    const quads = isLight
      ? [
          [[0, -ry], [wx, -wy], [rx, 0], '#38bdf8'],
          [[rx, 0], [wx, wy], [0, ry], '#6366f1'],
          [[0, ry], [-wx, wy], [-rx, 0], '#db2777'],
          [[-rx, 0], [-wx, -wy], [0, -ry], '#2563eb'],
        ]
      : [
          [[0, -ry], [wx, -wy], [rx, 0], '#7dd3fc'],
          [[rx, 0], [wx, wy], [0, ry], '#818cf8'],
          [[0, ry], [-wx, wy], [-rx, 0], '#ec4899'],
          [[-rx, 0], [-wx, -wy], [0, -ry], '#60a5fa'],
        ];

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    for (const [a, c, b, fill] of quads) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(a[0], a[1]);
      ctx.quadraticCurveTo(c[0], c[1], b[0], b[1]);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = isLight ? 'rgba(255,255,255,0.85)' : '#fde68a';
    ctx.lineWidth = Math.max(0.75, outerR * 0.085);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, -ry);
    ctx.quadraticCurveTo(wx, -wy, rx, 0);
    ctx.quadraticCurveTo(wx, wy, 0, ry);
    ctx.quadraticCurveTo(-wx, wy, -rx, 0);
    ctx.quadraticCurveTo(-wx, -wy, 0, -ry);
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 0.92;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1, outerR * 0.13), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawCurvedBeam(ctx, x0, y0, x1, y1, colorA, colorB, alpha, lift = 10) {
    const mx = (x0 + x1) * 0.5;
    const my = Math.min(y0, y1) - lift;
    const grad = ctx.createLinearGradient(x0, y0, x1, y1);
    grad.addColorStop(0, colorA);
    grad.addColorStop(1, colorB);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = grad;
    ctx.globalAlpha = alpha * 0.25;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(mx, my, x1, y1);
    ctx.stroke();

    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(mx, my, x1, y1);
    ctx.stroke();
    ctx.restore();
    return { mx, my };
  }

  function evalQuad(x0, y0, mx, my, x1, y1, t) {
    const inv = 1 - t;
    return {
      x: inv * inv * x0 + 2 * inv * t * mx + t * t * x1,
      y: inv * inv * y0 + 2 * inv * t * my + t * t * y1,
    };
  }

  const registry = {
    register(def) {
      if (!def || typeof def.id !== 'string') return;
      if (!pets.has(def.id)) order.push(def.id);
      pets.set(def.id, def);
      for (const fn of listeners) {
        try { fn(def); } catch {}
      }
    },
    get(id) {
      return pets.get(id) || pets.get(order[0]) || null;
    },
    list() {
      return order.map((id) => pets.get(id)).filter(Boolean);
    },
    onRegister(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    math: { clamp, lerp, dist, wrapAngle, localToWorld, defaultPolitePerch, evalQuad },
    draw: { drawSparkStar, drawPrismStar, drawCurvedBeam },
  };

  window.LiveCanvasPetRegistry = registry;
})();
