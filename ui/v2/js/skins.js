// The 3D character, the account box, the Skins tab and the skin wardrobe.
// Skin rendering: draws the 64x64 (or old 64x32) skin as a front-facing character.
function loadImage(dataUri) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That image is not a usable skin.'));
    img.src = dataUri;
  });
}

// 3D character: the six body boxes, each face textured from the skin and turned by a slow sway.
// Skin layout follows the Minecraft model: each box's faces sit in one texture region.
function characterParts(modern) {
  const box = (part, x0, x1, y0, y1, z0, z1, u, v, w, h, d, opts = {}) => ({
    part, x0, x1, y0, y1, z0, z1, u, v, w, h, d, e: opts.e || 0, mirror: !!opts.mirror,
  });
  const parts = [
    box('head', -4, 4, 24, 32, -4, 4, 0, 0, 8, 8, 8),
    box('body', -4, 4, 12, 24, -2, 2, 16, 16, 8, 12, 4),
    box('rightArm', -8, -4, 12, 24, -2, 2, 40, 16, 4, 12, 4),
    box('leftArm', 4, 8, 12, 24, -2, 2, modern ? 32 : 40, modern ? 48 : 16, 4, 12, 4, { mirror: !modern }),
    box('rightLeg', -4, 0, 0, 12, -2, 2, 0, 16, 4, 12, 4),
    box('leftLeg', 0, 4, 0, 12, -2, 2, modern ? 16 : 0, modern ? 48 : 16, 4, 12, 4, { mirror: !modern }),
  ];
  if (modern) {
    parts.push(
      box('hat', -4, 4, 24, 32, -4, 4, 32, 0, 8, 8, 8, { e: 0.5 }),
      box('jacket', -4, 4, 12, 24, -2, 2, 16, 32, 8, 12, 4, { e: 0.25 }),
      box('rightSleeve', -8, -4, 12, 24, -2, 2, 40, 32, 4, 12, 4, { e: 0.25 }),
      box('leftSleeve', 4, 8, 12, 24, -2, 2, 48, 48, 4, 12, 4, { e: 0.25 }),
      box('rightPants', -4, 0, 0, 12, -2, 2, 0, 32, 4, 12, 4, { e: 0.25 }),
      box('leftPants', 0, 4, 0, 12, -2, 2, 0, 48, 4, 12, 4, { e: 0.25 }),
    );
  }
  return parts;
}

// The six faces of one box. A, B, C are 3D corners of the texture region: A is its top-left,
// B its top-right and C its bottom-left. Texture size is fw x fh.
function faceSpecs(b) {
  const x0 = b.x0 - b.e;
  const x1 = b.x1 + b.e;
  const y0 = b.y0 - b.e;
  const y1 = b.y1 + b.e;
  const z0 = b.z0 - b.e;
  const z1 = b.z1 + b.e;
  const { u, v, w, h, d } = b;
  return [
    { sx: u + d, sy: v + d, fw: w, fh: h, A: [x0, y1, z0], B: [x1, y1, z0], C: [x0, y0, z0], n: [0, 0, -1], shade: 0 },
    { sx: u + 2 * d + w, sy: v + d, fw: w, fh: h, A: [x1, y1, z1], B: [x0, y1, z1], C: [x1, y0, z1], n: [0, 0, 1], shade: 0.18 },
    { sx: u, sy: v + d, fw: d, fh: h, A: [x0, y1, z1], B: [x0, y1, z0], C: [x0, y0, z1], n: [-1, 0, 0], shade: 0.12 },
    { sx: u + d + w, sy: v + d, fw: d, fh: h, A: [x1, y1, z0], B: [x1, y1, z1], C: [x1, y0, z0], n: [1, 0, 0], shade: 0.12 },
    { sx: u + d, sy: v, fw: w, fh: d, A: [x0, y1, z1], B: [x1, y1, z1], C: [x0, y1, z0], n: [0, 1, 0], shade: 0 },
    { sx: u + d + w, sy: v, fw: w, fh: d, A: [x0, y0, z0], B: [x1, y0, z0], C: [x0, y0, z1], n: [0, -1, 0], shade: 0.3 },
  ];
}

function rotateYaw(p, yaw) {
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return [p[0] * cos + p[2] * sin, p[1], -p[0] * sin + p[2] * cos];
}

