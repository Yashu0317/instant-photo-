// =========================================================
//  Shared helpers: API calls, toast, loader, face models
// =========================================================
const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';

const $ = sel => document.querySelector(sel);
const param = name => new URLSearchParams(location.search).get(name);

async function api(url, options = {}) {
  const res = await fetch(url, options);
  let data = {};
  try { data = await res.json(); } catch { }
  if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ')');
  return data;
}

function toast(msg, type = '') {
  let wrap = $('.toast-wrap');
  if (!wrap) { wrap = document.createElement('div'); wrap.className = 'toast-wrap'; document.body.appendChild(wrap); }
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.textContent = msg;
  wrap.appendChild(t);
  setTimeout(() => { t.style.transition = 'opacity .4s'; t.style.opacity = 0; }, 3200);
  setTimeout(() => t.remove(), 3700);
}

// Aperture loader
function showLoader(text = 'Loading') {
  let o = $('.loader-overlay');
  if (!o) {
    o = document.createElement('div');
    o.className = 'loader-overlay';
    o.innerHTML = '<div class="aperture">' + '<i></i>'.repeat(6) + '</div><div class="loader-text"></div>';
    document.body.appendChild(o);
  }
  o.querySelector('.loader-text').textContent = text;
  o.classList.add('show');
}
const hideLoader = () => $('.loader-overlay')?.classList.remove('show');

// Camera flash effect
function flash() {
  let f = $('.flash');
  if (!f) { f = document.createElement('div'); f.className = 'flash'; document.body.appendChild(f); }
  f.classList.remove('go'); void f.offsetWidth; f.classList.add('go');
}

// Load face-api.js models once
let modelsPromise = null;
function loadFaceModels() {
  if (!modelsPromise) {
    modelsPromise = Promise.all([
      faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
    ]);
  }
  return modelsPromise;
}

// Safe localStorage
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } },
  del(k) { try { localStorage.removeItem(k); } catch { } },
};

// Scroll-reveal animation
function initReveal() {
  const io = new IntersectionObserver(entries => entries.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('visible'); io.unobserve(e.target); }
  }), { threshold: .15 });
  document.querySelectorAll('.reveal').forEach(el => io.observe(el));
}

// Lightbox with download / share
function openLightbox(url) {
  let lb = $('.lightbox');
  if (!lb) {
    lb = document.createElement('div');
    lb.className = 'lightbox';
    lb.innerHTML = `<button class="close" aria-label="Close">&times;</button>
      <img alt="Photo">
      <div class="lb-actions">
        <a class="btn btn-primary btn-sm dl" download>⬇ Download</a>
        <button class="btn btn-ghost btn-sm share">↗ Share</button>
      </div>`;
    document.body.appendChild(lb);
    lb.addEventListener('click', e => { if (e.target === lb || e.target.classList.contains('close')) lb.classList.remove('show'); });
    lb.querySelector('.share').addEventListener('click', async () => {
      const src = lb.querySelector('img').src;
      try {
        if (navigator.share) await navigator.share({ title: 'My event photo', url: src });
        else { await navigator.clipboard.writeText(src); toast('Link copied', 'ok'); }
      } catch { }
    });
  }
  lb.querySelector('img').src = url;
  lb.querySelector('.dl').href = url;
  lb.classList.add('show');
}
