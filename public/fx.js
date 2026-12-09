/* One shared canvas for all particles. requestAnimationFrame runs only while
   particles exist, so typing in the editor is never blocked. */
(function () {
  const canvas = document.getElementById("fxCanvas");
  if (!canvas) {
    window.FX = { burst() {}, resize() {} };
    return;
  }
  const g = canvas.getContext("2d");
  let particles = [];
  let running = false;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(innerWidth * dpr);
    canvas.height = Math.floor(innerHeight * dpr);
    canvas.style.width = innerWidth + "px";
    canvas.style.height = innerHeight + "px";
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  addEventListener("resize", resize, { passive: true });

  function frame() {
    g.clearRect(0, 0, innerWidth, innerHeight);
    particles = particles.filter((p) => p.life > 0);
    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += p.gravity;
      p.vx *= 0.99;
      p.life -= 1;
      g.globalAlpha = Math.max(0, p.life / p.maxLife) * 0.9;
      g.fillStyle = p.color;
      g.beginPath();
      g.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      g.fill();
    }
    g.globalAlpha = 1;
    if (particles.length) requestAnimationFrame(frame);
    else running = false;
  }

  function burst(x, y, opts = {}) {
    if (reduced) return;
    const count = opts.count || 24;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const speed = (opts.speed || 2.2) * (0.4 + Math.random());
      const life = 40 + Math.floor(Math.random() * 50);
      particles.push({
        x, y,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed - 0.6,
        gravity: opts.gravity ?? 0.03,
        size: 1 + Math.random() * 2.2,
        color: opts.color || "#D4A63A",
        life, maxLife: life,
      });
    }
    if (!running) { running = true; requestAnimationFrame(frame); }
  }

  window.FX = { burst, resize };
})();
