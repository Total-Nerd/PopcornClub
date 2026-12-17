import { useEffect, useRef, useState } from 'react';
import {
  FESTIVE_BURST_EVENT,
  FESTIVE_CHANGE_EVENT,
  FESTIVE_INTENSITY_STORAGE_KEY,
  FESTIVE_MODE_STORAGE_KEY,
  FESTIVE_STORAGE_KEY,
  getFestiveEffectsIntensity,
  getFestiveEffectsMode,
  resolveActiveFestiveEffect,
} from '../utils/festiveEffects';

const rand = (min, max) => min + Math.random() * (max - min);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const SURFACE_SELECTOR = [
  '.glass-panel',
  '.media-card',
  '.plex-session-card',
  '.calendar-week-column',
  '.btn-primary',
  '.btn-secondary',
  '.watch-together-banner-top',
].join(', ');

const createSurfaceTracker = () => {
  const surfaceRects = new Map();
  let refreshTimer = null;

  const refreshSurfaces = () => {
    surfaceRects.clear();
    const elements = document.querySelectorAll(SURFACE_SELECTOR);
    for (let i = 0; i < elements.length; i += 1) {
      const el = elements[i];
      const rect = el.getBoundingClientRect();
      if (rect.width >= 24 && rect.height >= 16) {
        surfaceRects.set(el, rect);
      }
    }
  };

  const updateRects = () => {
    surfaceRects.forEach((_, el) => {
      if (!el.isConnected) {
        surfaceRects.delete(el);
      } else {
        surfaceRects.set(el, el.getBoundingClientRect());
      }
    });
  };

  const scheduleRefresh = (delay = 300) => {
    if (refreshTimer !== null) return;
    refreshTimer = window.setTimeout(() => {
      refreshTimer = null;
      refreshSurfaces();
    }, delay);
  };

  refreshSurfaces();

  const domObserver = new MutationObserver(() => {
    scheduleRefresh(300);
  });
  if (document.body) {
    domObserver.observe(document.body, { childList: true, subtree: true });
  }

  window.addEventListener('scroll', updateRects, { capture: true, passive: true });
  window.addEventListener('resize', refreshSurfaces);

  return {
    getRect: (el) => surfaceRects.get(el) || null,
    getSurfaces: () => surfaceRects,
    cleanup: () => {
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
      }
      domObserver.disconnect();
      window.removeEventListener('scroll', updateRects, { capture: true });
      window.removeEventListener('resize', refreshSurfaces);
    },
  };
};

