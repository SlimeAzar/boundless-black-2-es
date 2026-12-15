'use strict';
const $ = id => document.getElementById(id);
let fB = null, fN = null;

function elegir(input, caja, set) {
  input.addEventListener('change', () => {
    const f = input.files[0];
    set(f || null);
    caja.firstChild.textContent = f ? '📄 ' + f.name : '📂 Toca para elegir el archivo';
    caja.classList.toggle('lleno', !!f);
    $('btn').disabled = !fB;
    if (fB) $('nombreSalida').textContent = fB.name.replace(/\.nds$/i, '') + ' ES.nds';
  });
}
elegir($('iBoundless'), $('fBoundless'), f => fB = f);
elegir($('iNegro2'), $('fNegro2'), f => fN = f);

// Sin 'accept', Android ofrece también cámara y grabadora, y pide permiso de micrófono.
// Con UN solo tipo que no sea foto, video ni audio abre directamente los archivos
// (con varios tipos vuelve a pedirlo). Android trata los .nds como octet-stream.
// En la computadora basta la extensión; en iPhone, filtrar dejaría los .nds en gris.
(function () {
  const ua = navigator.userAgent;
  const tipo = /Android/i.test(ua) ? 'application/octet-stream'
    : /iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(ua) && navigator.maxTouchPoints > 1) ? '' : '.nds';
  if (tipo) for (const id of ['iBoundless', 'iNegro2']) $(id).accept = tipo;
})();

// Los navegadores internos de otras apps (X, Facebook, Instagram...) a menudo no abren
// el selector de archivos y no avisan. Se muestra la ayuda si se reconoce uno de ellos
// o si, tras tocar el botón en un móvil, la página no pierde el foco.
(function () {
  const ua = navigator.userAgent, android = /Android/i.test(ua);
  const interno = /FBAN|FBAV|FB_IAB|Instagram|Twitter|musical_ly|BytedanceWebview|TikTok|Discord|Snapchat|Line\/|Pinterest|LinkedInApp|; wv\)/i.test(ua);
  const mostrar = () => { $('interno').style.display = 'block'; };
  const url = location.href.split('#')[0];
  if (android) {
    const a = $('abrirChrome'); a.hidden = false;
    a.href = 'intent://' + url.replace(/^https?:\/\//, '') + '#Intent;scheme=https;package=com.android.chrome;end';
  }
  $('copiarEnlace').addEventListener('click', async () => {
    const b = $('copiarEnlace');
    try { await navigator.clipboard.writeText(url); b.textContent = '¡Copiado!'; }
    catch (e) { prompt('Copia este enlace y ábrelo en tu navegador:', url); }
  });
  if (interno) mostrar();
  if (!matchMedia('(pointer: coarse)').matches) return;
  for (const id of ['iBoundless', 'iNegro2']) $(id).addEventListener('click', () => {
    let abierto = false;
    const si = () => { abierto = true; };
    const ev = [[window, 'blur'], [document, 'visibilitychange'], [window, 'pagehide'], [$(id), 'change'], [$(id), 'cancel']];
    for (const [o, e] of ev) o.addEventListener(e, si);
    setTimeout(() => {
      for (const [o, e] of ev) o.removeEventListener(e, si);
      if (!abierto && document.hasFocus()) mostrar();
    }, 2500);
  });
})();

function log(msg, cls) {
  const l = $('log'); l.style.display = 'block';
  const s = document.createElement('div'); if (cls) s.className = cls; s.textContent = msg;
  l.appendChild(s); l.scrollTop = l.scrollHeight;
}
const pausa = () => new Promise(r => setTimeout(r, 30));

async function cargarPaquete() {
  const r = await fetch('traduccion_es.json.gz?v=1.1.0');   // el ?v= evita la copia vieja del navegador
  if (!r.ok) throw new Error('No se pudo descargar la traducción (' + r.status + ')');
  const ds = r.body.pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(ds).text());
}

$('btn').addEventListener('click', async () => {
  $('btn').disabled = true; $('log').innerHTML = ''; $('barra').style.display = 'block';
  try {
    log('Descargando la traducción...'); await pausa();
    const paq = await cargarPaquete();
    log('Leyendo ' + fB.name + '...'); await pausa();
    // la ROM no se carga entera: solo los archivos que se traducen
    const rom = await NDS.SparseRom.open(fB);
    if (rom.gameCode !== 'IMWE') throw new Error('Esa ROM no es Boundless Black 2 en inglés (código ' + rom.gameCode + ', se esperaba IMWE).');
    await rom.prefetch(NDS.archivosNecesarios(paq));
    log('Traduciendo textos (tarda un poco)...'); await pausa();
    const revisar = NDS.aplicarTexto(rom, paq.texto, paq.origen, paq.versiones, log);
    await NDS.aplicarDexNav(rom, paq.dexnav, log);
    await NDS.aplicarCarteles(rom, paq.carteles, log);
    if (fN) {
      const es = await NDS.LazyRom.open(fN);
      if (es.gameCode !== 'IRES') throw new Error('La segunda ROM no es Pokémon Negro 2 en español (código ' + es.gameCode + ', se esperaba IRES).');
      log('Copiando gráficos en español...'); await pausa();
      const n = await NDS.aplicarGraficos(rom, es, paq.graficos, log);
      await NDS.aplicarHada(rom, es, paq.graficos.hada, log);
      log('Gráficos copiados: ' + n);
    } else log('Sin ROM del Negro 2: los gráficos con texto se quedan en inglés.');
    const salida = rom.finalize();   // Blob
    const nombre = fB.name.replace(/\.nds$/i, '') + ' ES.nds';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([salida], { type: 'application/octet-stream' }));
    a.download = nombre; document.body.appendChild(a); a.click(); a.remove();
    if (revisar.length) {
      log('Aviso: ' + revisar.length + ' frases cambiaron en esta versión de Boundless y se dejaron en inglés.', 'err');
      const t = document.createElement('a');
      t.href = URL.createObjectURL(new Blob([revisar.join('\n')], { type: 'text/plain' }));
      t.download = nombre + '.revisar.txt'; t.textContent = 'Descargar la lista'; t.style.color = 'var(--acento2)';
      $('log').appendChild(t);
    }
    log('¡Listo! Se descargó ' + nombre + '.', 'bien');
  } catch (e) {
    console.error(e); log('ERROR: ' + e.message, 'err');
  } finally {
    $('barra').style.display = 'none'; $('btn').disabled = !fB;
  }
});
