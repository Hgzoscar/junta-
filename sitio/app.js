/* La primera junta de Tom con la redacción · ATN Noticias
   Sin frameworks. Cada parte arranca por separado: si una falla, las demás siguen.
   Seguridad: solo llama a funciones rpc/ y escucha la tabla muro. Todo texto de personas
   y el resumen se pintan con textContent, nunca como HTML. */
(function () {
  "use strict";

  // ---------- Configuración y utilidades (todo declarado antes de usarse) ----------
  var CFG = window.JUNTA_CONFIG || {};
  var BASE = String(CFG.supabaseUrl || "").replace(/\/+$/, "");
  var LLAVE_PUBLICA = String(CFG.supabaseKey || "");
  var ZONA = "America/New_York";
  var LIBRERIA = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
  var MENOS_MOVIMIENTO = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var GAFETES = {
    "En persona": { src: "img/gafete-persona.webp", alt: "Gafete de la junta con la redacción de ATN, modalidad en persona, 10:00 h, hora de Nueva York", nota: "Tu gafete: en persona" },
    "En línea": { src: "img/gafete-linea.webp", alt: "Gafete de la junta con la redacción de ATN, modalidad en línea, transmisión interna", nota: "Tu gafete: en línea" }
  };

  function $(sel) { return document.querySelector(sel); }

  function leer(clave, porDefecto) {
    try {
      var v = window.localStorage.getItem(clave);
      return v === null ? porDefecto : JSON.parse(v);
    } catch (e) { return porDefecto; }
  }
  function guardar(clave, valor) {
    try { window.localStorage.setItem(clave, JSON.stringify(valor)); } catch (e) { /* modo privado */ }
  }

  function nuevaLlave() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    var b = new Uint8Array(16);
    window.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function llaveDelDispositivo() {
    var k = leer("junta.llave", null);
    if (typeof k !== "string" || !UUID_RE.test(k)) {
      k = nuevaLlave();
      guardar("junta.llave", k);
    }
    return k;
  }

  // Estado de este dispositivo
  var estado = {
    llave: llaveDelDispositivo(),
    registro: null,             // { nombre, modalidad } cuando ya se registró aquí
    votadas: {},                // id -> true
    preguntas: {},              // id -> { datos, el }
    primeraCarga: true,
    modo: "conectando",         // conectando | vivo | sondeo
    sondeo: null,
    fecha: null,
    cierre: null
  };
  (function () {
    var r = leer("junta.registro", null);
    if (r && typeof r.nombre === "string" && GAFETES[r.modalidad]) estado.registro = { nombre: r.nombre, modalidad: r.modalidad };
    var v = leer("junta.votadas", []);
    if (Array.isArray(v)) v.forEach(function (id) { estado.votadas[String(id)] = true; });
  })();

  function rpc(nombre, args) {
    if (!BASE || !LLAVE_PUBLICA) return Promise.reject(new Error("Falta config.js"));
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var t = ctrl ? setTimeout(function () { ctrl.abort(); }, 10000) : null;
    return fetch(BASE + "/rest/v1/rpc/" + nombre, {
      method: "POST",
      headers: { "apikey": LLAVE_PUBLICA, "Content-Type": "application/json" },
      body: JSON.stringify(args || {}),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      if (!r.ok) throw new Error(nombre + ": HTTP " + r.status);
      return r.text();
    }).then(function (txt) {
      return txt ? JSON.parse(txt) : null;
    }).finally(function () { if (t) clearTimeout(t); });
  }

  function arrancar(nombre, fn) {
    try {
      var r = fn();
      if (r && typeof r.catch === "function") r.catch(function (e) { console.warn("[" + nombre + "]", e); });
    } catch (e) { console.warn("[" + nombre + "]", e); }
  }

  // ---------- Fechas en la zona de Nueva York ----------
  function partesNY(d) {
    var o = {};
    new Intl.DateTimeFormat("en-US", {
      timeZone: ZONA, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
    }).formatToParts(d).forEach(function (p) { o[p.type] = p.value; });
    return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute };
  }
  // Instante de una hora local de Nueva York
  function horaNY(y, m, d, h, mi) {
    var deseado = Date.UTC(y, m - 1, d, h, mi);
    var t = deseado;
    for (var i = 0; i < 3; i++) {
      var p = partesNY(new Date(t));
      t += deseado - Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
    }
    return new Date(t);
  }
  // Si la base no responde: tres días después de hoy (lunes si cae en fin de semana), 10:00 h de Nueva York
  function fechaDeRespaldo() {
    var hoy = partesNY(new Date());
    var dia = new Date(Date.UTC(hoy.y, hoy.m - 1, hoy.d + 3));
    var dow = dia.getUTCDay();
    if (dow === 6) dia.setUTCDate(dia.getUTCDate() + 2);
    if (dow === 0) dia.setUTCDate(dia.getUTCDate() + 1);
    return horaNY(dia.getUTCFullYear(), dia.getUTCMonth() + 1, dia.getUTCDate(), 10, 0);
  }
  function cierreDe(fecha) {
    var p = partesNY(fecha);
    var v = new Date(Date.UTC(p.y, p.m - 1, p.d - 1));
    return horaNY(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate(), 18, 0);
  }
  function diaLargo(d) {
    var s = new Intl.DateTimeFormat("es-MX", { timeZone: ZONA, weekday: "long", day: "numeric", month: "long" }).format(d);
    return s.replace(",", "");
  }
  function horaCorta(d) {
    return new Intl.DateTimeFormat("es-MX", { timeZone: ZONA, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d) + " h";
  }
  function mayuscula(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  // ---------- 1. Fecha y cuenta regresiva ----------
  var cuentaTimer = null;
  function ponerFecha(fecha, cierre) {
    estado.fecha = fecha;
    estado.cierre = cierre;
    var caja = $("#fecha-junta");
    caja.querySelector(".fecha-dia").textContent = mayuscula(diaLargo(fecha));
    caja.querySelector(".fecha-hora").textContent = horaCorta(fecha) + ", hora de Nueva York";
    var c = $("#cierre-registro");
    c.textContent = "El registro cierra el " + diaLargo(cierre) + " a las " + horaCorta(cierre) + ", hora de Nueva York.";
    if (!cuentaTimer) { tic(); cuentaTimer = setInterval(tic, 1000); }
  }
  function dos(n) { return n < 10 ? "0" + n : String(n); }
  function tic() {
    if (!estado.fecha) return;
    var falta = estado.fecha.getTime() - Date.now();
    var cuenta = $("#cuenta");
    if (falta <= 0) {
      cuenta.hidden = true;
      $("#cuenta-fin").hidden = false;
      clearInterval(cuentaTimer);
      return;
    }
    var s = Math.floor(falta / 1000);
    var valores = { d: Math.floor(s / 86400), h: Math.floor(s % 86400 / 3600), m: Math.floor(s % 3600 / 60), s: s % 60 };
    Object.keys(valores).forEach(function (u) {
      var el = cuenta.querySelector('[data-u="' + u + '"]');
      var txt = dos(valores[u]);
      if (el.textContent !== txt) el.textContent = txt;
    });
  }
  function iniciarFecha() {
    return rpc("datos_junta").then(function (d) {
      var f = d && d.fecha ? new Date(d.fecha) : null;
      if (!f || isNaN(f)) throw new Error("sin fecha");
      var c = d.cierre_registro ? new Date(d.cierre_registro) : cierreDe(f);
      ponerFecha(f, isNaN(c) ? cierreDe(f) : c);
    }).catch(function (e) {
      var f = fechaDeRespaldo();
      ponerFecha(f, cierreDe(f));
      throw e;
    });
  }

  // ---------- Gafete 3D ----------
  function ponerGafete(modalidad) {
    var g = GAFETES[modalidad];
    var img = $("#gafete-img");
    if (!g || !img || img.getAttribute("src") === g.src) return;
    $("#gafete-nota").textContent = g.nota;
    if (MENOS_MOVIMIENTO) { img.src = g.src; img.alt = g.alt; return; }
    img.classList.add("cambiando");
    setTimeout(function () {
      img.src = g.src; img.alt = g.alt;
      img.classList.remove("cambiando");
    }, 220);
  }
  function iniciarGafete() {
    if (estado.registro) ponerGafete(estado.registro.modalidad);
    if (MENOS_MOVIMIENTO) return;
    var caja = $("#gafete-caja"), tarjeta = $("#gafete");
    var obj = { x: 0, y: 0 }, act = { x: 0, y: 0 }, cuadro = null;
    function limitar(v, a) { return Math.max(-a, Math.min(a, v)); }
    function pintar() {
      act.x += (obj.x - act.x) * 0.12;
      act.y += (obj.y - act.y) * 0.12;
      tarjeta.style.transform = "rotateX(" + act.x.toFixed(2) + "deg) rotateY(" + act.y.toFixed(2) + "deg)";
      tarjeta.style.setProperty("--bx", (50 + act.y * 3).toFixed(1) + "%");
      tarjeta.style.setProperty("--by", (30 - act.x * 3).toFixed(1) + "%");
      if (Math.abs(obj.x - act.x) > 0.02 || Math.abs(obj.y - act.y) > 0.02) cuadro = requestAnimationFrame(pintar);
      else cuadro = null;
    }
    function mover(x, y) {
      obj.x = limitar(x, 9); obj.y = limitar(y, 12);
      if (!cuadro) cuadro = requestAnimationFrame(pintar);
    }
    // Al terminar la entrada, el transform queda en manos del efecto
    tarjeta.addEventListener("animationend", function () { tarjeta.style.animation = "none"; }, { once: true });
    window.addEventListener("pointermove", function (e) {
      if (e.pointerType !== "mouse") return;
      var r = caja.getBoundingClientRect();
      var dx = (e.clientX - (r.left + r.width / 2)) / (window.innerWidth / 2);
      var dy = (e.clientY - (r.top + r.height / 2)) / (window.innerHeight / 2);
      mover(-dy * 9, dx * 12);
    }, { passive: true });
    document.documentElement.addEventListener("mouseleave", function () { mover(0, 0); });

    function orientacion(e) {
      if (e.beta == null || e.gamma == null) return;
      mover((e.beta - 40) / 3, e.gamma / 2.5);
    }
    var D = window.DeviceOrientationEvent;
    if (D && typeof D.requestPermission === "function") {
      // iPhone: pide el permiso de movimiento al primer toque
      var pedido = false;
      var pedir = function () {
        if (pedido) return;
        pedido = true;
        D.requestPermission().then(function (r) {
          if (r === "granted") window.addEventListener("deviceorientation", orientacion);
        }).catch(function () {});
      };
      document.addEventListener("touchend", pedir, { once: true, passive: true });
      document.addEventListener("click", pedir, { once: true });
    } else if (D) {
      window.addEventListener("deviceorientation", orientacion);
    }
  }

  // ---------- 2. Contador ----------
  var ultimoConteo = null;
  function cargarContador() {
    return rpc("contar_asistentes").then(function (n) {
      n = Number(n);
      if (!isFinite(n)) return;
      var el = $("#contador-n");
      $("#contador-pre").textContent = n === 1 ? "Ya viene" : "Ya vienen";
      if (ultimoConteo !== n) {
        el.textContent = String(n);
        if (ultimoConteo !== null && !MENOS_MOVIMIENTO) {
          el.classList.remove("salta"); void el.offsetWidth; el.classList.add("salta");
        }
        ultimoConteo = n;
      }
    });
  }
  function iniciarContador() {
    setInterval(function () { if (!document.hidden) arrancar("contador", cargarContador); }, 15000);
    return cargarContador();
  }

  // ---------- 4. Registro ----------
  var CORREO_RE = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
  function modalidadElegida() {
    var r = document.querySelector('input[name="modalidad"]:checked');
    return r ? r.value : "En persona";
  }
  function mostrarRegistrado(animar) {
    var r = estado.registro;
    $("#form-registro").hidden = true;
    var listo = $("#registro-listo");
    listo.hidden = false;
    $("#listo-titulo").textContent = "Tu lugar quedó, " + r.nombre;
    $("#listo-detalle").textContent = r.modalidad === "En línea"
      ? "En línea. Tu liga personal llega por correo un día antes."
      : "En persona, en la sala de redacción de ATN, Nueva York. Entras con tu gafete de ATN.";
    if (!animar) listo.style.animation = "none";
    else { try { listo.focus({ preventScroll: true }); } catch (e) {} }
    ponerGafete(r.modalidad);
    actualizarFormaPregunta();
  }
  function iniciarRegistro() {
    var form = $("#form-registro"), aviso = $("#registro-aviso"), boton = $("#registro-boton");
    document.querySelectorAll('input[name="modalidad"]').forEach(function (r) {
      r.addEventListener("change", function () { ponerGafete(modalidadElegida()); });
    });
    if (estado.registro) mostrarRegistrado(false);

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var nombre = $("#reg-nombre").value.replace(/\s+/g, " ").trim();
      var correo = $("#reg-correo").value.trim();
      var modalidad = modalidadElegida();
      aviso.classList.remove("bien");
      if (nombre.length < 2) { aviso.textContent = "Escribe tu nombre."; $("#reg-nombre").focus(); return; }
      if (!CORREO_RE.test(correo)) { aviso.textContent = "Revisa tu correo."; $("#reg-correo").focus(); return; }
      aviso.textContent = "";
      boton.disabled = true;
      boton.textContent = "Guardando tu lugar";
      rpc("registrarse", { p_nombre: nombre, p_correo: correo, p_modalidad: modalidad, p_llave: estado.llave })
        .then(function (r) {
          if (r && r.ok) {
            var pila = typeof r.nombre === "string" && r.nombre ? r.nombre : nombre.split(" ")[0];
            estado.registro = { nombre: pila, modalidad: modalidad };
            guardar("junta.registro", estado.registro);
            mostrarRegistrado(true);
            arrancar("contador", cargarContador);
          } else if (r && r.motivo === "ya") {
            aviso.textContent = "Ya estás registrado con ese correo.";
          } else {
            aviso.textContent = "Revisa tu nombre y tu correo.";
          }
        })
        .catch(function () { aviso.textContent = "No se pudo guardar. Revisa tu conexión e intenta otra vez."; })
        .finally(function () { boton.disabled = false; boton.textContent = "Registrarme"; });
    });
  }

  // ---------- 5. Muro ----------
  function guardarVotadas() { guardar("junta.votadas", Object.keys(estado.votadas)); }

  function crearPregunta(p) {
    var li = document.createElement("li");
    li.className = "pregunta";
    li.dataset.id = String(p.id);

    var cuerpo = document.createElement("div");
    cuerpo.className = "pregunta-cuerpo";
    var quien = document.createElement("p");
    quien.className = "pregunta-quien";
    var texto = document.createElement("p");
    texto.className = "pregunta-texto";
    cuerpo.appendChild(quien);
    cuerpo.appendChild(texto);

    var votos = document.createElement("div");
    votos.className = "pregunta-votos";
    var n = document.createElement("span");
    n.className = "votos-n";
    var et = document.createElement("span");
    et.className = "votos-et";
    var b = document.createElement("button");
    b.type = "button";
    b.className = "votar";
    b.addEventListener("click", function () { votar(p.id, b); });
    votos.appendChild(n);
    votos.appendChild(et);
    votos.appendChild(b);

    li.appendChild(cuerpo);
    li.appendChild(votos);
    return li;
  }
  function pintarPregunta(el, p) {
    el.querySelector(".pregunta-quien").textContent = p.nombre_pila;
    el.querySelector(".pregunta-texto").textContent = p.texto;
    el.querySelector(".votos-n").textContent = String(p.votos);
    el.querySelector(".votos-et").textContent = p.votos === 1 ? "voto" : "votos";
    var b = el.querySelector(".votar");
    var ya = !!estado.votadas[String(p.id)];
    b.setAttribute("aria-pressed", ya ? "true" : "false");
    b.disabled = ya;
    b.textContent = ya ? "Votaste" : "Votar";
    b.setAttribute("aria-label", (ya ? "Ya votaste la pregunta de " : "Votar la pregunta de ") + p.nombre_pila);
  }
  function animar(el, clase) {
    if (MENOS_MOVIMIENTO) return;
    el.classList.remove("nueva", "cambio");
    void el.offsetWidth;
    el.classList.add(clase);
  }
  function limpiar(p) {
    if (!p || p.id == null) return null;
    if (p.visible === false) return { id: p.id, oculta: true };
    return {
      id: p.id,
      nombre_pila: String(p.nombre_pila == null ? "" : p.nombre_pila),
      texto: String(p.texto == null ? "" : p.texto),
      votos: Math.max(0, Number(p.votos) || 0),
      creado: Date.parse(p.creado) || 0
    };
  }
  // Agrega o actualiza una pregunta; regresa true si hubo cambio
  function aplicarPregunta(crudo, conAnimacion) {
    var p = limpiar(crudo);
    if (!p) return false;
    var clave = String(p.id);
    var actual = estado.preguntas[clave];
    if (p.oculta) {
      if (actual) { actual.el.remove(); delete estado.preguntas[clave]; return true; }
      return false;
    }
    if (!actual) {
      var el = crearPregunta(p);
      pintarPregunta(el, p);
      estado.preguntas[clave] = { datos: p, el: el };
      if (conAnimacion) animar(el, "nueva");
      return true;
    }
    var cambio = actual.datos.votos !== p.votos || actual.datos.texto !== p.texto;
    if (!p.creado) p.creado = actual.datos.creado;
    actual.datos = p;
    pintarPregunta(actual.el, p);
    if (cambio && conAnimacion) animar(actual.el, "cambio");
    return cambio;
  }
  function ordenarMuro() {
    var lista = $("#muro-lista");
    var todas = Object.keys(estado.preguntas).map(function (k) { return estado.preguntas[k]; });
    todas.sort(function (a, b) { return (b.datos.creado - a.datos.creado) || (b.datos.id - a.datos.id); });
    todas.forEach(function (q, i) {
      if (lista.children[i] !== q.el) lista.insertBefore(q.el, lista.children[i] || null);
    });
    $("#muro-vacio").hidden = todas.length > 0;
  }
  function reemplazarMuro(filas) {
    if (!Array.isArray(filas)) return;
    var animarAhora = !estado.primeraCarga;
    var vistas = {};
    filas.forEach(function (f) {
      if (f && f.id != null) { vistas[String(f.id)] = true; aplicarPregunta(f, animarAhora); }
    });
    Object.keys(estado.preguntas).forEach(function (k) {
      if (!vistas[k]) { estado.preguntas[k].el.remove(); delete estado.preguntas[k]; }
    });
    ordenarMuro();
    estado.primeraCarga = false;
  }
  function cargarMuro() {
    return rpc("ver_muro").then(reemplazarMuro);
  }

  function votar(id, boton) {
    var clave = String(id);
    if (estado.votadas[clave]) return;
    boton.disabled = true;
    rpc("votar", { p_pregunta: id, p_llave: estado.llave }).then(function (r) {
      var q = estado.preguntas[clave];
      if (r && r.ok) {
        estado.votadas[clave] = true;
        guardarVotadas();
        if (q) {
          var datos = Object.assign({}, q.datos, { votos: Number(r.votos) || q.datos.votos });
          aplicarPregunta(datos, true);
        }
      } else if (r && r.motivo === "ya") {
        estado.votadas[clave] = true;
        guardarVotadas();
        if (q) pintarPregunta(q.el, q.datos);
      } else if (r && r.motivo === "no existe") {
        if (q) { q.el.remove(); delete estado.preguntas[clave]; ordenarMuro(); }
      } else {
        boton.disabled = false;
      }
    }).catch(function () { boton.disabled = false; });
  }

  // Preguntar
  function actualizarFormaPregunta() {
    var aviso = $("#pregunta-aviso");
    if (estado.registro && aviso.dataset.tipo === "registro") { aviso.textContent = ""; aviso.dataset.tipo = ""; }
  }
  function avisoRegistro() {
    var aviso = $("#pregunta-aviso");
    aviso.classList.remove("bien");
    aviso.textContent = "";
    aviso.dataset.tipo = "registro";
    var a = document.createElement("a");
    a.href = "#registro";
    a.textContent = "Regístrate para preguntar";
    aviso.appendChild(a);
  }
  function iniciarPreguntas() {
    var form = $("#form-pregunta"), area = $("#pregunta-texto"), cuenta = $("#pregunta-cuenta");
    var aviso = $("#pregunta-aviso"), boton = $("#pregunta-boton");
    function contar() {
      var n = area.value.length;
      cuenta.textContent = n + "/200";
      cuenta.classList.toggle("cerca", n >= 180);
    }
    area.addEventListener("input", contar);
    area.addEventListener("focus", function () { if (!estado.registro) avisoRegistro(); });
    contar();

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!estado.registro) { avisoRegistro(); return; }
      var texto = area.value.replace(/\s+/g, " ").trim();
      aviso.classList.remove("bien");
      aviso.dataset.tipo = "";
      if (texto.length < 3 || texto.length > 200) { aviso.textContent = "Escribe una pregunta de 3 a 200 caracteres."; return; }
      boton.disabled = true;
      boton.textContent = "Enviando";
      rpc("preguntar", { p_llave: estado.llave, p_texto: texto }).then(function (r) {
        if (r && r.ok) {
          area.value = ""; contar();
          aviso.classList.add("bien");
          aviso.textContent = "Tu pregunta ya está en el muro.";
          arrancar("muro", cargarMuro);
        } else if (r && r.motivo === "registro") {
          avisoRegistro();
        } else if (r && r.motivo === "limite") {
          aviso.textContent = "Ya mandaste tus tres preguntas.";
        } else {
          aviso.textContent = "Escribe una pregunta de 3 a 200 caracteres.";
        }
      }).catch(function () {
        aviso.textContent = "No se pudo enviar. Revisa tu conexión e intenta otra vez.";
      }).finally(function () { boton.disabled = false; boton.textContent = "Preguntar"; });
    });
  }

  // ---------- En vivo (Realtime) y respaldo cada 5 s ----------
  function ponerMarca(modo) {
    estado.modo = modo;
    var m = $("#marca-vivo");
    m.dataset.estado = modo;
    m.querySelector(".marca-texto").textContent =
      modo === "vivo" ? "En vivo" : modo === "sondeo" ? "Actualizando cada 5 s" : "Conectando";
  }
  function arrancarSondeo() {
    if (estado.sondeo || document.hidden) return;
    estado.sondeo = setInterval(function () { arrancar("muro", cargarMuro); }, 5000);
  }
  function detenerSondeo() {
    if (estado.sondeo) { clearInterval(estado.sondeo); estado.sondeo = null; }
  }
  function pasarASondeo() {
    if (estado.modo === "sondeo") return;
    ponerMarca("sondeo");
    arrancar("muro", cargarMuro);
    arrancarSondeo();
  }
  function pasarAVivo() {
    detenerSondeo();
    ponerMarca("vivo");
    arrancar("muro", cargarMuro);   // por si algo cambió mientras se conectaba
  }
  function cambioEnVivo(fila) {
    if (!fila) return;
    aplicarPregunta(fila, true);
    ordenarMuro();
  }
  function iniciarEnVivo() {
    ponerMarca("conectando");
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) { detenerSondeo(); return; }
      if (estado.modo === "sondeo") { arrancar("muro", cargarMuro); arrancarSondeo(); }
      arrancar("contador", cargarContador);
    });
    if (!BASE || !LLAVE_PUBLICA) { pasarASondeo(); return Promise.resolve(); }

    var suscrito = false;
    var espera = setTimeout(function () { if (!suscrito) pasarASondeo(); }, 8000);
    return import(LIBRERIA).then(function (mod) {
      var cliente = mod.createClient(BASE, LLAVE_PUBLICA, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
      });
      cliente.channel("muro-publico")
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "muro" }, function (p) { cambioEnVivo(p && p.new); })
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "muro" }, function (p) { cambioEnVivo(p && p.new); })
        .subscribe(function (status) {
          if (status === "SUBSCRIBED") {
            suscrito = true;
            clearTimeout(espera);
            pasarAVivo();
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            suscrito = false;
            pasarASondeo();
          }
        });
    }).catch(function (e) {
      clearTimeout(espera);
      pasarASondeo();
      throw e;
    });
  }

  // ---------- 6. El resumen de hoy ----------
  function fechaResumen(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
    if (!m) return "";
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
    return mayuscula(new Intl.DateTimeFormat("es-MX", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d).replace(",", ""));
  }
  function cargarResumen() {
    var caja = $("#resumen-texto"), fecha = $("#resumen-fecha"), fuentes = $("#resumen-fuentes");
    function sinResumen() {
      fecha.textContent = "";
      caja.textContent = "";
      var p = document.createElement("p");
      p.textContent = "El primer resumen llega mañana a las 7:00.";
      caja.appendChild(p);
      fuentes.hidden = true;
    }
    return rpc("resumen_de_hoy").then(function (r) {
      if (!r || typeof r.texto !== "string" || !r.texto.trim()) { sinResumen(); return; }
      fecha.textContent = fechaResumen(r.fecha);
      caja.textContent = "";
      r.texto.split(/\n+/).forEach(function (linea) {
        linea = linea.trim();
        if (!linea) return;
        var p = document.createElement("p");
        p.textContent = linea;
        caja.appendChild(p);
      });
      fuentes.textContent = "";
      (Array.isArray(r.fuentes) ? r.fuentes : []).forEach(function (f) {
        var liga = f && typeof f.liga === "string" ? f.liga.trim() : "";
        if (liga.indexOf("https://") !== 0) return;
        var li = document.createElement("li");
        var a = document.createElement("a");
        a.href = liga;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = f.titulo ? String(f.titulo) : liga;
        li.appendChild(a);
        fuentes.appendChild(li);
      });
      fuentes.hidden = fuentes.children.length === 0;
    }).catch(function (e) { sinResumen(); throw e; });
  }

  // ---------- 7. Vista para proyectar ----------
  function aplicarPantalla() {
    var activa = window.location.hash === "#pantalla";
    document.body.classList.toggle("pantalla", activa);
    if (activa) window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }
  function iniciarPantalla() {
    aplicarPantalla();
    window.addEventListener("hashchange", aplicarPantalla);
  }

  // ---------- Arranque: cada parte por separado ----------
  arrancar("pantalla", iniciarPantalla);
  arrancar("fecha", iniciarFecha);
  arrancar("gafete", iniciarGafete);
  arrancar("contador", iniciarContador);
  arrancar("registro", iniciarRegistro);
  arrancar("preguntas", iniciarPreguntas);
  arrancar("muro", cargarMuro);
  arrancar("en vivo", iniciarEnVivo);
  arrancar("resumen", cargarResumen);
})();