const createSettlingParticleRenderer = ({
  densityDivisor = 30,
  minCount = 18,
  maxCount = 50,
  maxSettled = 140,
  settleChance = 0.45,
  holdFramesRange = [600, 1080],
  stackStep = 1.6,
  maxStack = 9,
  surfaceEdge = 'top',
  direction = 1, // 1 = falling down, -1 = rising up
  burstCount = 80,
  burstWindStrength = 5.0,
  burstSpeedMultiplier = 2.2,
  spawn,
  drawParticle,
  drawSettled,
}) => {
  return (initialWidth, initialHeight, intensityMultiplier = 1) => {
    const tracker = createSurfaceTracker();
    const baseCount = Math.min(maxCount, Math.max(minCount, Math.floor(initialWidth / densityDivisor)));
    const count = Math.max(4, Math.round(baseCount * intensityMultiplier));
    const effectiveMaxSettled = Math.max(8, Math.round(maxSettled * intensityMultiplier));
    const effectiveBurstCount = Math.max(10, Math.round(burstCount * intensityMultiplier));
    const particles = Array.from({ length: count }, () =>
      spawn(initialWidth, initialHeight, true)
    );
    const burstParticles = [];
    const settled = [];

    let burstUntil = 0;
    let windX = 0;
    let windDir = 1;

    const onBurst = () => {
      burstUntil = performance.now() + 2800;
      windDir = Math.random() < 0.5 ? 1 : -1;

      for (let i = 0; i < settled.length; i += 1) {
        if (Math.random() < 0.45) {
          settled[i].fading = true;
        }
      }

      const w = window.innerWidth;
      const h = window.innerHeight;
      while (burstParticles.length < effectiveBurstCount) {
        const bp = spawn(w, h, true);
        bp.speedY *= burstSpeedMultiplier;
        bp.opacity = Math.min(0.95, bp.opacity + 0.2);
        burstParticles.push(bp);
      }
    };

    const render = (ctx, w, h, isLightTheme) => {
      const isBurst = performance.now() < burstUntil;
      const targetWind = isBurst ? windDir * burstWindStrength : 0;
      windX += (targetWind - windX) * (isBurst ? 0.12 : 0.04);

      // Draw & age settled particles anchored to their UI elements
      for (let i = settled.length - 1; i >= 0; i -= 1) {
        const s = settled[i];
        const rect = tracker.getRect(s.el);
        if (!s.el.isConnected || !rect) {
          settled.splice(i, 1);
          continue;
        }

        s.age += 1;
        if (s.age >= s.holdFrames || s.fading) {
          s.opacity -= s.fading ? 0.035 : 0.008;
        }
        if (s.opacity <= 0.02) {
          settled.splice(i, 1);
          continue;
        }

        if (rect.bottom < -30 || rect.top > h + 30) {
          continue;
        }

        const anchorY = surfaceEdge === 'bottom' ? rect.bottom : rect.top;
        const drawX = rect.left + s.offsetX;
        const drawY = anchorY + s.offsetY;

        if (drawSettled) {
          drawSettled(ctx, s, drawX, drawY, isLightTheme);
        } else {
          drawParticle(ctx, { ...s, x: drawX, y: drawY }, isLightTheme);
        }
      }

      // Draw & update temporary burst particles
      for (let i = burstParticles.length - 1; i >= 0; i -= 1) {
        const bp = burstParticles[i];
        bp.phase += bp.driftFreq;
        bp.y += direction * bp.speedY;
        bp.x += (bp.speedX || 0) + Math.sin(bp.phase) * bp.driftAmp + windX;
        if (bp.rotSpeed) bp.rotation += bp.rotSpeed;

        if (isBurst) {
          if (direction === 1 && bp.y > h + 25) bp.y = rand(-35, -10);
          if (direction === -1 && bp.y < -25) bp.y = h + rand(10, 35);
          if (bp.x > w + 25) bp.x = -20;
          if (bp.x < -25) bp.x = w + 20;
        } else {
          bp.opacity -= 0.022;
          if (bp.opacity <= 0.02 || bp.y > h + 30 || bp.y < -30) {
            burstParticles.splice(i, 1);
            continue;
          }
        }

        drawParticle(ctx, bp, isLightTheme);
      }

      // Draw & update ambient particles
      const surfaces = tracker.getSurfaces();
      for (let i = 0; i < particles.length; i += 1) {
        const p = particles[i];
        const prevY = p.y;
        p.phase += p.driftFreq;
        p.y += direction * (isBurst ? p.speedY * burstSpeedMultiplier : p.speedY);
        p.x += (p.speedX || 0) + Math.sin(p.phase) * p.driftAmp + windX;
        if (p.rotSpeed) p.rotation += p.rotSpeed;

        if (p.x > w + 20) p.x = -20;
        if (p.x < -20) p.x = w + 20;

        let landed = false;
        if (!isBurst && settled.length < effectiveMaxSettled && Math.random() < settleChance) {
          for (const [el, rect] of surfaces.entries()) {
            if (rect.top < 6 || rect.top > h - 8) continue;
            if (rect.right <= 8 || rect.left >= w - 8) continue;

            const edgeY = surfaceEdge === 'bottom' ? rect.bottom : rect.top;
            const crossedEdge =
              direction === 1
                ? prevY <= edgeY && p.y >= edgeY
                : prevY >= edgeY && p.y <= edgeY;

            if (crossedEdge && p.x >= rect.left + 6 && p.x <= rect.right - 6) {
              const offsetX = p.x - rect.left;
              let nearby = 0;
              for (let k = 0; k < settled.length; k += 1) {
                if (settled[k].el === el && Math.abs(settled[k].offsetX - offsetX) < 12) {
                  nearby += 1;
                }
              }
              const stackOffset = Math.min(maxStack, nearby * stackStep);
              const baseOffsetY =
                surfaceEdge === 'bottom'
                  ? (p.radius || p.size || 4) * 0.4 + stackOffset
                  : -((p.radius || p.size || 4) * 0.35 + stackOffset);

              settled.push({
                ...p,
                el,
                offsetX,
                offsetY: baseOffsetY,
                opacity: Math.min(0.9, p.opacity + 0.12),
                age: 0,
                holdFrames: Math.floor(rand(holdFramesRange[0], holdFramesRange[1])),
                fading: false,
              });
              particles[i] = spawn(w, h, false);
              landed = true;
              break;
            }
          }
        }

        if (landed) continue;

        if ((direction === 1 && p.y > h + 25) || (direction === -1 && p.y < -25)) {
          particles[i] = spawn(w, h, false);
          continue;
        }

        drawParticle(ctx, p, isLightTheme);
      }
    };

    return {
      render,
      onBurst,
      cleanup: () => tracker.cleanup(),
    };
  };
};

