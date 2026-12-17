// lib/llm.js  (nuevo) Conector de modelo de lenguaje, intercambiable por variable de entorno.
//   LLM_PROVIDER = gemini (por defecto). Para otro proveedor se agrega una función en PROVIDERS (no incluido).
// Estrategia: el primer modelo arranca solo; si no da su PRIMER fragmento en HEDGE_MS, arranca el siguiente en
// paralelo (no en serie); gana el primero que responde y los demás se cancelan. Nunca se suman timeouts largos.
// Variables (todas opcionales): GEMINI_MODELS, GEMINI_THINKING_LEVEL (minimal|low|medium|high|default),
//   LLM_MAX_TOKENS (600), LLM_FIRST_MS (8000), LLM_HEDGE_MS (3500), LLM_TOTAL_MS (25000)

const num = (v, d) => (Number(v) > 0 ? Number(v) : d);
export function config() {
  return {
    provider: (process.env.LLM_PROVIDER || 'gemini').toLowerCase(),
    models: (process.env.GEMINI_MODELS || 'gemini-3.8-flash,gemini-3.7-flash,gemini-3.5-flash-lite').split(',').map(s => s.trim()).filter(Boolean),
    thinking: (process.env.GEMINI_THINKING_LEVEL || 'minimal').toLowerCase(),
    maxTokens: num(process.env.LLM_MAX_TOKENS, 600),
    firstMs: num(process.env.LLM_FIRST_MS, 8000),
    hedgeMs: num(process.env.LLM_HEDGE_MS, 3500),
    totalMs: num(process.env.LLM_TOTAL_MS, 25000)
  };
}

const RETRYABLE = [404, 408, 429, 500, 502, 503, 504];
const fail = (msg, status, fatal) => Object.assign(new Error(msg), { status, fatal: !!fatal });

/* ---------- Proveedor: Gemini (streaming SSE) ---------- */
async function geminiOpen(model, prompt, signal, cfg) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw fail('GEMINI_API_KEY no configurada', 500, true);
  const call = async (withThinking) => {
    const generationConfig = { maxOutputTokens: cfg.maxTokens };
    if (withThinking) generationConfig.thinkingConfig = { thinkingLevel: cfg.thinking };
    return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig }),
      signal
    });
  };
  const useThinking = cfg.thinking !== 'default';
  let r = await call(useThinking);
  if (r.status === 400 && useThinking) { // este modelo no acepta ese nivel de razonamiento: se reintenta sin él
    const t = await r.text(); console.warn('[llm]', model, 'rechazó thinkingLevel:', t.slice(0, 160));
    r = await call(false);
  }
  if (!r.ok) {
    const t = (await r.text().catch(() => '')).slice(0, 200);
    throw fail(`${model} HTTP ${r.status} ${t}`, r.status, !RETRYABLE.includes(r.status));
  }
  return r.body;
}

// Convierte el SSE de Gemini en un iterador de fragmentos de texto
async function* geminiText(body) {
  const rd = body.getReader(), dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const ev = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
      const line = ev.split(/\r?\n/).find(l => l.startsWith('data:'));
      if (!line) continue;
      let j; try { j = JSON.parse(line.slice(5)); } catch { continue; }
      const parts = j.candidates?.[0]?.content?.parts || [];
      const text = parts.filter(p => !p.thought).map(p => p.text || '').join('');
      if (text) yield text;
    }
  }
}

const PROVIDERS = { gemini: { open: geminiOpen, text: geminiText } };

/* ---------- Carrera escalonada: devuelve { model, first, rest, ms, cancel } o lanza error ---------- */
export function openStream(prompt, outerSignal) {
  const cfg = config();
  const P = PROVIDERS[cfg.provider];
  if (!P) return Promise.reject(fail('LLM_PROVIDER desconocido: ' + cfg.provider, 500, true));
  const master = new AbortController(), t0 = Date.now();
  const stopAll = () => master.abort();
  const total = setTimeout(stopAll, cfg.totalMs);
  if (outerSignal) outerSignal.addEventListener('abort', stopAll, { once: true });
  const ctls = []; let launched = 0, failed = 0, winner = null, hedge = null, lastErr = null;

  return new Promise((resolve, reject) => {
    const giveUp = (e) => { clearTimeout(hedge); clearTimeout(total); ctls.forEach(c => c.abort()); reject(e); };
    const launch = () => {
      clearTimeout(hedge);
      if (winner || launched >= cfg.models.length) return;
      const model = cfg.models[launched++], ctl = new AbortController(), t1 = Date.now();
      ctls.push(ctl);
      master.signal.addEventListener('abort', () => ctl.abort(), { once: true });
      const firstTimer = setTimeout(() => ctl.abort(new Error('sin primer fragmento')), cfg.firstMs);
      if (launched < cfg.models.length) hedge = setTimeout(launch, cfg.hedgeMs); // respaldo en PARALELO si éste tarda
      (async () => {
        const body = await P.open(model, prompt, ctl.signal, cfg);
        const it = P.text(body)[Symbol.asyncIterator]();
        const f = await it.next();                         // espera el primer fragmento
        if (f.done || !f.value) throw fail(model + ' sin texto', 502, false);
        return { it, first: f.value };
      })().then(({ it, first }) => {
        clearTimeout(firstTimer);
        if (winner) { ctl.abort(); return; }
        winner = model; clearTimeout(hedge);
        ctls.forEach(c => c !== ctl && c.abort());
        console.log(`[llm] ${model} primer fragmento en ${Date.now() - t0} ms (intento ${launched}, propio ${Date.now() - t1} ms)`);
        const rest = (async function* () { for (let n = await it.next(); !n.done; n = await it.next()) yield n.value; })();
        resolve({ model, first, rest, ms: Date.now() - t0, cancel: () => { clearTimeout(total); ctl.abort(); } });
      }).catch((e) => {
        clearTimeout(firstTimer);
        if (winner) return;
        failed++; lastErr = e;
        console.error(`[llm] ${model} falló tras ${Date.now() - t1} ms:`, e.message);
        if (e.fatal) return giveUp(e);                     // 400/401/403: otro modelo no ayudaría
        if (failed >= cfg.models.length) return giveUp(fail(lastErr.message, lastErr.status || 504));
        launch();                                          // falló rápido: arranca el siguiente ya
      });
    };
    launch();
  });
}
