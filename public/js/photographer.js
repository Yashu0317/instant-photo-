// =========================================================
//  Photographer dashboard: upload photos + detect faces
// =========================================================
const code = (param('event') || '').toUpperCase();
const pin = sessionStorage.getItem('pin_' + code);
if (!code || !pin) location.href = 'index.html#login';

let totalFaces = 0;
const headers = { 'x-pin': pin };

$('#logout').addEventListener('click', e => {
  e.preventDefault();
  sessionStorage.removeItem('pin_' + code);
  location.href = 'index.html';
});

async function init() {
  try {
    const ev = await api('/api/events/' + code);
    $('#evName').textContent = ev.name;
    $('#evCode').textContent = ev.code;
    const q = await api(`/api/events/${code}/qr`);
    $('#qrImg').src = q.qr;
    $('#qrDownload').href = q.qr;
    $('#guestPreview').href = q.guestUrl;
    await loadGallery();
  } catch (err) { toast(err.message, 'error'); }
  // Start loading AI models in the background
  loadFaceModels().catch(() => toast('Could not load face models — check internet', 'error'));
}

async function loadGallery() {
  const photos = await api(`/api/events/${code}/photos`, { headers });
  $('#gallery').innerHTML = '';
  totalFaces = 0;
  photos.forEach((p, i) => { totalFaces += p.faces; addCard(p, i, false); });
  if (!photos.length) $('#gallery').innerHTML = '<div class="empty"><div class="big">📷</div>No photos yet. Upload some!</div>';
  updateStats(photos.length);
}

function updateStats(count) {
  $('#statPhotos').textContent = count ?? $('#gallery').querySelectorAll('.photo-card').length;
  $('#statFaces').textContent = totalFaces;
}

function addCard(p, i = 0, prepend = true) {
  $('#gallery .empty')?.remove();
  const card = document.createElement('div');
  card.className = 'photo-card';
  card.style.animationDelay = Math.min(i, 20) * 0.06 + 's';
  card.innerHTML = `<img src="${p.url}" loading="lazy" alt="">
    <span class="badge">👤 ${p.faces}</span>
    <button class="del" title="Delete">✕</button>`;
  card.querySelector('img').addEventListener('click', () => openLightbox(p.url));
  card.querySelector('.del').addEventListener('click', async () => {
    if (!confirm('Delete this photo?')) return;
    try {
      await api(`/api/events/${code}/photos/${p.id}`, { method: 'DELETE', headers });
      totalFaces -= p.faces;
      card.remove();
      updateStats();
    } catch (err) { toast(err.message, 'error'); }
  });
  prepend ? $('#gallery').prepend(card) : $('#gallery').appendChild(card);
}

// Draw image to a canvas (max 1280px) so detection is fast on big camera files
function fileToCanvas(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c);
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

async function detectFaces(file) {
  const canvas = await fileToCanvas(file);
  const results = await faceapi
    .detectAllFaces(canvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
    .withFaceLandmarks()
    .withFaceDescriptors();
  return results.map(r => Array.from(r.descriptor));
}

async function handleFiles(files) {
  files = [...files].filter(f => /^image\//.test(f.type));
  if (!files.length) return toast('Please choose image files', 'error');

  showLoader('Loading face AI');
  try { await loadFaceModels(); } catch { hideLoader(); return toast('Face models failed to load', 'error'); }
  hideLoader();

  const bar = $('#uploadBar'), fill = bar.firstElementChild, log = $('#uploadLog');
  bar.classList.add('show');
  let done = 0;

  for (const file of files) {
    try {
      const sizeMB = (file.size / 1024 / 1024).toFixed(1);
      log.textContent = `🔍 Detecting faces in ${file.name} (${sizeMB} MB)…`;
      let descriptors = [];
      try {
        descriptors = await detectFaces(file);
      } catch {
        // e.g. HEIC/RAW that this browser can't open: still upload, but guests can't be matched to it
        toast(`${file.name}: browser can't read this format, uploaded without face matching`, 'error');
      }
      log.textContent = `⬆ Uploading ${file.name} (${sizeMB} MB, ${descriptors.length} face${descriptors.length === 1 ? '' : 's'})…`;

      const fd = new FormData();
      fd.append('photo', file);
      fd.append('descriptors', JSON.stringify(descriptors));
      const p = await api(`/api/events/${code}/photos`, { method: 'POST', headers, body: fd });
      totalFaces += p.faces;
      addCard(p);
      updateStats();
    } catch (err) {
      toast(`${file.name}: ${err.message}`, 'error');
    }
    done++;
    fill.style.width = (done / files.length * 100) + '%';
  }

  log.textContent = `✅ ${done} photo(s) processed`;
  toast('Upload complete', 'ok');
  setTimeout(() => { bar.classList.remove('show'); fill.style.width = 0; }, 1500);
}

// Drag & drop
const dz = $('#dropzone');
$('#fileInput').addEventListener('change', e => { handleFiles(e.target.files); e.target.value = ''; });
['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('drag'); }));
dz.addEventListener('drop', e => handleFiles(e.dataTransfer.files));

init();