const createSnowRenderer = createSettlingParticleRenderer({
  densityDivisor: 28,
  minCount: 22,
  maxCount: 55,
  maxSettled: 220,
  settleChance: 0.5,
  holdFramesRange: [650, 1150],
  stackStep: 1.5,
  maxStack: 10,
  burstCount: 110,
  burstWindStrength: 5.5,
  burstSpeedMultiplier: 2.4,
  spawn: (w, h, randomY) => ({
    x: Math.random() * w,
    y: randomY ? Math.random() * h : rand(-30, -10),
    radius: rand(1.2, 3.6),
    speedY: rand(0.45, 1.55),
    driftAmp: rand(0.25, 0.85),
    driftFreq: rand(0.008, 0.023),
    phase: rand(0, Math.PI * 2),
    opacity: rand(0.28, 0.75),
  }),
  drawParticle: (ctx, f, isLightTheme) => {
    ctx.beginPath();
    ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
    ctx.fillStyle = isLightTheme
      ? `rgba(100, 116, 139, ${f.opacity * 0.65})`
      : `rgba(255, 255, 255, ${f.opacity})`;
    ctx.fill();
  },
  drawSettled: (ctx, s, x, y, isLightTheme) => {
    ctx.beginPath();
    ctx.ellipse(x, y, s.radius * 1.3, s.radius * 0.72, 0, 0, Math.PI * 2);
    ctx.fillStyle = isLightTheme
      ? `rgba(100, 116, 139, ${s.opacity * 0.7})`
      : `rgba(255, 255, 255, ${s.opacity})`;
    ctx.fill();
  },
});

const LEAF_COLORS = ['#d97706', '#ea580c', '#dc2626', '#eab308', '#b45309'];

const createLeavesRenderer = createSettlingParticleRenderer({
  densityDivisor: 48,
  minCount: 16,
  maxCount: 34,
  maxSettled: 120,
  settleChance: 0.45,
  holdFramesRange: [650, 1150],
  stackStep: 1.8,
  maxStack: 10,
  burstCount: 65,
  burstWindStrength: 6.0,
  burstSpeedMultiplier: 2.1,
  spawn: (w, h, randomY) => ({
    x: Math.random() * w,
    y: randomY ? Math.random() * h : rand(-40, -15),
    size: rand(5, 10),
    speedY: rand(0.55, 1.35),
    driftAmp: rand(0.4, 1.15),
    driftFreq: rand(0.01, 0.022),
    phase: rand(0, Math.PI * 2),
    rotation: rand(0, Math.PI * 2),
    rotSpeed: rand(-0.025, 0.025),
    color: pick(LEAF_COLORS),
    opacity: rand(0.35, 0.68),
  }),
  drawParticle: (ctx, l) => {
    ctx.save();
    ctx.translate(l.x, l.y);
    ctx.rotate(l.rotation);
    ctx.globalAlpha = l.opacity;
    ctx.fillStyle = l.color;
    ctx.beginPath();
    ctx.moveTo(0, -l.size);
    ctx.quadraticCurveTo(l.size * 0.85, -l.size * 0.15, 0, l.size);
    ctx.quadraticCurveTo(-l.size * 0.85, -l.size * 0.15, 0, -l.size);
    ctx.fill();
    ctx.restore();
  },
});

const BLOSSOM_COLORS = ['#fbcfe8', '#f9a8d4', '#f472b6'];

