import { createClient } from 'npm:@supabase/supabase-js@2';

const allowedOrigins = new Set([
  'https://pablossg85.github.io',
  'http://localhost:8901',
  'http://127.0.0.1:8901',
]);

function corsHeaders(origin: string | null) {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (origin && allowedOrigins.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function response(status: number, body: unknown, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  const headers = corsHeaders(origin);
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return response(405, { error: 'Método no permitido.' }, headers);
  if (origin && !allowedOrigins.has(origin)) return response(403, { error: 'Origen no autorizado.' }, headers);

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SECRET_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const authorization = req.headers.get('authorization') || '';
  const token = authorization.replace(/^Bearer\s+/i, '');
  if (!url || !serviceKey) return response(500, { error: 'Falta configurar Supabase en la función.' }, headers);
  if (!token || token === authorization) return response(401, { error: 'Iniciá sesión nuevamente.' }, headers);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    // Validamos el JWT y consultamos el rol en perfiles. Nunca confiamos en el rol
    // enviado por el navegador ni en user_metadata, que el usuario puede cambiar.
    const { data: authData, error: authError } = await admin.auth.getUser(token);
    if (authError || !authData.user) return response(401, { error: 'Sesión inválida o vencida.' }, headers);
    const callerId = authData.user.id;
    const { data: callerProfile, error: profileError } = await admin
      .from('perfiles').select('rol').eq('id', callerId).maybeSingle();
    if (profileError) throw profileError;
    if (callerProfile?.rol !== 'admin') return response(403, { error: 'Solo un administrador puede gestionar usuarios.' }, headers);

    const input = await req.json();
    if (input.action === 'list') {
      const [{ data: profiles, error: profilesError }, users] = await Promise.all([
        admin.from('perfiles').select('id,nombre,rol,multibarra,multipuesto').order('nombre'),
        getAllUsers(admin),
      ]);
      if (profilesError) throw profilesError;
      const byId = new Map(users.map((u) => [u.id, u]));
      return response(200, {
        users: (profiles || []).map((p) => ({
          id: p.id,
          nombre: p.nombre,
          rol: p.rol,
          email: byId.get(p.id)?.email || '',
          multibarra: p.multibarra === true,
          multipuesto: p.multipuesto === true,
        })),
      }, headers);
    }

    if (input.action === 'create') {
      const nombre = String(input.nombre || '').trim();
      const email = String(input.email || '').trim().toLowerCase();
      const password = String(input.password || '');
      const rol = String(input.rol || '');
      if (nombre.length < 2 || nombre.length > 80) return response(400, { error: 'El nombre debe tener entre 2 y 80 caracteres.' }, headers);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return response(400, { error: 'Correo inválido.' }, headers);
      if (password.length < 8 || password.length > 128) return response(400, { error: 'La contraseña debe tener entre 8 y 128 caracteres.' }, headers);
      if (!['admin', 'boleteria', 'barra'].includes(rol)) return response(400, { error: 'Rol inválido.' }, headers);

      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { nombre },
      });
      if (createError) throw createError;
      const userId = created.user?.id;
      if (!userId) throw new Error('Supabase no devolvió el identificador de la cuenta.');

      const { error: upsertError } = await admin.from('perfiles').upsert({
        id: userId,
        nombre,
        rol,
        multibarra: input.multibarra === true,
        multipuesto: input.multipuesto === true,
      }, { onConflict: 'id' });
      if (upsertError) {
        // No dejamos una cuenta de Auth huérfana si no se pudo asignar el perfil.
        await admin.auth.admin.deleteUser(userId);
        throw upsertError;
      }
      return response(201, { ok: true, user: { id: userId, email, nombre, rol } }, headers);
    }

    if (input.action === 'delete') {
      const userId = String(input.user_id || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
        return response(400, { error: 'Usuario inválido.' }, headers);
      }
      if (userId === callerId) return response(400, { error: 'No podés eliminar tu propia cuenta desde este panel.' }, headers);
      const { data: target, error: targetError } = await admin.from('perfiles').select('id,rol').eq('id', userId).maybeSingle();
      if (targetError) throw targetError;
      if (!target) return response(404, { error: 'No encontramos ese usuario.' }, headers);
      if (target.rol === 'admin') {
        const { count, error: countError } = await admin.from('perfiles').select('id', { count: 'exact', head: true }).eq('rol', 'admin');
        if (countError) throw countError;
        if ((count || 0) <= 1) return response(409, { error: 'No se puede eliminar al último administrador.' }, headers);
      }
      const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
      if (deleteError) throw deleteError;
      // Si la tabla no tiene una FK con cascade, limpiamos el perfil también.
      const { error: profileDeleteError } = await admin.from('perfiles').delete().eq('id', userId);
      if (profileDeleteError) throw profileDeleteError;
      return response(200, { ok: true }, headers);
    }

    return response(400, { error: 'Acción desconocida.' }, headers);
  } catch (error) {
    console.error('manage-users:', error);
    return response(400, { error: error instanceof Error ? error.message : 'No se pudo completar la operación.' }, headers);
  }
});

async function getAllUsers(admin: ReturnType<typeof createClient>) {
  const users = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    users.push(...data.users);
    if (data.users.length < 1000) return users;
  }
}
