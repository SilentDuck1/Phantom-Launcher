// Animated, pixelated waves. Each canvas is drawn at a low resolution and scaled up
// with CSS, so every wave is made of visible square pixels.
(function () {
  // Layers from back to front. Colour, height, amplitude, speed and shape.
  const LAYERS = [
    { color: '#f9dcec', base: 0.24, amp: 0.16, freq: 1.1, speed: 0.5, phase: 0.0, foam: false },
    { color: '#eedcfa', base: 0.36, amp: 0.15, freq: 1.5, speed: -0.7, phase: 1.2, foam: true },
    { color: '#d6b0f4', base: 0.49, amp: 0.14, freq: 1.9, speed: 0.9, phase: 2.6, foam: true },
    { color: '#b570e8', base: 0.62, amp: 0.12, freq: 2.4, speed: -1.1, phase: 3.9, foam: true },
    { color: '#9148dc', base: 0.75, amp: 0.10, freq: 2.9, speed: 1.3, phase: 5.1, foam: false },
    { color: '#7d2fcf', base: 0.87, amp: 0.07, freq: 3.5, speed: -1.5, phase: 0.8, foam: false },
  ];

  // pixel: size of one wave pixel on screen, in CSS pixels (bigger = chunkier).
  // rows: how many pixel rows tall the wave area is.
  function startWaves(canvas, pixel, rows) {
    const ctx = canvas.getContext('2d');
    const start = performance.now();
    let cols = 2;

    // Measure the real on-screen width. Fall back to the window width if layout isn't ready.
    function measureWidth() {
      const rect = canvas.getBoundingClientRect();
      return rect.width || canvas.parentElement.clientWidth || window.innerWidth;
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
              (layer.amp * 0.5);
          const top = Math.round((layer.base + wave) * rows);
          const h = rows - top;
          if (h > 0) ctx.fillRect(x, top, 1, h);

          // Foam: a lighter pixel on the crest, sprinkled every few columns.
          if (layer.foam && h > 0 && (x + Math.floor(t * 4)) % 5 === 0) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
            ctx.fillRect(x, top, 1, 1);
            ctx.fillStyle = layer.color;
          }
        }
      });

      requestAnimationFrame(draw);
    }

    resize();
    window.addEventListener('resize', resize);
    // Layout can settle after the first frame, so measure again shortly after start.
    setTimeout(resize, 150);
    requestAnimationFrame(draw);
  }

  const hero = document.getElementById('waves');
  if (hero) startWaves(hero, 6, 20);

  const background = document.getElementById('bg-waves');
  if (background) startWaves(background, 10, 30);
})();