const createBlossomsRenderer = createSettlingParticleRenderer({
  densityDivisor: 42,
  minCount: 18,
  maxCount: 38,
  maxSettled: 130,
  settleChance: 0.42,
  holdFramesRange: [600, 1050],
  stackStep: 1.4,
  maxStack: 8,
  burstCount: 75,
  burstWindStrength: 4.8,
  burstSpeedMultiplier: 2.0,
  spawn: (w, h, randomY) => ({
    x: Math.random() * w,
    y: randomY ? Math.random() * h : rand(-30, -10),
    size: rand(4, 7.5),
    speedY: rand(0.45, 1.15),
    speedX: rand(0.15, 0.55),
    driftAmp: 0.45,
    driftFreq: rand(0.012, 0.025),
    phase: rand(0, Math.PI * 2),
    rotation: rand(0, Math.PI * 2),
    rotSpeed: rand(-0.02, 0.02),
    color: pick(BLOSSOM_COLORS),
    opacity: rand(0.35, 0.7),
  }),
  drawParticle: (ctx, b, isLightTheme) => {
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.rotation);
    ctx.globalAlpha = isLightTheme ? b.opacity * 0.85 : b.opacity;
    ctx.fillStyle = isLightTheme ? '#ec4899' : b.color;
    ctx.beginPath();
    ctx.ellipse(0, 0, b.size * 0.55, b.size, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  },
});

const createPumpkinRenderer = createSettlingParticleRenderer({
  densityDivisor: 95,
  minCount: 10,
  maxCount: 18,
  maxSettled: 40,
  settleChance: 0.35,
  holdFramesRange: [550, 950],
  stackStep: 2.0,
  maxStack: 6,
  burstCount: 28,
  burstWindStrength: 3.5,
  burstSpeedMultiplier: 2.1,
  spawn: (w, h, randomY) => ({
    x: Math.random() * w,
    y: randomY ? Math.random() * h : rand(-60, -25),
    size: rand(10, 17),
    speedY: rand(0.35, 0.85),
    driftAmp: rand(0.25, 0.65),
    driftFreq: rand(0.006, 0.015),
    phase: rand(0, Math.PI * 2),
    rotation: rand(-0.25, 0.25),
    rotSpeed: rand(-0.006, 0.006),
    opacity: rand(0.32, 0.62),
  }),
  drawParticle: (ctx, p, isLightTheme) => {
    const r = p.size;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rotation);
    ctx.globalAlpha = isLightTheme ? p.opacity * 0.85 : p.opacity;

    ctx.fillStyle = '#4d7c0f';
    ctx.beginPath();
    ctx.roundRect(-r * 0.14, -r * 1.05, r * 0.28, r * 0.42, r * 0.08);
    ctx.fill();

    ctx.fillStyle = '#f97316';
    ctx.beginPath();
    ctx.ellipse(-r * 0.36, 0, r * 0.46, r * 0.72, 0, 0, Math.PI * 2);
    ctx.ellipse(r * 0.36, 0, r * 0.46, r * 0.72, 0, 0, Math.PI * 2);
    ctx.ellipse(0, 0, r * 0.52, r * 0.78, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isLightTheme ? '#431407' : '#fef08a';
    ctx.beginPath();
    ctx.moveTo(-r * 0.34, -r * 0.08);
    ctx.lineTo(-r * 0.14, -r * 0.28);
    ctx.lineTo(-r * 0.08, -r * 0.06);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(r * 0.34, -r * 0.08);
    ctx.lineTo(r * 0.14, -r * 0.28);
    ctx.lineTo(r * 0.08, -r * 0.06);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.arc(0, r * 0.14, r * 0.36, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.lineTo(0, r * 0.32);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  },
});

const HEART_COLORS = ['#f43f5e', '#ec4899', '#fb7185'];

const createHeartsRenderer = createSettlingParticleRenderer({
  densityDivisor: 65,
  minCount: 12,
  maxCount: 24,
  maxSettled: 60,
  settleChance: 0.38,
  holdFramesRange: [550, 950],
  stackStep: 1.5,
  maxStack: 7,
  surfaceEdge: 'bottom',
  direction: -1,
  burstCount: 45,
  burstWindStrength: 3.2,
  burstSpeedMultiplier: 2.2,
  spawn: (w, h, randomY) => ({
    x: Math.random() * w,
    y: randomY ? Math.random() * h : h + rand(15, 45),
    size: rand(5, 9),
    speedY: rand(0.4, 0.95),
    driftAmp: rand(0.25, 0.65),
    driftFreq: rand(0.01, 0.022),
    phase: rand(0, Math.PI * 2),
    color: pick(HEART_COLORS),
    opacity: rand(0.25, 0.55),
  }),
  drawParticle: (ctx, heart) => {
    const s = heart.size;
    ctx.save();
    ctx.translate(heart.x, heart.y);
    ctx.globalAlpha = heart.opacity;
    ctx.fillStyle = heart.color;
    ctx.beginPath();
    ctx.moveTo(0, s * 0.35);
    ctx.bezierCurveTo(-s, -s * 0.35, -s * 0.55, -s * 1.1, 0, -s * 0.45);
    ctx.bezierCurveTo(s * 0.55, -s * 1.1, s, -s * 0.35, 0, s * 0.35);
    ctx.fill();
    ctx.restore();
  },
});

const FIREWORK_COLORS = ['#fbbf24', '#38bdf8', '#f472b6', '#a78bfa', '#34d399', '#fb7185'];

const createFireworksRenderer = (_w, _h, intensityMultiplier = 1) => {
  const sparks = [];
  let frameCounter = 0;
  let nextBurstFrame = 25;
  let finaleUntil = 0;
  const freqScale = Math.max(0.35, intensityMultiplier);

  const spawnBurst = (w, h) => {
    const cx = rand(w * 0.15, w * 0.85);
    const cy = rand(h * 0.12, h * 0.48);
    const color = pick(FIREWORK_COLORS);
    const count = Math.max(10, Math.floor(rand(18, 28) * (0.65 + 0.35 * freqScale)));
    for (let i = 0; i < count; i += 1) {
      const angle = (Math.PI * 2 * i) / count + rand(-0.12, 0.12);
      const speed = rand(1.1, 2.8);
      sparks.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 1,
        decay: rand(0.012, 0.02),
        radius: rand(1.3, 2.4),
        color,
      });
    }
  };

  const onBurst = () => {
    finaleUntil = performance.now() + 2800;
    const w = window.innerWidth;
    const h = window.innerHeight;
    spawnBurst(w, h);
    spawnBurst(w, h);
    spawnBurst(w, h);
    frameCounter = 0;
    nextBurstFrame = 16;
  };

  const render = (ctx, w, h) => {
    const isFinale = performance.now() < finaleUntil;
    frameCounter += 1;
    if (frameCounter >= nextBurstFrame) {
      spawnBurst(w, h);
      if (isFinale) spawnBurst(w, h);
      frameCounter = 0;
      nextBurstFrame = isFinale
        ? Math.max(8, Math.floor(rand(14, 24) / freqScale))
        : Math.max(25, Math.floor(rand(70, 150) / freqScale));
    }

    for (let i = sparks.length - 1; i >= 0; i -= 1) {
      const s = sparks[i];
      s.x += s.vx;
      s.y += s.vy;
      s.vy += 0.025;
      s.vx *= 0.985;
      s.life -= s.decay;

      if (s.life <= 0) {
        sparks.splice(i, 1);
        continue;
      }

      ctx.beginPath();
      ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2);
      ctx.globalAlpha = Math.max(0, s.life * 0.75);
      ctx.fillStyle = s.color;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };

  return { render, onBurst };
};

