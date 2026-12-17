// lib/mail.js  (nuevo) Envío del código con Resend.
// MAIL_FROM: mientras no verifiques un dominio en Resend, usa el remitente de pruebas
// (solo entrega al correo de TU cuenta de Resend). Con dominio verificado: 'Bienestar Vital Club <hola@tudominio.com>'.
export async function sendCode(email, code) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('Falta RESEND_API_KEY');
  const from = process.env.MAIL_FROM || 'Bienestar Vital Club <onboarding@resend.dev>';
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from, to: [email],
      subject: 'Tu código de acceso: ' + code,
      text: 'Tu código de acceso a Bienestar Vital Club es ' + code + '.\nVence en 10 minutos. Si no lo pediste, ignora este mensaje.',
      html: '<p>Tu código de acceso a <b>Bienestar Vital Club</b> es:</p><p style="font-size:28px;letter-spacing:6px"><b>' + code + '</b></p><p>Vence en 10 minutos. Si no lo pediste, ignora este mensaje.</p>'
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!r.ok) throw new Error('Resend ' + r.status + ': ' + (await r.text()).slice(0, 200));
}
