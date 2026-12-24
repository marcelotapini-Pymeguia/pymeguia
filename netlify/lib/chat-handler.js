// Proxy server-side hacia la API de Anthropic.
// La API key vive solo acá (process.env.ANTHROPIC_API_KEY), nunca en el cliente.
// Solo responde a usuarios con sesión de Firebase. El system prompt lo pone el servidor.

const { requireUser, fail } = require('./auth');
const { useQuota } = require('./quota');
const { buildSystemPrompt } = require('./system-prompt');

// Muy por encima de lo visto en conversaciones reales (169 mensajes, 45.000 caracteres)
const MAX_BODY_BYTES = 1000000;
const MAX_MESSAGES = 500;
const MAX_MESSAGE_CHARS = 20000;
const MAX_TOTAL_CHARS = 200000;

// Devuelve los mensajes limpios (solo role y content de texto) o el rechazo.
function readMessages(raw) {
  if (Buffer.byteLength(raw || '', 'utf8') > MAX_BODY_BYTES) {
    return { response: fail(413, 'demasiado_largo', 'La conversación es demasiado larga.') };
  }
  let payload;
  try {
    payload = JSON.parse(raw || '{}');
  } catch (e) {
    return { response: fail(400, 'peticion', 'Body inválido, se esperaba JSON.') };
  }
  const bad = { response: fail(400, 'peticion', 'Solicitud no permitida.') };
  if (!payload || typeof payload !== 'object' || Object.keys(payload).some(k => k !== 'messages')) return bad;
  const list = payload.messages;
  if (!Array.isArray(list) || list.length === 0) return bad;
  if (list.length > MAX_MESSAGES) return { response: fail(413, 'demasiado_largo', 'La conversación es demasiado larga.') };

  let total = 0;
  const messages = [];
  for (const m of list) {
    // Solo texto: nada de imágenes, documentos ni mensajes con rol "system"
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') return bad;
    total += m.content.length;
    if (m.content.length > MAX_MESSAGE_CHARS) return { response: fail(413, 'mensaje_largo', 'El mensaje es demasiado largo.') };
    if (total > MAX_TOTAL_CHARS) return { response: fail(413, 'demasiado_largo', 'La conversación es demasiado larga.') };
    messages.push({ role: m.role, content: m.content });
  }
  if (messages[messages.length - 1].role !== 'user') return bad;
  return { messages, total };
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      body: JSON.stringify({ error: { message: 'Method not allowed' } })
    };
  }

  const session = await requireUser(event);
  if (session.response) return session.response;

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: { message: 'Falta configurar ANTHROPIC_API_KEY en el servidor.' } })
    };
  }

  const { messages, total, response } = readMessages(event.body);
  if (response) return response;

  const quota = await useQuota(session.uid, { mensajes: 1, caracteres: total });
  if (quota !== 'ok') {
    return quota === 'tope'
      ? fail(429, 'tope_diario', 'Llegaste al máximo de uso de hoy. Se renueva a las 00:00 (hora UTC).')
      : fail(429, 'ocupado', 'Hay varias consultas a la vez. Espera unos segundos y vuelve a intentarlo.');
  }

  try {
    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-5-5',
        // Cubre pensamiento + texto; el JSON final de resultados multi-producto es largo.
        max_tokens: 2048,
        // En Sonnet 5.5 sin este campo piensa antes de responder (mas latencia y costo);
        // "disabled" da error 400, "between_tools" es el ajuste mas bajo.
        thinking: { type: 'between_tools' },
        output_config: { effort: 'medium' },
        // Prompt caching automatico: el system prompt (~11.000 tokens) y el historial se
        // reenvian enteros en cada turno; las lecturas de cache cuestan ~5% del precio normal.
        // thinking y effort son fijos, asi que no invalidan el cache entre turnos.
        cache_control: { type: 'ephemeral' },
        system: buildSystemPrompt(),
        messages
      })
    });

    const data = await anthropicRes.json();

    return {
      statusCode: anthropicRes.status,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    };
  } catch (e) {
    return {
      statusCode: 502,
      body: JSON.stringify({ error: { message: 'Error contactando a Anthropic: ' + e.message } })
    };
  }
};