const EFFECT_RENDERERS = {
  snow: createSnowRenderer,
  pumpkins: createPumpkinRenderer,
  leaves: createLeavesRenderer,
  blossoms: createBlossomsRenderer,
  hearts: createHeartsRenderer,
  fireworks: createFireworksRenderer,
};

const CanvasOverlay = ({ effectId, intensity }) => {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const createRenderer = EFFECT_RENDERERS[effectId];
    if (!canvas || !createRenderer) return undefined;

    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let animationFrameId = null;
    let isLightTheme = document.documentElement.classList.contains('theme-light');

    const configureCanvas = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    configureCanvas();
    const rendererInstance = createRenderer(width, height, intensity / 50);
    const renderEffect =
      typeof rendererInstance === 'function' ? rendererInstance : rendererInstance.render;
    const onBurst =
      typeof rendererInstance === 'function' ? null : rendererInstance.onBurst;
    const cleanupRenderer =
      typeof rendererInstance === 'function' ? null : rendererInstance.cleanup;

    // Shared mobile shake detection across all festive effects
    let lastAccel = null;
    let shakeHits = 0;
    let lastHitTime = 0;
    let lastShakeTrigger = 0;

    const handleDeviceMotion = (event) => {
      if (!onBurst) return;
      const acc = event.acceleration && event.acceleration.x !== null
        ? event.acceleration
        : event.accelerationIncludingGravity;
      if (!acc || acc.x === null || acc.y === null || acc.z === null) return;

      if (lastAccel) {
        const delta =
          Math.abs(acc.x - lastAccel.x) +
          Math.abs(acc.y - lastAccel.y) +
          Math.abs(acc.z - lastAccel.z);

        const now = performance.now();
        if (delta > 20) {
          shakeHits = now - lastHitTime < 550 ? shakeHits + 1 : 1;
          lastHitTime = now;

          if ((shakeHits >= 2 || delta > 32) && now - lastShakeTrigger > 3000) {
            lastShakeTrigger = now;
            shakeHits = 0;
            onBurst();
          }
        }
      }

      lastAccel = { x: acc.x, y: acc.y, z: acc.z };
    };

    const handleBurstEvent = () => {
      if (onBurst) onBurst();
    };

    const handleResize = () => {
      configureCanvas();
    };

    const themeObserver = new MutationObserver(() => {
      isLightTheme = document.documentElement.classList.contains('theme-light');
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });

    const renderFrame = () => {
      if (document.hidden) {
        animationFrameId = null;
        return;
      }

      ctx.clearRect(0, 0, width, height);
      renderEffect(ctx, width, height, isLightTheme);
      animationFrameId = window.requestAnimationFrame(renderFrame);
    };

    const handleVisibilityChange = () => {
      if (!document.hidden && animationFrameId === null) {
        animationFrameId = window.requestAnimationFrame(renderFrame);
      }
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener(FESTIVE_BURST_EVENT, handleBurstEvent);
    if (typeof window.DeviceMotionEvent !== 'undefined') {
      window.addEventListener('devicemotion', handleDeviceMotion);
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    animationFrameId = window.requestAnimationFrame(renderFrame);

    return () => {
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
      }
      window.removeEventListener('resize', handleResize);
      window.removeEventListener(FESTIVE_BURST_EVENT, handleBurstEvent);
      if (typeof window.DeviceMotionEvent !== 'undefined') {
        window.removeEventListener('devicemotion', handleDeviceMotion);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      themeObserver.disconnect();
      if (cleanupRenderer) {
        cleanupRenderer();
      }
    };
  }, [effectId, intensity]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 9999,
      }}
    />
  );
};

