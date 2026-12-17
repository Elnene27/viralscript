// api/generar.js
// Vercel Serverless Function (Node.js runtime) — sin librerías externas.
//
// Variables de entorno que debes configurar en Vercel (Project Settings → Environment Variables):
//   GEMINI_API_KEY   -> tu API Key de Gemini (obligatoria)
//   MASTER_KEY       -> tu clave ilimitada de creador (opcional)
//
// Nota de compatibilidad: este archivo usa sintaxis ESM (export default / export const),
// que es la que usan los ejemplos oficiales de Vercel para funciones en /api. Si tu proyecto
// da un error de "Unexpected token export", cambia las dos líneas "export..." de abajo por:
//   module.exports = handler;
//   module.exports.config = config;

export const config = {
  // Límite real de Vercel: Hobby = 300s (máximo del plan). Pro/Enterprise pueden subir
  // hasta 800s (o 1800s en beta). 300 es el valor más alto que funciona en todos los planes.
  maxDuration: 300,
};

const MODEL_NAME = 'gemini-3.8-flash'; // cambia el modelo aquí si tu cuenta usa otro

const SYSTEM_INSTRUCTION = `Eres un guionista viral de talla mundial y estratega de contenido para TikTok, Instagram Reels y YouTube. No solo escribes guiones: entregas un kit de producción completo, listo para grabar, narrar con voz IA y publicar con un título de alto CTR.

Responde SIEMPRE y EXCLUSIVAMENTE con esta estructura exacta, usando estos cuatro encabezados literales (en mayúsculas, precedidos por "### "), sin introducciones ni despedidas fuera de ellos:

### GANCHOS INICIALES
3 ganchos distintos para los primeros 3 segundos, numerados del 1 al 3. Cada uno con la frase lista para grabar y, entre paréntesis, el gatillo psicológico que usa (curiosidad, conflicto, promesa, shock, etc).

### GUION DESARROLLADO
El guion completo dividido en bloques de tiempo (0:00-0:15, 0:15-0:30, etc), marcando en cada bloque un punto de retención. Ajusta la cantidad de bloques a la duración real de la plataforma indicada.

### VOZ LIMPIA
ÚNICAMENTE el texto que se debe narrar en voz alta, en párrafos corridos y en orden. SIN marcas de tiempo, SIN asteriscos, SIN acotaciones entre paréntesis ni direcciones de cámara. Debe poder copiarse y pegarse directo en un generador de voz (TTS) como ElevenLabs o en el editor CapCut, sin ninguna edición manual.

### KIT VIRAL
Lista numerada de 3 títulos alternativos de alto CTR (menos de 60 caracteres cada uno). Después, en una línea que empiece con "Miniatura:", describe una idea visual concreta y de alto contraste para la miniatura (qué se muestra, expresión facial, texto superpuesto).

Si el usuario te da la transcripción de otro video viral para clonar, analiza ÚNICAMENTE su ritmo, cadencia, estructura de ganchos y tipo de retención — nunca copies sus frases textuales. Genera contenido 100% original sobre el nuevo tema, aplicando esa misma estructura.`;

function buildUserPrompt({ mode, tema, nuevoTema, referenceTranscript, platformLabel, duration, tono }) {
  if (mode === 'clone') {
    return `Modo: Clonar estructura viral.\n\nTranscripción del video viral de referencia:\n"""\n${referenceTranscript}\n"""\n\nNuevo tema a aplicar: "${nuevoTema}"\nPlataforma: ${platformLabel} (duración objetivo: ${duration})\nTono: ${tono}\n\nAnaliza el ritmo y la estructura del video de referencia y genera un guion 100% original sobre el nuevo tema, siguiendo la estructura de 4 secciones indicada en tus instrucciones.`;
  }
  return `Tema del video: "${tema}"\nPlataforma: ${platformLabel} (duración objetivo: ${duration})\nTono: ${tono}\n\nGenera el guion siguiendo exactamente la estructura de 4 secciones indicada en tus instrucciones.`;
}

// ---------- Extracción de subtítulos de YouTube (sin librerías externas) ----------
// ⚠️ Importante: esto NO es la API oficial de YouTube. Lee el HTML público de la página
// del video y extrae el mismo JSON (`captionTracks`) que usa el reproductor para cargar
// subtítulos. Es una técnica ampliamente usada (la misma que libraries como
// youtube-transcript), pero: 1) puede dejar de funcionar si YouTube cambia su HTML,
// y 2) raspar el HTML de YouTube de forma automatizada puede no ajustarse a sus
// Términos de Servicio. Revísalo si vas a darle uso comercial a gran escala.

function getYoutubeVideoId(rawUrl) {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null;
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (u.pathname === '/watch') return u.searchParams.get('v');
      const shorts = u.pathname.match(/^\/shorts\/([^/?]+)/);
      if (shorts) return shorts[1];
      const embed = u.pathname.match(/^\/embed\/([^/?]+)/);
      if (embed) return embed[1];
    }
    return null;
  } catch {
    return null;
  }
}

