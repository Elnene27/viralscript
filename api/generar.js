export const config = {
  maxDuration: 300,
};

const MODEL_NAME = 'gemini-3.8-flash';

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

Si el usuario te da un video o transcripción de otro video viral para clonar, analiza ÚNICAMENTE su ritmo, cadencia, estructura de ganchos y tipo de retención — nunca copies sus frases textuales. Genera contenido 100% original sobre el nuevo tema, aplicando esa misma estructura.`;

function getYoutubeVideoId(rawUrl) {
  try {
    const u = new URL(rawUrl.trim().startsWith('http') ? rawUrl.trim() : `https://${rawUrl.trim()}`);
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

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Método no permitido. Usa POST.' });
  }

  const body = req.body || {};

  if (body.action === 'verify_license') {
    const valid = await verifyLicenseKey(body.key);
    return res.status(200).json({ valid });
  }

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

  const userParts = [];

  if (mode === 'clone') {
    if (!nuevoTema) return res.status(400).json({ error: 'Falta el nuevo tema a aplicar.' });
    if (!transcript) return res.status(400).json({ error: 'Falta la transcripción o el link de YouTube.' });

    if (looksLikeYoutubeUrl(transcript)) {
      const videoId = getYoutubeVideoId(transcript);
      if (!videoId) {
        return res.status(400).json({ error: 'No se pudo identificar el video en esa URL de YouTube.' });
      }
      const cleanYoutubeUrl = `https://www.youtube.com/watch?v=${videoId}`;

      userParts.push({
        fileData: {
          fileUri: cleanYoutubeUrl,
        },
      });
      userParts.push({
        text: `Modo: Clonar estructura viral.\n\nAnaliza el video de YouTube adjunto (su ritmo, ganchos, cadencia y estructura de retención).\n\nNuevo tema a aplicar: "${nuevoTema}"\nPlataforma: ${platformLabel} (duración objetivo: ${duration})\nTono: ${tono}\n\nGenera un guion 100% original sobre el nuevo tema aplicando esa misma estructura ganadora, siguiendo exactamente la estructura de 4 secciones indicada en tus instrucciones.`,
      });
    } else {
      userParts.push({
        text: `Modo: Clonar estructura viral.\n\nTranscripción del video viral de referencia:\n"""\n${transcript}\n"""\n\nNuevo tema a aplicar: "${nuevoTema}"\nPlataforma: ${platformLabel} (duración objetivo: ${duration})\nTono: ${tono}\n\nAnaliza el ritmo y la estructura del video de referencia y genera un guion 100% original sobre el nuevo tema, siguiendo la estructura de 4 secciones indicada en tus instrucciones.`,
      });
    }
  } else {
    if (!tema) return res.status(400).json({ error: 'Falta el tema del video.' });
    userParts.push({
      text: `Tema del video: "${tema}"\nPlataforma: ${platformLabel} (duración objetivo: ${duration})\nTono: ${tono}\n\nGenera el guion siguiendo exactamente la estructura de 4 secciones indicada en tus instrucciones.`,
    });
  }

  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL_NAME}:generateContent?key=${process.env.GEMINI_API_KEY}`;

  try {
    const geminiResp = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
        contents: [{ role: 'user', parts: userParts }],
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