const FestiveEffects = () => {
  const [mode, setMode] = useState(() => getFestiveEffectsMode());
  const [intensity, setIntensity] = useState(() => getFestiveEffectsIntensity());
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );

  useEffect(() => {
    const handleFestiveChange = (event) => {
      if (event?.detail && typeof event.detail.mode === 'string') {
        setMode(event.detail.mode);
      } else {
        setMode(getFestiveEffectsMode());
      }
      if (event?.detail && typeof event.detail.intensity === 'number') {
        setIntensity(event.detail.intensity);
      } else {
        setIntensity(getFestiveEffectsIntensity());
      }
    };

    const handleStorageChange = (event) => {
      if (event.key === FESTIVE_MODE_STORAGE_KEY || event.key === FESTIVE_STORAGE_KEY) {
        setMode(getFestiveEffectsMode());
      }
      if (event.key === FESTIVE_INTENSITY_STORAGE_KEY) {
        setIntensity(getFestiveEffectsIntensity());
      }
    };

    const motionQuery = window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    const handleMotionChange = (event) => {
      setPrefersReducedMotion(event.matches);
    };

    window.addEventListener(FESTIVE_CHANGE_EVENT, handleFestiveChange);
    window.addEventListener('storage', handleStorageChange);
    if (motionQuery) {
      motionQuery.addEventListener('change', handleMotionChange);
    }

    return () => {
      window.removeEventListener(FESTIVE_CHANGE_EVENT, handleFestiveChange);
      window.removeEventListener('storage', handleStorageChange);
      if (motionQuery) {
        motionQuery.removeEventListener('change', handleMotionChange);
      }
    };
  }, []);

  if (prefersReducedMotion) {
    return null;
  }

  const activeEffect = resolveActiveFestiveEffect(mode);
  if (!activeEffect || !EFFECT_RENDERERS[activeEffect.id]) {
    return null;
  }

  return <CanvasOverlay effectId={activeEffect.id} intensity={intensity} />;
};

export default FestiveEffects;