// Draws the character at one yaw angle onto a canvas that fills its CSS box.
function drawCharacterFrame(canvas, img, yaw, modern) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = false;

  const scale = (h * 0.92) / 32; // the model is 32 skin-pixels tall
  const cx = w / 2;
  const cy = h / 2;
  const project = (p) => {
    const r = rotateYaw(p, yaw);
    return { x: cx + r[0] * scale, y: cy - (p[1] - 16) * scale, z: r[2] };
  };

  const faces = [];
  for (const part of characterParts(modern)) {
    for (const f of faceSpecs(part)) {
      if (rotateYaw(f.n, yaw)[2] >= 0) continue; // faces away from the viewer
      const A = project(f.A);
      const B = project(f.B);
      const C = project(f.C);
      faces.push({ f, A, B, C, mirror: part.mirror, depth: (A.z + B.z + C.z) / 3 });
    }
  }
  // Painter's order: far faces first
  faces.sort((p, q) => q.depth - p.depth);

  for (const { f, A, B, C, mirror } of faces) {
    const a = mirror ? B : A;
    const b = mirror ? A : B;
    const exX = (b.x - a.x) / f.fw;
    const exY = (b.y - a.y) / f.fw;
    const eyX = (C.x - A.x) / f.fh;
    const eyY = (C.y - A.y) / f.fh;
    const D = { x: b.x + C.x - A.x, y: b.y + C.y - A.y };
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(D.x, D.y);
    ctx.lineTo(C.x, C.y);
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(dpr * exX, dpr * exY, dpr * eyX, dpr * eyY, dpr * a.x, dpr * a.y);
    ctx.drawImage(img, f.sx, f.sy, f.fw, f.fh, 0, 0, f.fw, f.fh);
    if (f.shade) {
      ctx.fillStyle = `rgba(0, 0, 0, ${f.shade})`;
      ctx.fillRect(0, 0, f.fw, f.fh);
    }
    ctx.restore();
  }
}

const characterViews = [];
let characterClock = null;

function tickCharacters(now) {
  if (characterClock === null) characterClock = now;
  const t = (now - characterClock) / 1000;
  const yaw = 0.45 + Math.sin(t * 0.6) * 0.35;
  for (const view of characterViews) {
    if (view.canvas.offsetParent !== null) drawCharacterFrame(view.canvas, view.img, yaw, view.modern);
  }
  requestAnimationFrame(tickCharacters);
}
requestAnimationFrame(tickCharacters);

async function drawCharacter(canvas, dataUri) {
  const index = characterViews.findIndex((v) => v.canvas === canvas);
  if (!dataUri) {
    if (index >= 0) characterViews.splice(index, 1);
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  const img = await loadImage(dataUri);
  const entry = { canvas, img, modern: img.height >= 64 };
  if (index >= 0) characterViews[index] = entry;
  else characterViews.push(entry);
  drawCharacterFrame(canvas, img, 0.45, entry.modern);
}

async function drawHead(canvas, dataUri) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!dataUri) return;
  const img = await loadImage(dataUri);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 8, 8, 8, 8, 0, 0, 8, 8);
  ctx.drawImage(img, 40, 8, 8, 8, 0, 0, 8, 8);
}

async function refreshSkin() {
  if (!signedIn) {
    $('profile-name').textContent = 'Not signed in';
    $('profile-sub').textContent = 'Sign in to show your skin';
    $('skin-current').textContent = 'Sign in to see your skin';
    await drawCharacter($('character'), null);
    await drawCharacter($('skin-character'), null);
    await drawHead($('profile-head'), null);
    await drawHead($('avatar'), null);
    return;
  }
  try {
    const skin = await window.phantom.getSkin();
    if (!skin) return;
    currentSkin = skin;
    $('profile-name').textContent = skin.name;
    $('profile-sub').textContent = skin.variant === 'slim' ? 'Slim arms' : 'Classic arms';
    $('account-name').textContent = skin.name;
    $('skin-current').textContent = `${skin.name} · ${skin.variant === 'slim' ? 'Slim' : 'Classic'} arms`;
    await drawCharacter($('character'), skin.dataUri);
    await drawCharacter($('skin-character'), skin.dataUri);
    await drawHead($('profile-head'), skin.dataUri);
    await drawHead($('avatar'), skin.dataUri);
  } catch (err) {
    toast(`Could not load your skin: ${err.message}`);
  }
}

