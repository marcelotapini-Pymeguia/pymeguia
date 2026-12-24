// Tope diario por cuenta. Muy por encima del uso normal: sirve para acotar el gasto si alguien abusa.
// El día se cuenta en hora UTC.
const LIMITS = { mensajes: 300, caracteres: 3000000, audios: 60 };

let openStore = () => require('@netlify/blobs').getStore({ name: 'uso-diario', consistency: 'strong' });

// Devuelve 'ok', 'tope' (llegó al máximo) u 'ocupado' (demasiadas consultas a la vez).
async function useQuota(uid, add, now = new Date()) {
  try {
    const store = openStore();
    const key = uid + '/' + now.toISOString().slice(0, 10);
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await store.getWithMetadata(key, { type: 'json' });
      const next = { mensajes: 0, caracteres: 0, audios: 0, ...current?.data };
      for (const k of Object.keys(add)) next[k] += add[k];
      if (Object.keys(add).some(k => next[k] > LIMITS[k])) return 'tope';
      // Solo se guarda si nadie cambió el contador mientras tanto
      const { modified } = await store.setJSON(key, next, current ? { onlyIfMatch: current.etag } : { onlyIfNew: true });
      if (modified) return 'ok';
    }
    return 'ocupado';
  } catch (e) {
    // Si el contador falla, el chat sigue funcionando; queda registrado en los logs de Netlify
    console.error('tope: no se pudo contar:', e.name, e.message);
    return 'ok';
  }
}

// Solo para las pruebas
function setStoreForTests(fake) { openStore = () => fake; }

module.exports = { useQuota, setStoreForTests, LIMITS };
