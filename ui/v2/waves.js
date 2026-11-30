// Animated, pixelated waves. Each canvas is drawn at a low resolution and scaled up
// with CSS, so every wave is made of visible square pixels. Smaller pixels = smoother.
(function () {
  const LAYERS = [
    { color: '#fbe3f1', base: 0.22, amp: 0.13, freq: 1.0, speed: 0.45, phase: 0.0, foam: false },
    { color: '#f1e3fb', base: 0.34, amp: 0.13, freq: 1.4, speed: -0.6, phase: 1.2, foam: true },
    { color: '#dcbcf6', base: 0.46, amp: 0.12, freq: 1.8, speed: 0.8, phase: 2.6, foam: true },
    { color: '#bd7cea', base: 0.59, amp: 0.11, freq: 2.2, speed: -1.0, phase: 3.9, foam: true },
    { color: '#9a4fe0', base: 0.72, amp: 0.09, freq: 2.7, speed: 1.2, phase: 5.1, foam: false },
    { color: '#7d2fcf', base: 0.85, amp: 0.07, freq: 3.2, speed: -1.4, phase: 0.8, foam: false },
  ];

  // pixel: size of one wave pixel on screen, in CSS pixels.
  // rows: how many pixel rows tall the wave area is.
  function startWaves(canvas, pixel, rows) {
    const ctx = canvas.getContext('2d');
    const start = performance.now();
    let cols = 2;

    function measureWidth() {
      const rect = canvas.getBoundingClientRect();
      return rect.width || (canvas.parentElement && canvas.parentElement.clientWidth) || window.innerWidth;
    }

    function resize() {
      cols = Math.max(2, Math.ceil(measureWidth() / pixel));
      canvas.width = cols;
      canvas.height = rows;
    }

    function draw(now) {
      const t = (now - start) / 1000;
      ctx.clearRect(0, 0, cols, rows);

      LAYERS.forEach((layer, index) => {
        ctx.fillStyle = layer.color;
        for (let x = 0; x < cols; x++) {
          const u = x / cols;
          const wave =
            Math.sin(u * Math.PI * 2 * layer.freq + t * layer.speed + layer.phase) * layer.amp +
            Math.sin(u * Math.PI * 2 * (layer.freq * 0.5) - t * layer.speed * 0.6 + index) *
              (layer.amp * 0.4);
          const top = Math.round((layer.base + wave) * rows);
          const h = rows - top;
          if (h > 0) ctx.fillRect(x, top, 1, h);

          // Foam: a lighter pixel on the crest, moving slowly along the wave.
          if (layer.foam && h > 0 && (x + Math.floor(t * 6)) % 9 === 0) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
            ctx.fillRect(x, top, 1, 1);
            ctx.fillStyle = layer.color;
          }
        }
      });

      requestAnimationFrame(draw);
    }

    resize();
    window.addEventListener('resize', resize);
    setTimeout(resize, 150);
    requestAnimationFrame(draw);
  }

  const hero = document.getElementById('waves');
  if (hero) startWaves(hero, 4, 34);

  const background = document.getElementById('bg-waves');
  if (background) startWaves(background, 8, 40);
})();