// Account
function showAccount(name) {
  signedIn = !!name;
  $('account-name').textContent = name || 'Not signed in';
  $('signin').hidden = signedIn;
  $('signout').hidden = !signedIn;
  $('offline-name').hidden = signedIn;
  $('apply-skin').disabled = !signedIn || !skinBase64;
  refreshSkin();
}

$('signin').addEventListener('click', async () => {
  $('signin').disabled = true;
  toast('Starting Microsoft sign-in...');
  await window.phantom.signIn();
  $('signin').disabled = false;
});
$('signout').addEventListener('click', () => window.phantom.signOut());

// Skins: preview a chosen PNG on the character, then apply it
$('skin-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (file.type !== 'image/png') {
    toast('Pick a PNG file.');
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = reader.result;
    skinBase64 = dataUrl.split(',')[1];
    pickedSkinName = file.name.replace(/\.png$/i, '');
    try {
      await drawCharacter($('skin-character'), dataUrl);
      $('skin-current').textContent = `Preview of ${file.name}. Apply to make it your skin.`;
    } catch (err) {
      toast(err.message);
      skinBase64 = null;
    }
    $('apply-skin').disabled = !signedIn || !skinBase64;
  };
  reader.readAsDataURL(file);
});

$('apply-skin').addEventListener('click', async () => {
  if (!skinBase64) {
    toast('Choose a PNG first.');
    return;
  }
  $('apply-skin').disabled = true;
  toast('Uploading skin...');
  await window.phantom.applySkin({ base64: skinBase64, variant: $('skin-variant').value });
  skinBase64 = null;
  $('skin-file').value = '';
  $('apply-skin').disabled = !signedIn;
  refreshSkin();
});

// ---------------------------------------------------------------------------------------------
// Skin wardrobe

async function loadWardrobe() {
  const skins = await window.phantom.listWardrobe().catch(() => []);
  const grid = $('wardrobe-list');
  grid.innerHTML = '';
  $('wardrobe-empty').hidden = skins.length > 0;
  $('wardrobe-count').textContent = skins.length ? String(skins.length) : '';
  for (const skin of skins) {
    const card = el('div', 'skin-card');
    const canvas = el('canvas');
    canvas.setAttribute('aria-label', skin.name);
    const name = el('p', '', skin.name);
    name.title = `${skin.name} · ${skin.variant === 'slim' ? 'Slim' : 'Classic'} arms`;
    const use = button('Use', 'primary text-btn', async () => {
      if (!signedIn) {
        toast('Sign in with Microsoft to change your skin.');
        return;
      }
      use.disabled = true;
      toast(`Switching to ${skin.name}...`);
      try {
        await window.phantom.useWardrobeSkin(skin.id);
        toast(`Your skin is now ${skin.name}.`);
        refreshSkin();
      } catch (err) {
        toast(`Could not switch skin: ${err.message}`);
      }
      use.disabled = false;
    });
    const remove = iconButton('trash', `Remove ${skin.name}`, async () => {
      await window.phantom.removeFromWardrobe(skin.id);
      loadWardrobe();
    });
    const buttons = el('div', 'card-actions');
    buttons.append(use, remove);
    card.append(canvas, name, buttons);
    grid.append(card);
    loadImage(skin.dataUri).then((img) => drawCharacterFrame(canvas, img, 0.45, img.height >= 64)).catch(() => {});
  }
}

$('wardrobe-add').addEventListener('click', async () => {
  let data;
  if (skinBase64) {
    data = { name: pickedSkinName || 'Skin', variant: $('skin-variant').value, base64: skinBase64 };
  } else if (currentSkin && currentSkin.dataUri) {
    data = {
      name: `${currentSkin.name} ${new Date().toLocaleDateString()}`,
      variant: currentSkin.variant,
      base64: currentSkin.dataUri.split(',')[1],
    };
  } else {
    toast('Pick a skin PNG first, or sign in to save your current skin.');
    return;
  }
  try {
    await window.phantom.saveToWardrobe(data);
    toast(`Saved ${data.name} to your wardrobe.`);
    loadWardrobe();
  } catch (err) {
    toast(err.message);
  }
});
