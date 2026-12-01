// The Gallery tab: screenshots from every setup.
// ---------------------------------------------------------------------------------------------
// Screenshot gallery

let shots = [];
const thumbObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const img = entry.target;
    thumbObserver.unobserve(img);
    window.phantom.shotThumb(img.dataset.path).then((src) => { if (src) img.src = src; }).catch(() => {});
  }
}, { rootMargin: '200px' });

async function loadGallery() {
  shots = await window.phantom.listShots().catch(() => []);
  const grid = $('gallery-grid');
  grid.innerHTML = '';
  $('gallery-empty').hidden = shots.length > 0;
  $('gallery-count').textContent = shots.length ? `${shots.length} screenshot${shots.length === 1 ? '' : 's'}` : '';
  shots.forEach((shot, i) => {
    const b = el('button', 'shot');
    b.title = shot.name;
    const img = el('img');
    img.alt = shot.name;
    img.dataset.path = shot.path;
    b.append(img, el('span', '', `${formatDate(shot.at)} · ${shot.version}`));
    b.addEventListener('click', () => showShot(i));
    grid.append(b);
    thumbObserver.observe(img);
  });
}

async function showShot(index) {
  const shot = shots[index];
  if (!shot) return;
  let src;
  try {
    src = await window.phantom.shotFull(shot.path);
  } catch (err) {
    toast(err.message);
    return;
  }
  openModal((card) => {
    const img = el('img', 'viewer');
    img.src = src;
    img.alt = shot.name;
    card.append(img);
    const meta = el('p', 'muted', `${shot.name} · ${setupLabel(shot.version)} · ${index + 1} of ${shots.length}`);
    meta.style.marginTop = '10px';
    card.append(meta);
    const prev = iconButton('prev', 'Previous', () => showShot(index - 1));
    const next = iconButton('next', 'Next', () => showShot(index + 1));
    prev.disabled = index === 0;
    next.disabled = index === shots.length - 1;
    card.append(actions(
      prev,
      next,
      button('Copy', 'ghost', async () => { await window.phantom.copyShot(shot.path); toast('Copied to the clipboard.'); }),
      button('Show in folder', 'ghost', () => window.phantom.revealShot(shot.path)),
      button('Delete', 'ghost', async () => {
        await window.phantom.deleteShot(shot.path);
        toast('Moved to the Recycle Bin.');
        closeModal();
        loadGallery();
      }),
      button('Close', 'primary text-btn', closeModal),
    ));
  }, {
    wide: true,
    onKey: (e) => {
      if (e.key === 'ArrowLeft' && index > 0) showShot(index - 1);
      if (e.key === 'ArrowRight' && index < shots.length - 1) showShot(index + 1);
    },
  });
}
