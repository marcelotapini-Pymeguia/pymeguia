// Proxy server-side hacia la API de transcripcion de Groq (compatible con OpenAI).
// La API key vive solo aca (process.env.GROQ_API_KEY), nunca en el cliente.
// Solo responde a usuarios con sesion de Firebase.

const { requireUser, fail } = require('./auth');
const { useQuota } = require('./quota');

// La app corta la grabacion a los 120 s; con 3 MB entran incluso a 192 kbps
const MAX_AUDIO_BYTES = 3 * 1024 * 1024;
const MAX_AUDIO_SECONDS = 150;
const AUDIO_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg'];

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      body: JSON.stringify({ error: { message: 'Method not allowed' } })
    };
  }

  const session = await requireUser(event);
  if (session.response) return session.response;

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: { message: 'Falta configurar GROQ_API_KEY en el servidor.' } })
    };
  }

  if (!event.body) {
    return {
      statusCode: 400,
      body: JSON.stringify({ error: { message: 'Falta el audio en el body.' } })
    };
  }

  const contentType = event.headers['content-type'] || event.headers['Content-Type'] || '';
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (!AUDIO_TYPES.includes(type)) return fail(415, 'peticion', 'Formato de audio no permitido.');
  const tooBig = fail(413, 'audio_largo', 'El audio es demasiado largo. Graba uno de menos de 2 minutos.');
  if (event.body.length > MAX_AUDIO_BYTES * 2) return tooBig;

  try {
    const audioBuffer = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
    if (audioBuffer.length > MAX_AUDIO_BYTES) return tooBig;
    const quota = await useQuota(session.uid, { audios: 1 });
    if (quota !== 'ok') {
      return quota === 'tope'
        ? fail(429, 'tope_diario', 'Llegaste al máximo de audios de hoy. Puedes seguir escribiendo.')
        : fail(429, 'ocupado', 'Hay varios audios a la vez. Espera unos segundos y vuelve a intentarlo.');
    }
    const ext = type.includes('mp4') ? 'mp4' : type.includes('ogg') ? 'ogg' : 'webm';

    const formData = new FormData();
    formData.append('file', new Blob([audioBuffer], { type }), `audio.${ext}`);
    formData.append('model', 'whisper-large-v3-turbo');
    formData.append('language', 'es');
    // Con marcas de tiempo, para saber cuanto dura el audio
    formData.append('response_format', 'verbose_json');

    const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}` },
      body: formData
    });

    const data = await groqRes.json();

    if (groqRes.ok) {
      const seconds = Math.max(Number(data.duration) || 0, ...(data.segments || []).map(s => Number(s.end) || 0));
      if (seconds > MAX_AUDIO_SECONDS) return tooBig;
    }

    return {
      statusCode: groqRes.status,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(groqRes.ok ? { text: data.text || '' } : data)
    };
  } catch (e) {
    return {
      statusCode: 502,
      body: JSON.stringify({ error: { message: 'Error contactando a Groq: ' + e.message } })
    };
  }
};
