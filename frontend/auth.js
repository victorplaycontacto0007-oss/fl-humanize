/* FL Humanize Pro — Auth (Supabase) */

// ── Config Supabase ─────────────────────────────────────────
// Estos valores se leen desde el backend o se ponen directamente.
// En produccion Render los sirve como variables de entorno.
// Por ahora se leen desde /config.json que el backend genera.
let SUPABASE_URL = '';
let SUPABASE_ANON_KEY = '';
let supabase = null;

async function initSupabase() {
  try {
    const res = await fetch('/config');
    if (res.ok) {
      const cfg = await res.json();
      SUPABASE_URL     = cfg.supabase_url  || '';
      SUPABASE_ANON_KEY = cfg.supabase_key || '';
    }
  } catch (_) {}

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    showError('Supabase no configurado. Contacta al administrador.');
    document.getElementById('btnLogin').disabled = true;
    return false;
  }

  supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  // Si ya hay sesión activa, redirigir directamente
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    window.location.replace('/index.html');
    return false;
  }
  return true;
}

// ── Elementos ───────────────────────────────────────────────
const loginForm    = document.getElementById('loginForm');
const emailInput   = document.getElementById('email');
const passInput    = document.getElementById('password');
const emailWrap    = document.getElementById('emailWrap');
const passWrap     = document.getElementById('passWrap');
const emailErr     = document.getElementById('emailErr');
const passErr      = document.getElementById('passErr');
const loginError   = document.getElementById('loginError');
const loginErrMsg  = document.getElementById('loginErrorMsg');
const btnLogin     = document.getElementById('btnLogin');
const btnLoginText = document.getElementById('btnLoginText');
const btnSpinner   = document.getElementById('btnLoginSpinner');
const btnEye       = document.getElementById('btnEye');
const btnForgot    = document.getElementById('btnForgot');
const modalOverlay = document.getElementById('modalOverlay');
const resetEmail   = document.getElementById('resetEmail');
const modalError   = document.getElementById('modalError');
const modalSuccess = document.getElementById('modalSuccess');
const btnModalCancel = document.getElementById('btnModalCancel');
const btnModalSend   = document.getElementById('btnModalSend');

// ── Mostrar/ocultar contraseña ──────────────────────────────
btnEye.addEventListener('click', () => {
  const show = passInput.type === 'password';
  passInput.type = show ? 'text' : 'password';
  btnEye.querySelector('svg').style.opacity = show ? '0.5' : '1';
});

// ── Limpiar errores al escribir ─────────────────────────────
emailInput.addEventListener('input', () => {
  emailWrap.classList.remove('error');
  emailErr.textContent = '';
  hideGlobalError();
});
passInput.addEventListener('input', () => {
  passWrap.classList.remove('error');
  passErr.textContent = '';
  hideGlobalError();
});

// ── Submit ──────────────────────────────────────────────────
loginForm.addEventListener('submit', async e => {
  e.preventDefault();
  if (!supabase) return;

  const email    = emailInput.value.trim();
  const password = passInput.value;
  let valid = true;

  // Validacion local
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    emailWrap.classList.add('error');
    emailErr.textContent = 'Ingresa un correo válido';
    valid = false;
  }
  if (!password || password.length < 6) {
    passWrap.classList.add('error');
    passErr.textContent = 'La contraseña debe tener al menos 6 caracteres';
    valid = false;
  }
  if (!valid) return;

  setLoading(true);

  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  setLoading(false);

  if (error) {
    const msg = mapError(error.message);
    showError(msg);
    passWrap.classList.add('error');
    return;
  }

  // Guardar sesion si "recordarme"
  if (!document.getElementById('remember').checked) {
    // Supabase usa localStorage por defecto; si no recordar, limpiar al cerrar
    window.addEventListener('beforeunload', () => {
      supabase.auth.signOut();
    });
  }

  // Redirigir al panel principal
  window.location.replace('/index.html');
});

// ── Recuperar contraseña ────────────────────────────────────
btnForgot.addEventListener('click', () => {
  resetEmail.value     = emailInput.value;
  modalError.style.display   = 'none';
  modalSuccess.style.display = 'none';
  modalOverlay.style.display = 'flex';
  resetEmail.focus();
});
btnModalCancel.addEventListener('click', () => {
  modalOverlay.style.display = 'none';
});
modalOverlay.addEventListener('click', e => {
  if (e.target === modalOverlay) modalOverlay.style.display = 'none';
});
btnModalSend.addEventListener('click', async () => {
  const email = resetEmail.value.trim();
  if (!email) { modalError.textContent = 'Ingresa tu correo'; modalError.style.display = ''; return; }
  btnModalSend.disabled = true;
  btnModalSend.textContent = 'Enviando...';
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.origin + '/reset.html',
  });
  btnModalSend.disabled = false;
  btnModalSend.textContent = 'Enviar enlace';
  if (error) {
    modalError.textContent = error.message;
    modalError.style.display = '';
  } else {
    modalError.style.display   = 'none';
    modalSuccess.style.display = '';
  }
});

// ── Helpers ─────────────────────────────────────────────────
function setLoading(on) {
  btnLogin.disabled          = on;
  btnLoginText.style.display = on ? 'none' : '';
  btnSpinner.style.display   = on ? ''     : 'none';
}
function showError(msg) {
  loginErrMsg.textContent   = msg;
  loginError.style.display  = 'flex';
}
function hideGlobalError() {
  loginError.style.display = 'none';
}
function mapError(msg) {
  if (msg.includes('Invalid login'))    return 'Correo o contraseña incorrectos.';
  if (msg.includes('Email not confirmed')) return 'Confirma tu correo antes de entrar.';
  if (msg.includes('Too many requests'))   return 'Demasiados intentos. Espera unos minutos.';
  return msg;
}

// ── Init ────────────────────────────────────────────────────
initSupabase();