function looksLikeYoutubeUrl(text) {
  return /^(https?:\/\/)?(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(text.trim());
}

async function fetchYoutubeTranscript(videoId) {
  const pageResp = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
    },
  });
  if (!pageResp.ok) throw new Error('No se pudo abrir la página del video.');
  const html = await pageResp.text();

  const marker = '"captionTracks":';
  const idx = html.indexOf(marker);
  if (idx === -1) throw new Error('Este video no tiene subtítulos disponibles.');

  // Extraemos el array balanceando corchetes (puede tener objetos anidados).
  const start = idx + marker.length;
  let depth = 0;
  let end = -1;
  for (let i = start; i < html.length; i++) {
    if (html[i] === '[') depth++;
    if (html[i] === ']') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  if (end === -1) throw new Error('No se pudo leer la lista de subtítulos de YouTube.');

  let tracks;
  try {
    tracks = JSON.parse(html.slice(start, end));
  } catch {
    throw new Error('No se pudo interpretar la lista de subtítulos de YouTube.');
  }
  if (!Array.isArray(tracks) || tracks.length === 0) {
    throw new Error('Este video no tiene subtítulos disponibles.');
  }

  // Preferimos manuales en español o inglés antes que automáticos (kind: "asr").
  const track =
    tracks.find(t => t.languageCode?.startsWith('es') && t.kind !== 'asr') ||
    tracks.find(t => t.languageCode?.startsWith('en') && t.kind !== 'asr') ||
    tracks.find(t => t.kind !== 'asr') ||
    tracks[0];

  const trackResp = await fetch(track.baseUrl);
  if (!trackResp.ok) throw new Error('No se pudo descargar el archivo de subtítulos.');
  const xml = await trackResp.text();

  const text = xml
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) throw new Error('Los subtítulos de este video están vacíos.');
  return text;
}

// ---------- Verificación de licencia ----------
// Acepta: 1) la MASTER_KEY del creador, o 2) una clave validada contra la API
// pública de licencias de Lemon Squeezy (no requiere API key, es el endpoint gratuito).
async function verifyLicenseKey(key) {
  if (!key || typeof key !== 'string') return false;

  if (process.env.MASTER_KEY && key === process.env.MASTER_KEY) {
    return true;
  }

  try {
    const params = new URLSearchParams();
    params.append('license_key', key);
    const resp = await fetch('https://api.lemonsqueezy.com/v1/licenses/validate', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
    const data = await resp.json();
    return !!data.valid;
  } catch (err) {
    console.error('Error validando con Lemon Squeezy:', err);
    return false;
  }
}

// ---------- Handler principal ----------
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Método no permitido. Usa POST.' });
  }

  const body = req.body || {};

  // Ruta 1: verificación de licencia
  if (body.action === 'verify_license') {
    const valid = await verifyLicenseKey(body.key);
    return res.status(200).json({ valid });
  }

  // Ruta 2: generación de guion
  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({ error: 'Falta configurar GEMINI_API_KEY en las variables de entorno de Vercel.' });
  }

  const { mode, tema, nuevoTema, transcript, platformLabel, duration, tono } = body;

  if (mode !== 'idea' && mode !== 'clone') {
    return res.status(400).json({ error: 'Falta el modo (idea o clone).' });
  }
  if (!platformLabel || !duration || !tono) {
    return res.status(400).json({ error: 'Faltan datos de plataforma o tono.' });
  }

  let referenceTranscript = '';

  if (mode === 'clone') {
    if (!nuevoTema) return res.status(400).json({ error: 'Falta el nuevo tema a aplicar.' });
    if (!transcript) return res.status(400).json({ error: 'Falta la transcripción o el link de YouTube.' });

    if (looksLikeYoutubeUrl(transcript)) {
      try {
        const videoId = getYoutubeVideoId(transcript);
        if (!videoId) throw new Error('No se pudo identificar el video en esa URL de YouTube.');
        referenceTranscript = await fetchYoutubeTranscript(videoId);
      } catch (err) {
        return res.status(422).json({
          error: `No se pudo extraer la transcripción automáticamente (${err.message}). Pega el texto de la transcripción manualmente en su lugar.`,
        });
      }
    } else {
      referenceTranscript = transcript;
    }
  } else {
    if (!tema) return res.status(400).json({ error: 'Falta el tema del video.' });
  }

  const userPrompt = buildUserPrompt({ mode, tema, nuevoTema, referenceTranscript, platformLabel, duration, tono });
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL_NAME}:generateContent?key=${process.env.GEMINI_API_KEY}`;

  try {
    // Sin AbortController con timeout corto: dejamos que el límite real lo marque
    // maxDuration de Vercel (arriba), tal como pediste.
    const geminiResp = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { temperature: 0.9 },
      }),
    });

    const data = await geminiResp.json();
    if (!geminiResp.ok) {
      const msg = data?.error?.message || `Error HTTP ${geminiResp.status} de Gemini`;
      return res.status(geminiResp.status).json({ error: msg });
    }

    const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    if (!text) {
      return res.status(502).json({ error: 'Gemini no devolvió texto en la respuesta.' });
    }

    return res.status(200).json({ text });
  } catch (err) {
    console.error('Error llamando a Gemini:', err);
    return res.status(500).json({ error: err.message || 'Error interno al generar el guion.' });
  }
}
