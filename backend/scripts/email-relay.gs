/**
 * Swachcham email relay — Google Apps Script web app.
 *
 * Railway blocks outbound SMTP on non-Pro plans, so the backend posts mail
 * here over HTTPS and this script sends it from the Gmail account that
 * deployed it. Free; about 100 recipients/day on a normal Gmail account.
 *
 * SETUP
 *  1. https://script.google.com → New project → paste this file.
 *  2. Change SECRET below to a long random string.
 *  3. Deploy → New deployment → type "Web app"
 *       Execute as: Me       Who has access: Anyone
 *     Authorise when asked, then copy the Web app URL.
 *  4. Railway backend Variables:
 *       EMAIL_RELAY_URL    = the Web app URL
 *       EMAIL_RELAY_SECRET = the same SECRET as below
 *
 * After editing this script, Deploy → Manage deployments → Edit → New
 * version, or the old code keeps running.
 */
const SECRET = 'CHANGE-ME-to-a-long-random-string';

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.secret !== SECRET) return reply({ ok: false, error: 'Unauthorised' });
    if (!body.to || !body.subject) return reply({ ok: false, error: 'Missing to/subject' });

    MailApp.sendEmail({
      to: body.to,
      subject: body.subject,
      body: body.text || '',
      htmlBody: body.html || undefined,
      name: body.name || 'Swachcham',
    });
    return reply({ ok: true, remainingQuota: MailApp.getRemainingDailyQuota() });
  } catch (err) {
    return reply({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
