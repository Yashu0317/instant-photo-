// =========================================================
//  Guest flow: profile -> face scan -> match -> my photos
// =========================================================
const code = (param('event') || '').toUpperCase();
const saveKey = 'guest_' + code;
let stream = null, liveTimer = null, profile = {};

const panels = { profile: $('#panelProfile'), camera: $('#panelCamera'), results: $('#panelResults') };
function showPanel(name, step) {
  Object.values(panels).forEach(p => p.classList.remove('show'));
  panels[name].classList.add('show');
  setStep(step);
}
function setStep(n) {
  document.querySelectorAll('.p-step[data-s]').forEach(el => {
    const s = +el.dataset.s;
    el.classList.toggle('done', s < n);
    el.classList.toggle('active', s === n);
    el.querySelector('b').textContent = s < n ? '✓' : s;
  });
  $('#pBar').style.width = ((n - 1) / 3 * 84) + '%';
}

async function init() {
  if (!code) { $('#evName').textContent = 'No event code'; return; }
  try {
    const ev = await api('/api/events/' + code);
    $('#evName').textContent = ev.name;
    const date = ev.eventDate ? new Date(ev.eventDate).toLocaleDateString() + ' · ' : '';
    $('#evMeta').textContent = `${date}${ev.photoCount} photos uploaded`;
  } catch (err) {
    $('#evName').textContent = 'Event not found';
    $('#profileForm').style.display = 'none';
    return toast(err.message, 'error');
  }
  setStep(2);

  const saved = store.get(saveKey);
  if (saved?.descriptor) {
    $('#refreshBtn').style.display = 'inline-flex';
    $('#refreshBtn').textContent = `🔄 Welcome back${saved.name ? ', ' + saved.name : ''} — refresh my photos`;
    $('#profileForm').name.value = saved.name || '';
  }
  loadFaceModels().catch(() => toast('Could not load face AI — check internet', 'error'));
}

// ---------- step 2: camera ----------
$('#profileForm').addEventListener('submit', async e => {
  e.preventDefault();
  profile = { name: e.target.name.value.trim(), phone: e.target.phone.value.trim() };
  showPanel('camera', 2);
  await startCamera();
});

async function startCamera() {
  const status = $('#camStatus');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 720 } }, audio: false });
    $('#video').srcObject = stream;
    status.textContent = 'Loading face AI…';
    await loadFaceModels();
    $('#captureBtn').disabled = false;
    liveDetect();
  } catch (err) {
    status.textContent = 'Camera unavailable';
    toast(location.protocol !== 'https:' && location.hostname !== 'localhost'
      ? 'Camera needs HTTPS. Open the site with https://'
      : 'Please allow camera access', 'error');
  }
}

// Live feedback: turn the guide green when a face is visible
function liveDetect() {
  const video = $('#video'), box = $('#camBox'), status = $('#camStatus');
  const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 });
  clearInterval(liveTimer);
  liveTimer = setInterval(async () => {
    if (video.readyState < 2) return;
    const det = await faceapi.detectSingleFace(video, opts);
    box.classList.toggle('face-ok', !!det);
    status.textContent = det ? '✓ Face detected — tap the shutter' : 'Position your face in the oval';
  }, 400);
}

function stopCamera() {
  clearInterval(liveTimer);
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  $('#camBox').classList.remove('face-ok');
}

$('#cancelCam').addEventListener('click', () => { stopCamera(); showPanel('profile', 2); });

// Capture 3 frames and average the descriptors for a more reliable match
$('#captureBtn').addEventListener('click', async () => {
  const video = $('#video');
  $('#captureBtn').disabled = true;
  flash();
  setStep(3);
  showLoader('Scanning your face');

  const descs = [];
  for (let i = 0; i < 3; i++) {
    const r = await faceapi
      .detectSingleFace(video, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
      .withFaceLandmarks()
      .withFaceDescriptor();
    if (r) descs.push(r.descriptor);
    await new Promise(res => setTimeout(res, 200));
  }

  if (!descs.length) {
    hideLoader(); setStep(2);
    $('#captureBtn').disabled = false;
    return toast('No face found. Face the camera in good light.', 'error');
  }

  const avg = new Array(128).fill(0);
  descs.forEach(d => d.forEach((v, i) => { avg[i] += v / descs.length; }));
  stopCamera();
  await findPhotos(avg);
  $('#captureBtn').disabled = false;
});

// ---------- step 3 + 4: match & show ----------
async function findPhotos(descriptor) {
  showLoader('Matching with event photos');
  setStep(3);
  const saved = store.get(saveKey) || {};
  try {
    const res = await api(`/api/events/${code}/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ descriptor, name: profile.name || saved.name, phone: profile.phone || saved.phone, guestId: saved.guestId }),
    });
    store.set(saveKey, { guestId: res.guestId, descriptor, name: profile.name || saved.name, phone: profile.phone || saved.phone });
    renderResults(res.matches);
  } catch (err) {
    toast(err.message, 'error');
    showPanel('profile', 2);
  }
  hideLoader();
}

function renderResults(matches) {
  showPanel('results', 4);
  document.querySelectorAll('.p-step[data-s="4"]').forEach(el => el.classList.add('done'));
  $('#pBar').style.width = '84%';

  const g = $('#gallery');
  g.innerHTML = '';
  $('#resultTitle').textContent = matches.length
    ? `🎉 We found ${matches.length} photo${matches.length > 1 ? 's' : ''} of you!`
    : 'No photos yet';

  if (!matches.length) {
    g.innerHTML = `<div class="empty" style="grid-column:1/-1"><div class="big">🕵️</div>
      We couldn't find you yet. The photographer may still be uploading — check again in a few minutes.</div>`;
    return;
  }
  matches.forEach((m, i) => {
    const card = document.createElement('div');
    card.className = 'photo-card';
    card.style.animationDelay = Math.min(i, 20) * 0.12 + 's';
    const pct = Math.max(0, Math.round((1 - m.distance) * 100));
    card.innerHTML = `<img src="${m.url}" loading="lazy" alt="Your photo"><span class="badge">✓ ${pct}% match</span>`;
    card.addEventListener('click', () => openLightbox(m.url));
    g.appendChild(card);
  });
}

// Returning guests: reuse saved face profile (no new selfie needed)
function refresh() {
  const saved = store.get(saveKey);
  if (saved?.descriptor) findPhotos(saved.descriptor);
}
$('#refreshBtn').addEventListener('click', refresh);
$('#refreshBtn2').addEventListener('click', refresh);
$('#rescanBtn').addEventListener('click', async () => { showPanel('camera', 2); await startCamera(); });

init();
